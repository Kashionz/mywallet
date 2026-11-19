"""玉山的連線流程與快照快取（本機專用）。介面見 `bank_common` 與 `runtime.bank_connector()`。

2026-09 起舊版行動網銀已關閉，改接新版網銀（瀏覽器驅動在 `esun_portal.py`）：

- 身分證字號與使用者名稱存 `secret_store`（`esun.identity`），密碼每次輸入、用完即丟。
- `fetch(password)` 開一次瀏覽器、登入、把存款與信用卡抓成記憶體快照（10 分鐘）後
  關掉瀏覽器；plan／apply 都用快照，不登入第二次。
- 重複登入（9005）**不自動按確認**：瀏覽器停在那一頁（最多 `CONFIRM_TTL` 秒），回
  `ESUN_CONFIRM_REQUIRED`；使用者按「確認並繼續」後，`fetch(confirm=True)` 在**同一個
  頁面**按「確定登入」，不需要再輸入密碼。逾時就關掉瀏覽器，請使用者重新查詢。
- 網銀拒絕登入（密碼錯、鎖定、表單驗證…）一律原樣回報、**絕不重送**。
- 存款查不到 → 整次失敗（不當 0）；信用卡查不到 → 存款照常，卡片那段講原因。
"""

from __future__ import annotations

import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

import bank_common
import esun_logic
import esun_portal
import portfolio
import secret_store
from bank_common import BankUserError
from esun_portal import ConfirmRequired, LoginRejected, PortalError, VerificationRequired

IDENTITY_KEY = "esun.identity"
# 重複登入等使用者確認時，瀏覽器（連同已輸入的密碼欄位）最多留多久
CONFIRM_TTL = 90

# 測試換掉這兩個：不開瀏覽器、不走專屬執行緒
SESSION_FACTORY: Callable[[], Any] = esun_portal.PortalSession
RUN: Callable[[Callable[[], Any]], Any] = esun_portal.WORKER.run

TAIPEI = timezone(timedelta(hours=8))
CARDS_ESTIMATE_NOTE = "未繳清時以整期帳單金額計，已部分繳款時會偏高"


class EsunConnector:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._snapshot: dict[str, Any] | None = None
        # 等使用者確認重複登入的瀏覽器 session 與到期時間
        self._pending: tuple[Any, float] | None = None
        self._reaper: threading.Timer | None = None
        self.state = bank_common.StateFile(portfolio.resolve_data_dir() / "esun_state.json", esun_portal.PROTOCOL_REV)

    # ---------- 狀態 ----------

    def status(self) -> dict[str, Any]:
        with self._lock:
            st = self.state.load()
            identity = secret_store.get(IDENTITY_KEY) or {}
            snap = bank_common.fresh(self._snapshot)
            return {
                "configured": bool(identity.get("userId") and identity.get("account")),
                "secretStoreAvailable": secret_store.available(),
                "playwrightAvailable": esun_portal.available(),
                "edgeAvailable": esun_portal.edge_path() is not None,
                "snapshotFresh": snap is not None,
                "snapshotAt": snap["fetchedAt"] if snap else None,
                "pendingConfirm": "duplicate-login" if self._pending_alive() else None,
                "broken": self.state.latched() is not None,
                "lastSyncAt": st.get("lastSyncAt"),
                "lastError": st.get("lastError"),
                "lastErrorCode": st.get("lastErrorCode"),
                # 新版網銀的流程移植自上游、只有對登入頁做過實測，UI 要講
                "experimental": True,
            }

    def _identity(self, user_id: str | None, account: str | None) -> dict[str, Any]:
        identity = secret_store.get(IDENTITY_KEY) or {}
        user_id = (user_id or "").strip().upper() or str(identity.get("userId") or "")
        account = (account or "").strip() or str(identity.get("account") or "")
        if not user_id or not account:
            raise BankUserError("第一次使用請輸入身分證字號與網銀使用者名稱", 400, "ESUN_NEEDS_IDENTITY")
        if identity.get("userId") != user_id or identity.get("account") != account:
            identity = {"userId": user_id, "account": account}
            secret_store.put(IDENTITY_KEY, identity)
        return identity

    def forget(self) -> dict[str, Any]:
        with self._lock:
            secret_store.delete(IDENTITY_KEY)
            self._snapshot = None
            self._drop_pending()
            return self.status()

    def _raise_if_broken(self) -> None:
        # 登入頁壞掉不擋（開頁時會再檢查欄位、不輸入任何東西）；登入後壞掉才暫停一段時間
        st = self.state.latched()
        if st is not None:
            why = f"（{st['lastError']}）" if st.get("lastError") else ""
            raise BankUserError(
                f"玉山網銀的頁面或協定跟這個版本預期的不同{why}，已暫停連線；{bank_common.resume_hint(st)}，或等待更新",
                503,
                "BROKEN",
            )

    # ---------- 重複登入等確認 ----------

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

    def _keep_pending(self, session: Any) -> None:
        self._pending = (session, time.time() + CONFIRM_TTL)
        # 逾時自動關掉瀏覽器（裡面還有已輸入的密碼欄位）
        self._reaper = threading.Timer(CONFIRM_TTL, self._expire_pending, args=(session,))
        self._reaper.daemon = True
        self._reaper.start()

    def _expire_pending(self, session: Any) -> None:
        with self._lock:
            if self._pending is not None and self._pending[0] is session:
                self._drop_pending()

    # ---------- 快照 ----------

    def snapshot(self) -> dict[str, Any]:
        """給 plan／apply 用。從沒查過跟查過但過期，要講不同的話。"""
        with self._lock:
            if self._snapshot is None:
                self._raise_if_broken()
            snap = bank_common.fresh(self._snapshot)
            if snap is not None:
                return snap
            if self._snapshot is not None:
                raise BankUserError("玉山的查詢結果已過期，請重新輸入密碼查詢", 428, "ESUN_NEEDS_QUERY")
            if not _has_identity():
                raise BankUserError("第一次使用請輸入身分證字號、網銀使用者名稱與密碼", 428, "ESUN_NEEDS_IDENTITY")
            raise BankUserError("輸入網銀密碼，查詢玉山的存款與信用卡", 428, "ESUN_NEEDS_QUERY")

    # ---------- 查詢 ----------

    def fetch(
        self,
        password: str,
        *,
        user_id: str | None = None,
        account: str | None = None,
        confirm: bool = False,
        salt: str,
        **_other_banks: Any,  # 國泰的 OTP 參數；玉山沒有這一步
    ) -> dict[str, Any]:
        with self._lock:
            if not esun_portal.available():
                raise BankUserError("玉山網銀的瀏覽器元件未就緒；請確認網路連線後重新啟動 MyWallet", 503, "NO_PLAYWRIGHT")
            if esun_portal.edge_path() is None:
                raise BankUserError("找不到 Microsoft Edge：玉山新版網銀要用 Edge 在背景登入", 503, "NO_EDGE")
            if not secret_store.available():
                raise BankUserError("這個平台沒有可用的機密存放，無法保存玉山的登入身分", 503, "NO_SECRET_STORE")
            self._raise_if_broken()

            resumed = confirm and self._pending_alive()
            if confirm and not resumed:
                self._drop_pending()
                raise BankUserError("等待確認太久，瀏覽器已關閉；請重新輸入密碼查詢", 428, "ESUN_NEEDS_QUERY")
            if not resumed and not password:
                raise BankUserError("請輸入網銀密碼")

            keep_open = False
            if resumed:
                session = self._pending[0]  # type: ignore[index]
                if self._reaper is not None:
                    self._reaper.cancel()
                    self._reaper = None
                self._pending = None
            else:
                self._drop_pending()
                identity = self._identity(user_id, account)
                session = SESSION_FACTORY()
            try:
                try:
                    if resumed:
                        RUN(session.confirm)
                    else:
                        RUN(session.open)
                        self.state.clear_broken()  # 登入頁欄位都在：之前登入頁的「改版」只是暫時的
                        RUN(lambda: session.login(identity["userId"], identity["account"], password))
                except ConfirmRequired as exc:
                    keep_open = True
                    self._keep_pending(session)
                    raise BankUserError(
                        "玉山偵測到另一處已登入（例如你的手機 App 或網銀），繼續會把它登出。要繼續嗎？",
                        409,
                        "ESUN_CONFIRM_REQUIRED",
                        {"confirmKind": "duplicate-login"},
                    ) from exc
                finally:
                    password = ""  # noqa: F841
                snap = self._collect(session, salt)
            except LoginRejected as exc:
                self.state.record_error(exc.code, exc.detail)
                raise BankUserError(self._login_rejected(exc), 502, "ESUN_LOGIN_REJECTED") from exc
            except VerificationRequired as exc:
                self.state.record_error(exc.code, exc.detail)
                raise BankUserError(
                    f"玉山要求額外驗證（{exc.detail}）。請先用官方 App 或網銀完成，再回來查詢", 428, "ESUN_VERIFICATION"
                ) from exc
            except PortalError as exc:
                changed = exc.code == "SITE_CHANGED"
                stage = bank_common.STAGE_LOGIN_PAGE if exc.step == "開啟登入頁" else exc.step or None
                self.state.record_error(exc.code, exc.detail, broken=changed, stage=stage)
                raise BankUserError(self._human(exc), 503 if changed else 502, exc.code) from exc
            except esun_logic.EsunProtocolError as exc:
                self.state.record_error("BROKEN", str(exc), broken=True, stage="資料")
                raise BankUserError(
                    f"玉山回應格式與預期不同（{exc}），已暫停連線；{bank_common.resume_hint(self.state.load())}，或等待更新", 502, "BROKEN"
                ) from exc
            finally:
                if not keep_open:
                    try:
                        RUN(session.close)
                    except Exception:  # noqa: BLE001
                        pass
            self._snapshot = snap
            self.state.record_success()
            return snap

    def _collect(self, session: Any, salt: str) -> dict[str, Any]:
        now = datetime.now(timezone.utc).isoformat()
        dep = RUN(session.deposits)
        accounts = esun_logic.deposit_accounts(dep.get("tw") or [], dep.get("fr") or [], salt, now)
        notes: list[str] = []
        if dep.get("frError"):
            notes.append(f"外幣存款這次查不到（{dep['frError']}），外幣帳戶餘額不變")
        cards: list[dict[str, Any]] | None
        cards_error: str | None = None
        card_tx: dict[str, Any] = {}
        try:
            raw = RUN(session.cards)
            cards = esun_logic.credit_cards(raw.get("overview"), raw.get("bill"), raw.get("period"), raw.get("cardNos") or [], now)
            # 欄位清單（只有鍵名與格式、沒有值）留在狀態檔，日期或金額解析不到時看這份
            self.state.record_diag(
                {
                    "overview": esun_logic.shape(raw.get("overview")),
                    "overviewError": raw.get("overviewError"),
                    "bill": esun_logic.shape(raw.get("bill")),
                    "period": esun_logic.shape(raw.get("period")),
                    # 即時消費紀錄的外層（不含明細列）：看看有沒有未入帳合計可以取代總覽
                    "realtime": esun_logic.shape({k: v for k, v in (raw.get("realtime") or {}).items() if k != "transList"}),
                    "realtimeMenu": raw.get("realtimeMenu"),
                    # 未入帳刷卡明細：API 路徑與回應形狀（明細列只留第一筆的形狀）
                    "unbilled": {
                        "path": (raw.get("unbilled") or {}).get("path"),
                        "error": (raw.get("unbilled") or {}).get("error"),
                        "body": esun_logic.shape((raw.get("unbilled") or {}).get("body")),
                        # 每個分組的列（只有代號與月份）：查未入帳合計為什麼跟玉山 App 不同時看這份
                        "groups": esun_logic.unbilled_structure((raw.get("unbilled") or {}).get("body")),
                    },
                    "parsed": {
                        k: (cards[0].get(k) is not None) if cards else None
                        for k in ("paymentDueDate", "statementClosingDate", "billingPeriod", "unpostedAmount", "remainingDue")
                    },
                }
            )
            if cards:
                notes.append(CARDS_ESTIMATE_NOTE)
                problem = esun_logic.overview_unposted_problem(raw.get("overview"), raw.get("overviewError"))
                if problem:
                    notes.append(f"下期未入帳為估計值（{problem}）")
            tx = self._transactions(raw, cards)
            if tx is not None:
                card_tx = tx
            if raw.get("txErrors"):
                notes.append("刷卡明細這次沒抓完整：" + "、".join(raw["txErrors"]))
        except (PortalError, esun_logic.EsunProtocolError) as exc:
            code = getattr(exc, "code", "BROKEN")
            detail = getattr(exc, "detail", "") or ""
            cards = None
            why = f"{code}：{detail}" if detail else code
            cards_error = f"這次查不到玉山信用卡帳單（{why}），存款照常更新；沒有玉山信用卡時也可能這樣"
        return {
            "accounts": accounts,
            "cards": cards,
            "cardsError": cards_error,
            "cardTransactions": card_tx,
            "notes": notes,
            "fetchedAt": time.time(),
        }

    @staticmethod
    def _transactions(raw: dict[str, Any], cards: list[dict[str, Any]]) -> dict[str, Any] | None:
        """`{卡片負債的 key: {items, partial, unpostedFeed}}`；明細與未入帳都沒抓到回 None（保留上次存的）。"""
        unbilled_raw = raw.get("unbilled") or {}
        unbilled = unbilled_raw.get("body") if not unbilled_raw.get("error") and isinstance(unbilled_raw.get("body"), dict) else None
        if not cards or (raw.get("history") is None and raw.get("realtime") is None and unbilled is None):
            return None
        today = datetime.now(TAIPEI).date().isoformat()
        items = esun_logic.card_transactions(raw.get("history"), raw.get("realtime"), today, unbilled)
        feed = "unbilled" if unbilled is not None else ("realtime" if raw.get("realtime") is not None else None)
        return {cards[0]["key"]: {"items": items, "partial": bool(raw.get("txErrors")), "unpostedFeed": feed}}

    @staticmethod
    def _login_rejected(exc: LoginRejected) -> str:
        said = f"代碼 {exc.code}" + (f"：{exc.detail}" if exc.detail else "")
        return (
            f"玉山拒絕登入（{said}）。請先確認用官方 App 或網銀登得進去、身分證字號與使用者名稱正確；"
            "連續輸錯密碼可能被玉山鎖住，這裡不會自動重送"
        )

    @staticmethod
    def _human(exc: PortalError) -> str:
        if exc.code == "SITE_CHANGED":
            if exc.step == "開啟登入頁":
                return f"玉山網銀的登入頁跟預期不同（{exc.detail}），可能又改版了；沒有送出你的帳號密碼，下次查詢會再檢查一次"
            return f"玉山網銀{exc.step or '登入後'}的頁面跟預期不同（{exc.detail}），已暫停連線；{bank_common.BROKEN_COOLDOWN // 3600} 小時後會自動再試"
        if exc.code == "BROWSER":
            return f"無法用 Edge 開啟玉山網銀（{exc.detail}）"
        if exc.code == "TIMEOUT":
            return f"玉山網銀{('在' + exc.step + '時') if exc.step else ''}沒有回應，請稍後再試"
        where = f"{exc.step}時" if exc.step else ""
        return f"玉山{where}失敗（{exc.code}" + (f"：{exc.detail}" if exc.detail else "") + "）"


CONNECTOR = EsunConnector()


def _has_identity() -> bool:
    try:
        identity = secret_store.get(IDENTITY_KEY) or {}
    except Exception:  # noqa: BLE001  機密存放不可用：當成還沒設定，查詢時會講清楚
        return False
    return bool(identity.get("userId") and identity.get("account"))


def _reset_for_tests(root: Path) -> EsunConnector:
    global CONNECTOR
    CONNECTOR = EsunConnector()
    CONNECTOR.state = bank_common.StateFile(root / "esun_state.json", esun_portal.PROTOCOL_REV)
    return CONNECTOR
