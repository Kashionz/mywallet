"""國泰世華的連線流程與快照快取（本機專用）。介面見 `bank_common` 與 `runtime.bank_connector()`。

瀏覽器驅動在 `cathay_portal.py`。這層管：身分、OTP 的三個回合、信任裝置、快照。

- 身分證字號與用戶代號存 `secret_store`（`cathay.identity`），密碼每次輸入、用完即丟。
- 新裝置登入時國泰要 OTP。瀏覽器停在驗證頁（最多 `OTP_TTL` 秒，逾時自動關），分三回合：
  1. 密碼送出後 → `CATHAY_OTP_CHANNEL`：請使用者選 Email 或簡訊。
  2. `fetch(otp_channel=…)` → 在同一個頁面按寄送 → `CATHAY_OTP_REQUIRED`。
  3. `fetch(otp=…, trust_device=…)` → 送出；錯了回 `CATHAY_OTP_INVALID`，瀏覽器還開著可以再輸入。
  後兩回合不需要再輸入密碼。
- **信任裝置只在使用者勾了才加**；加了才把國泰給的 `CUB.eBank.DeviceId` cookie 存進
  `secret_store`（`cathay.device`），下次登入前放回去就不必再 OTP。`forget()` 一起清掉。
- 登入被拒一律原樣回報、**絕不重送**。
- 「頁面跟預期不同」分兩種：登入頁（還沒輸入任何東西）不暫停，下次查詢開頁時再檢查一次，
  頁面恢復就自動解除；登入**之後**的步驟壞掉才暫停，`bank_common.BROKEN_COOLDOWN` 後
  自動再試一次。載入逾時、維護公告是暫時的，從來不算改版。
- 存款查不到 → 整次失敗（不當 0）；信用卡查不到 → 存款照常，卡片那段講原因。
- 國泰沒有未入帳消費的端點：刷卡明細只有已出帳的（UI 會講）。
"""

from __future__ import annotations

import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import bank_browser
import bank_common
import cathay_logic
import cathay_portal
import portfolio
import secret_store
from bank_common import BankUserError
from cathay_portal import LoginRejected, OtpInvalid, OtpRequired, PortalError, VerificationRequired

IDENTITY_KEY = "cathay.identity"
DEVICE_KEY = "cathay.device"
# 等 OTP 時瀏覽器最多留多久（國泰的驗證碼本身大約 5 分鐘有效）
OTP_TTL = 300
OTP_VERIFY_MAX = 3
OTP_VERIFY_COOLDOWN = 15 * 60
# 驗證碼的兩個步驟（cathay_portal 的 step 名稱）：頁面不對也不暫停，每次都是使用者按的
OTP_STEPS = ("寄驗證碼", "驗證碼")

# 測試換掉這兩個：不開瀏覽器、不走專屬執行緒
SESSION_FACTORY: Callable[[], Any] = cathay_portal.PortalSession


def _run(fn: Callable[[], Any]) -> Any:
    return bank_browser.WORKER.run(fn, 180, lambda: PortalError("TIMEOUT", "國泰網銀沒有回應"))


RUN: Callable[[Callable[[], Any]], Any] = _run

UNPOSTED_NOTE = "國泰只提供已出帳的刷卡明細"
ESTIMATE_NOTE = "本期應繳為估計值，已部分繳款時會偏高"


class CathayConnector:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._snapshot: dict[str, Any] | None = None
        # 等 OTP 的瀏覽器 session：(session, 到期時間, 階段 "channel" | "code", 寄送方式)
        self._pending: tuple[Any, float, str, str | None] | None = None
        self._reaper: threading.Timer | None = None
        self.state = bank_common.StateFile(portfolio.resolve_data_dir() / "cathay_state.json", cathay_portal.PROTOCOL_REV)

    # ---------- 狀態 ----------

    def status(self) -> dict[str, Any]:
        with self._lock:
            st = self.state.load()
            identity = secret_store.get(IDENTITY_KEY) or {}
            snap = bank_common.fresh(self._snapshot)
            return {
                "configured": bool(identity.get("userId") and identity.get("account")),
                "trustedDevice": bool((secret_store.get(DEVICE_KEY) or {}).get("value")),
                "secretStoreAvailable": secret_store.available(),
                "playwrightAvailable": cathay_portal.available(),
                "edgeAvailable": cathay_portal.edge_path() is not None,
                "snapshotFresh": snap is not None,
                "snapshotAt": snap["fetchedAt"] if snap else None,
                "pendingOtp": self._pending[2] if self._pending_alive() else None,
                "broken": self.state.latched() is not None,
                "lastSyncAt": st.get("lastSyncAt"),
                "lastError": st.get("lastError"),
                "lastErrorCode": st.get("lastErrorCode"),
                "experimental": True,
            }

    def _identity(self, user_id: str | None, account: str | None) -> dict[str, Any]:
        identity = secret_store.get(IDENTITY_KEY) or {}
        user_id = (user_id or "").strip().upper() or str(identity.get("userId") or "")
        account = (account or "").strip() or str(identity.get("account") or "")
        if not user_id or not account:
            raise BankUserError("第一次使用請輸入身分證字號與網銀用戶代號", 400, "CATHAY_NEEDS_IDENTITY")
        if identity.get("userId") != user_id or identity.get("account") != account:
            identity = {"userId": user_id, "account": account}
            secret_store.put(IDENTITY_KEY, identity)
            # 換了身分：上一個人的信任裝置 cookie 不能沿用
            secret_store.delete(DEVICE_KEY)
        return identity

    def forget(self) -> dict[str, Any]:
        with self._lock:
            secret_store.delete(IDENTITY_KEY)
            secret_store.delete(DEVICE_KEY)
            self._snapshot = None
            self._drop_pending()
            self.state.clear_broken()
            return self.status()

    def _raise_if_broken(self) -> None:
        st = self.state.latched()
        if st is not None:
            why = f"（{st['lastError']}）" if st.get("lastError") else ""
            raise BankUserError(
                f"國泰網銀登入後的頁面跟這個版本預期的不同{why}，已暫停連線；{bank_common.resume_hint(st)}，或等待更新",
                503,
                "BROKEN",
            )

    # ---------- 等 OTP 的瀏覽器 ----------

    def _pending_alive(self) -> bool:
        return self._pending is not None and time.time() < self._pending[1]

    def _drop_pending(self) -> None:
        if self._reaper is not None:
            self._reaper.cancel()
            self._reaper = None
        if self._pending is not None:
            session = self._pending[0]
            self._pending = None
            try:
                RUN(session.close)
            except Exception:  # noqa: BLE001
                pass

    def _keep_pending(self, session: Any, phase: str, channel: str | None) -> None:
        if self._reaper is not None:
            self._reaper.cancel()
        self._pending = (session, time.time() + OTP_TTL, phase, channel)
        self._reaper = threading.Timer(OTP_TTL, self._expire_pending, args=(session,))
        self._reaper.daemon = True
        self._reaper.start()

    def _expire_pending(self, session: Any) -> None:
        with self._lock:
            if self._pending is not None and self._pending[0] is session:
                self._drop_pending()

    def _take_pending(self) -> Any:
        session = self._pending[0]  # type: ignore[index]
        if self._reaper is not None:
            self._reaper.cancel()
            self._reaper = None
        self._pending = None
        return session

    # ---------- 快照 ----------

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            if self._snapshot is None:
                self._raise_if_broken()
            snap = bank_common.fresh(self._snapshot)
            if snap is not None:
                return snap
            if self._snapshot is not None:
                raise BankUserError("國泰的查詢結果已過期，請重新輸入密碼查詢", 428, "CATHAY_NEEDS_QUERY")
            if not _has_identity():
                raise BankUserError("第一次使用請輸入身分證字號、網銀用戶代號與密碼", 428, "CATHAY_NEEDS_IDENTITY")
            raise BankUserError("輸入網銀密碼，查詢國泰世華的存款與信用卡", 428, "CATHAY_NEEDS_QUERY")

    # ---------- 查詢 ----------

    def fetch(
        self,
        password: str,
        *,
        user_id: str | None = None,
        account: str | None = None,
        confirm: bool = False,  # noqa: ARG002  介面一致；國泰沒有「重複登入要確認」這一步
        salt: str,
        otp_channel: str | None = None,
        otp: str | None = None,
        trust_device: bool = False,
    ) -> dict[str, Any]:
        with self._lock:
            if not cathay_portal.available():
                raise BankUserError("國泰網銀的瀏覽器元件未就緒；請確認網路連線後重新啟動 MyWallet", 503, "NO_PLAYWRIGHT")
            if cathay_portal.edge_path() is None:
                raise BankUserError("找不到 Microsoft Edge：國泰網銀要用 Edge 在背景登入", 503, "NO_EDGE")
            if not secret_store.available():
                raise BankUserError("這個平台沒有可用的機密存放，無法保存國泰的登入身分", 503, "NO_SECRET_STORE")
            self._raise_if_broken()

            st = self.state.load()
            until = float(st.get("otpBlockedUntil") or 0)
            if until > time.time():
                self._drop_pending()
                raise BankUserError("驗證碼錯誤次數過多，請 15 分鐘後重新查詢", 429, "CATHAY_OTP_THROTTLED")
            if until:
                st.update(otpFailures=0, otpBlockedUntil=0)
                self.state.save(st)

            otp_round = bool(otp_channel or otp)
            if otp_round and not self._pending_alive():
                self._drop_pending()
                raise BankUserError("驗證等太久，瀏覽器已關閉；請重新輸入密碼查詢", 428, "CATHAY_NEEDS_QUERY")
            if not otp_round and not password:
                raise BankUserError("請輸入網銀密碼")

            keep_open = False
            if otp_round:
                phase, channel = self._pending[2], self._pending[3]  # type: ignore[index]
                session = self._take_pending()
            else:
                self._drop_pending()
                identity = self._identity(user_id, account)
                session = SESSION_FACTORY()
            try:
                try:
                    if not otp_round:
                        device = secret_store.get(DEVICE_KEY) or None
                        RUN(lambda: session.open(device))
                        # 登入頁欄位都在：之前登入頁的「改版」只是暫時的，解除
                        self.state.clear_broken()
                        RUN(lambda: session.login(identity["userId"], identity["account"], password))
                    elif otp and phase == "code":
                        result = RUN(lambda: session.submit_otp(otp, trust_device))
                        st = self.state.load()
                        st.update(otpFailures=0, otpBlockedUntil=0)
                        self.state.save(st)
                        cookie = (result or {}).get("deviceCookie")
                        if trust_device and cookie:
                            secret_store.put(DEVICE_KEY, cookie)
                    else:
                        wanted = otp_channel or channel or ""
                        sent = RUN(lambda: session.send_otp(wanted)) or {}
                        keep_open = True
                        self._keep_pending(session, "code", wanted)
                        where = "Email" if wanted == "email" else "簡訊"
                        prefix = sent.get("prefix")
                        text = (
                            f"國泰{where}驗證碼已寄出：核對開頭是 {prefix}，輸入後面 6 位數字"
                            if prefix
                            else f"國泰{where}驗證碼已寄出，請輸入驗證碼的 6 位數字"
                        )
                        if sent.get("inputSeen") is False:
                            if sent.get("diag"):
                                self.state.record_diag({"step": "寄驗證碼後沒有輸入欄", **sent["diag"]})
                            text = f"已按下國泰的「寄到{where}」，但畫面沒有出現預期的輸入欄；收到驗證碼的話照樣輸入，沒收到請重新查詢"
                        raise BankUserError(text, 428, "CATHAY_OTP_REQUIRED", {"otpChannel": wanted, "otpPrefix": prefix})
                except OtpRequired as exc:
                    keep_open = True
                    self._keep_pending(session, "channel", None)
                    raise BankUserError(
                        "國泰要求驗證這台電腦：選擇要把驗證碼寄到 Email 還是手機簡訊",
                        428,
                        "CATHAY_OTP_CHANNEL",
                    ) from exc
                except OtpInvalid as exc:
                    st = self.state.load()
                    st["otpFailures"] = int(st.get("otpFailures") or 0) + 1
                    if st["otpFailures"] >= OTP_VERIFY_MAX:
                        st["otpBlockedUntil"] = time.time() + OTP_VERIFY_COOLDOWN
                        self.state.save(st)
                        raise BankUserError("驗證碼錯誤次數過多，請 15 分鐘後重新查詢", 429, "CATHAY_OTP_THROTTLED") from exc
                    self.state.save(st)
                    keep_open = True
                    self._keep_pending(session, "code", channel if otp_round else None)
                    raise BankUserError(
                        f"{exc.detail}；可以再輸入一次",
                        428,
                        "CATHAY_OTP_INVALID",
                        {"otpChannel": channel, "otpPrefix": getattr(session, "otp_prefix", None)},
                    ) from exc
                finally:
                    password = ""  # noqa: F841
                snap = self._collect(session, salt)
            except BankUserError:
                raise
            except LoginRejected as exc:
                self.state.record_error(exc.code, exc.detail)
                raise BankUserError(
                    f"國泰拒絕登入（{exc.detail}）。請確認身分證字號、用戶代號與密碼；不會自動重送，連續輸錯可能被鎖",
                    502,
                    "CATHAY_LOGIN_REJECTED",
                ) from exc
            except VerificationRequired as exc:
                self.state.record_error(exc.code, exc.detail)
                raise BankUserError(f"{exc.detail}", 428, "CATHAY_VERIFICATION") from exc
            except PortalError as exc:
                if exc.diag:
                    self.state.record_diag({"step": exc.step, **exc.diag})
                # 只有讀資料那幾步壞掉才暫停：登入頁還沒輸入任何東西；驗證碼那幾步每次都是
                # 使用者自己按的（重試只是再登入一次、再寄一封），暫停只會把人擋在外面
                changed = exc.code == "SITE_CHANGED"
                pause = changed and exc.step not in (cathay_portal.STEP_LOGIN_PAGE, *OTP_STEPS)
                stage = bank_common.STAGE_LOGIN_PAGE if exc.step == cathay_portal.STEP_LOGIN_PAGE else exc.step or None
                self.state.record_error(exc.code, exc.detail, broken=pause, stage=stage)
                raise BankUserError(self._human(exc), 503 if changed else 502, exc.code) from exc
            except cathay_logic.CathayProtocolError as exc:
                self.state.record_error("BROKEN", str(exc), broken=True, stage="資料")
                st = self.state.load()
                raise BankUserError(
                    f"國泰的頁面格式與預期不同（{exc}），已暫停連線；{bank_common.resume_hint(st)}，或等待更新", 502, "BROKEN"
                ) from exc
            except Exception as exc:  # noqa: BLE001 — Playwright 自己的逾時／錯誤不能以「未預期的錯誤」冒出去
                first = (str(exc).splitlines() or [""])[0][:120]
                detail = bank_browser.mask(f"{type(exc).__name__}: {first}")
                self.state.record_error("BROWSER", detail)
                raise BankUserError(f"國泰網銀的自動操作出錯（{detail}），請重新查詢", 502, "BROWSER") from exc
            finally:
                if not keep_open:
                    try:
                        RUN(session.logout)
                    except Exception:  # noqa: BLE001
                        pass
                    try:
                        RUN(session.close)
                    except Exception:  # noqa: BLE001
                        pass
            self._snapshot = snap
            self.state.record_success()
            return snap

    def _collect(self, session: Any, salt: str) -> dict[str, Any]:
        now = datetime.now(timezone.utc).isoformat()
        rows = RUN(session.deposits)
        accounts = cathay_logic.deposit_accounts(rows, salt, now)
        notes: list[str] = ["國泰目前只抓台幣存款；外幣帳戶請手動維護"]
        cards: list[dict[str, Any]] | None
        cards_error: str | None = None
        card_tx: dict[str, Any] = {}
        try:
            raw = RUN(session.cards)
            overview = cathay_logic.parse_overview(raw.get("overviewText") or "")
            cards = cathay_logic.credit_cards(overview, raw.get("bills"), now)
            if cards:
                if cards[0]["remainingDueEstimated"]:
                    notes.append(ESTIMATE_NOTE)
                if raw.get("details") is not None:
                    items = cathay_logic.card_transactions(raw.get("details"))
                    partial = bool(raw.get("detailErrors"))
                    card_tx = {cards[0]["key"]: {"items": items, "partial": partial}}
                    notes.append(UNPOSTED_NOTE)
                    if partial:
                        notes.append(f"有 {raw['detailErrors']} 期帳單的明細這次沒抓到")
        except (PortalError, cathay_logic.CathayProtocolError) as exc:
            code = getattr(exc, "code", "BROKEN")
            detail = getattr(exc, "detail", "") or str(exc)
            cards = None
            cards_error = f"這次查不到國泰信用卡帳單（{code}：{detail}），存款照常更新；沒有國泰信用卡時也可能這樣"
        return {
            "accounts": accounts,
            "cards": cards,
            "cardsError": cards_error,
            "cardTransactions": card_tx,
            "notes": notes,
            "fetchedAt": time.time(),
        }

    @staticmethod
    def _human(exc: PortalError) -> str:
        if exc.code == "SITE_CHANGED" and exc.step == cathay_portal.STEP_LOGIN_PAGE:
            return f"國泰網銀的登入頁跟這個版本預期的不同（{exc.detail}）。沒有送出你的帳號密碼；下次查詢會先重新檢查登入頁，頁面恢復就能用"
        if exc.code == "SITE_CHANGED" and exc.step in OTP_STEPS:
            return f"國泰{exc.step}時{exc.detail}，這個版本還不認得這個畫面；已記下畫面結構（不含你的資料）。可以重新查詢再試一次，或等待更新"
        if exc.code == "SITE_CHANGED":
            return f"國泰{exc.step or '登入後'}時{exc.detail}，跟這個版本預期的不同；已暫停連線，{bank_common.BROKEN_COOLDOWN // 3600} 小時後會自動再試，或等待更新"
        if exc.code in ("TIMEOUT", "MAINTENANCE"):
            return f"{exc.detail}（{exc.step}）" if exc.step and exc.step not in exc.detail else exc.detail or "國泰網銀沒有回應，請稍後再試"
        step = f"{exc.step}時" if exc.step else ""
        return f"國泰{step}失敗（{exc.code}：{exc.detail}）" if exc.detail else f"國泰{step}失敗（{exc.code}）"


CONNECTOR = CathayConnector()


def _has_identity() -> bool:
    try:
        identity = secret_store.get(IDENTITY_KEY) or {}
    except Exception:  # noqa: BLE001
        return False
    return bool(identity.get("userId") and identity.get("account"))


def _reset_for_tests(root: Path) -> CathayConnector:
    global CONNECTOR
    CONNECTOR = CathayConnector()
    CONNECTOR.state = bank_common.StateFile(root / "cathay_state.json", cathay_portal.PROTOCOL_REV)
    return CONNECTOR
