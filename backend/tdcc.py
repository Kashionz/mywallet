"""集保 e 存摺的 session、OTP 流程與熔斷（本機專用，不進雲端容器）。

狀態機：
    unconfigured ─connect→ awaiting_otp ─otp→ healthy
                 └────────────────────────→ healthy（已受信任的裝置）
    healthy ─session 過期／帳密錯→ needs_action ─connect（只要密碼）→ …
    回應形狀不符 → broken（`bank_common.BROKEN_COOLDOWN` 後或 PROTOCOL_REV 變更時解除）
    集保忙碌／維護／網路斷線（`TdccError.is_transient`）→ 狀態不變，只記錯誤

集保的 token 閒置一下就會被登出（T8000：「閒置時間過久或您已於其它裝置登入」），
存著的 token 下次多半已經死了。所以登入成功的當下就把交割戶餘額（TSP006）與庫存
（TR001）一起抓回來，在記憶體放 `bank_common.SNAPSHOT_TTL`：接著的比對、套用、
對帳都用這份快照，不必賭 token 還活著。快照過期才用 token 重查；token 死了就請使用者
在當下的視窗輸入密碼（身分證字號與 deviceId 記在 `secret_store`，不必重打）。

三條規則（類比 CLAUDE.md 規則 4「不要拿密碼去試登入」的精神）：
1. **密碼不落地。** 使用者選了「不記住」：connect() 用完就丟，之後只靠 tokenId。
   token 死了就回 needs_action，請使用者回設定頁重新輸入；**不自動重登**。
2. **帳密錯只送一次。** AU001 回非裝置驗證類的錯誤就停，狀態標 needs_action。
3. **寄 OTP 只在使用者按鈕的那個請求裡發生**，60 秒內最多 1 次、15 分鐘內最多 3 次，
   而且計數落在 tdcc_state.json，重載後端不會歸零。背景路徑永遠不寄。

機密（身分證字號、deviceId、tokenId）在 `secret_store`；密碼連那裡都不進。
`tdcc_state.json` 只放狀態與時間，沒有任何個資。
"""

from __future__ import annotations

import json
import secrets
import threading
import time
from pathlib import Path
from typing import Any, Callable

import bank_common
import portfolio
import secret_store
import tdcc_client
import tdcc_logic
from tdcc_client import TdccClient, TdccError

STATE_PATH = portfolio.resolve_data_dir() / "tdcc_state.json"
IDENTITY_KEY = "tdcc.identity"
SESSION_KEY = "tdcc.session"

OTP_TTL_SECONDS = 300
OTP_RESEND_COOLDOWN = 60
OTP_RESEND_WINDOW = 15 * 60
OTP_RESEND_MAX = 3
OTP_VERIFY_MAX = 3
OTP_VERIFY_COOLDOWN = 15 * 60
# 登入成功後順手抓快照（測試換成 False，只測 token 路徑）
PREFETCH_AFTER_LOGIN = True

NEEDS_LOGIN = "集保尚未連線：請輸入集保 e 存摺密碼登入"
SESSION_EXPIRED = "集保的登入已失效（閒置一段時間或在手機 App 登入都會被登出）：請輸入集保密碼重新登入"

STATUSES = ("unconfigured", "awaiting_otp", "healthy", "needs_action", "broken")


class TdccUserError(Exception):
    """要給使用者看的一行字。`status` 是建議的 HTTP 狀態碼。"""

    def __init__(self, message: str, status: int = 400, code: str = "") -> None:
        super().__init__(message)
        self.status = status
        self.code = code


def _empty_state() -> dict[str, Any]:
    return {
        "status": "unconfigured",
        "lastSyncAt": None,
        "lastErrorCode": None,
        "lastErrorAt": None,
        "lastError": None,
        "otpSentAt": [],
        "otpFailures": 0,
        "otpBlockedUntil": 0,
        "brokenAt": None,
        "protocolRev": tdcc_client.PROTOCOL_REV,
    }


class TdccSession:
    """單例。一次只有一條請求鏈（Lock），OTP challenge 只放記憶體。"""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._connect_gate = threading.Lock()
        self._challenge: dict[str, Any] | None = None
        # 登入當下抓回來的原始回應：{"at", "balances", "positions"}；只放記憶體
        self._snapshot: dict[str, Any] | None = None

    # ---------- 狀態檔 ----------

    def _load_state(self) -> dict[str, Any]:
        if not STATE_PATH.exists():
            return _empty_state()
        try:
            data = json.loads(STATE_PATH.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return _empty_state()
        base = _empty_state()
        if isinstance(data, dict):
            base.update({k: data.get(k, v) for k, v in base.items()})
        if base["status"] not in STATUSES:
            base["status"] = "unconfigured"
        # 協定改版後、或暫停夠久了，解除 broken（舊狀態檔沒有 brokenAt：從最後一次錯誤算）
        if base["status"] == "broken":
            since = float(base.get("brokenAt") or base.get("lastErrorAt") or 0)
            if base.get("protocolRev") != tdcc_client.PROTOCOL_REV or time.time() - since >= bank_common.BROKEN_COOLDOWN:
                base["status"] = "needs_action"
                base["brokenAt"] = None
        return base

    def _save_state(self, state: dict[str, Any]) -> None:
        state["protocolRev"] = tdcc_client.PROTOCOL_REV
        STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
        tmp = STATE_PATH.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(STATE_PATH)

    def _set(self, status: str, *, error: TdccError | str | None = None, synced: bool = False) -> None:
        state = self._load_state()
        if status == "broken" and state["status"] != "broken":
            state["brokenAt"] = time.time()
        elif status != "broken":
            state["brokenAt"] = None
        state["status"] = status
        if error is not None:
            state["lastErrorCode"] = error.code if isinstance(error, TdccError) else "ERR"
            state["lastError"] = str(error) if not isinstance(error, TdccError) else (error.detail or error.code)
            state["lastErrorAt"] = time.time()
        if synced:
            state["lastSyncAt"] = time.time()
        if status == "healthy" and error is None:
            state["lastErrorCode"] = None
            state["lastError"] = None
            state["lastErrorAt"] = None
        self._save_state(state)

    # ---------- 對外狀態 ----------

    def status(self) -> dict[str, Any]:
        """只回布林、時間與錯誤碼，沒有任何識別資料。"""
        with self._lock:
            state = self._load_state()
            identity = secret_store.get(IDENTITY_KEY) or {}
            session = secret_store.get(SESSION_KEY) or {}
            challenge = self._challenge if self._challenge and self._challenge["expiresAt"] > time.time() else None
            snap = self._fresh_snapshot()
            if challenge is None and state["status"] == "awaiting_otp":
                # 重啟後端或逾時：challenge 沒了，回到需要重新連線
                state["status"] = "needs_action"
                self._save_state(state)
            return {
                "status": state["status"],
                "configured": bool(identity.get("userId")),
                "hasSession": bool(session.get("tokenId")),
                "secretStoreAvailable": secret_store.available(),
                "cryptoAvailable": tdcc_client.available(),
                "awaitingOtp": challenge is not None,
                "otpChannel": challenge["channel"] if challenge else None,
                "otpExpiresAt": challenge["expiresAt"] if challenge else None,
                "otpResendAvailableAt": self._resend_available_at(state),
                "snapshotAt": snap["at"] if snap else None,
                "lastSyncAt": state.get("lastSyncAt"),
                "lastErrorCode": state.get("lastErrorCode"),
                "lastError": state.get("lastError"),
                "lastErrorAt": state.get("lastErrorAt"),
            }

    # ---------- 裝置身分 ----------

    def _identity_for(self, user_id: str) -> dict[str, Any]:
        """同一個身分證字號沿用 deviceId（換了才重置），**在第一個請求之前就落地**。"""
        identity = secret_store.get(IDENTITY_KEY) or {}
        if identity.get("userId") != user_id or not identity.get("deviceId"):
            identity = {
                "userId": user_id,
                "deviceId": secrets.token_hex(8),  # 16 hex，跟上游一樣
                "devType": "Android:14",
                "devModel": "SM-G991B",
            }
            secret_store.put(IDENTITY_KEY, identity)
            secret_store.delete(SESSION_KEY)
            self._snapshot = None
        return identity

    def _client(self, identity: dict[str, Any], token_id: str | None) -> TdccClient:
        return TdccClient(identity["deviceId"], identity["devType"], identity["devModel"], token_id=token_id)

    def _save_session(self, client: TdccClient) -> None:
        if client.token_id:
            secret_store.put(SESSION_KEY, {"tokenId": client.token_id})

    # ---------- 快照 ----------

    def _fresh_snapshot(self) -> dict[str, Any] | None:
        snap = self._snapshot
        if snap and time.time() - float(snap["at"]) < bank_common.SNAPSHOT_TTL:
            return snap
        return None

    def _prefetch(self, client: TdccClient) -> None:
        """登入（或 OTP）成功的當下抓交割戶餘額與庫存。失敗不影響登入：之後再用 token 查。"""
        self._snapshot = None
        if not PREFETCH_AFTER_LOGIN:
            return
        snap: dict[str, Any] = {"at": time.time(), "balances": None, "positions": None}
        for key, call in (("balances", client.bank_balances), ("positions", client.positions)):
            try:
                snap[key] = call()
            except TdccError as exc:
                if exc.is_transient or exc.session_expired:
                    break  # 網路斷了或 token 一拿到就死：後面那支也不用試
        if snap["balances"] is not None or snap["positions"] is not None:
            self._snapshot = snap
        self._save_session(client)  # token 可能被輪替

    def _logged_in(self, client: TdccClient) -> dict[str, Any]:
        self._challenge = None
        self._save_session(client)
        self._prefetch(client)
        self._set("healthy")
        return self.status()

    # ---------- OTP 寄送節流 ----------

    def _resend_available_at(self, state: dict[str, Any], *, ignore_cooldown: bool = False) -> float | None:
        sent = [float(t) for t in state.get("otpSentAt") or []]
        now = time.time()
        recent = [t for t in sent if now - t < OTP_RESEND_WINDOW]
        candidates: list[float] = []
        if recent and not ignore_cooldown:
            candidates.append(max(recent) + OTP_RESEND_COOLDOWN)
        if len(recent) >= OTP_RESEND_MAX:
            candidates.append(min(recent) + OTP_RESEND_WINDOW)
        at = max(candidates) if candidates else None
        return at if at and at > now else None

    def _mark_otp_sent(self) -> None:
        state = self._load_state()
        now = time.time()
        sent = [float(t) for t in state.get("otpSentAt") or []]
        state["otpSentAt"] = [t for t in sent if now - t < OTP_RESEND_WINDOW] + [now]
        self._save_state(state)

    def _guard_resend(self, *, ignore_cooldown: bool = False) -> None:
        at = self._resend_available_at(self._load_state(), ignore_cooldown=ignore_cooldown)
        if at:
            wait = int(at - time.time()) + 1
            raise TdccUserError(f"驗證碼寄送太頻繁，請 {wait} 秒後再試", 429, "OTP_THROTTLED")

    def _guard_otp_verification(self) -> None:
        state = self._load_state()
        until = float(state.get("otpBlockedUntil") or 0)
        if until > time.time():
            raise TdccUserError("驗證碼錯誤次數過多，請 15 分鐘後重新連線", 429, "OTP_THROTTLED")
        if until:
            state.update(otpFailures=0, otpBlockedUntil=0)
            self._save_state(state)

    # ---------- 流程 ----------

    def _require_ready(self) -> None:
        if not tdcc_client.available():
            raise TdccUserError(
                "需要安裝 cryptography 套件才能連線集保：python -m pip install cryptography", 503, "NO_CRYPTO"
            )
        if not secret_store.available():
            raise TdccUserError("這個平台沒有可用的機密存放（DPAPI／鑰匙圈），無法保存集保裝置身分", 503, "NO_SECRET_STORE")

    def connect(self, user_id: str | None, password: str) -> dict[str, Any]:
        """使用者按下「連線」：CM001 → AU001；需要驗證就寄 email OTP 並停在 awaiting_otp。

        `user_id` 留空就用上次存下的身分證字號（重新連線只要密碼）。密碼只活在這個函式裡。
        """
        user_id = (user_id or "").strip().upper() or str((secret_store.get(IDENTITY_KEY) or {}).get("userId") or "")
        if not user_id:
            raise TdccUserError("第一次連線請輸入身分證字號與集保密碼", 400, "TDCC_NEEDS_IDENTITY")
        if not password:
            raise TdccUserError("請輸入集保 e 存摺密碼")
        # 瀏覽器等待逾時後，原請求仍可能在後端執行。不要把第二次登入排隊，
        # 否則第一次成功寄出的 OTP 會被後續登入覆蓋，且可能多試一次帳密。
        if not self._connect_gate.acquire(blocking=False):
            raise TdccUserError("集保仍在連線中，請稍後查看狀態", 409, "CONNECT_IN_PROGRESS")
        try:
            return self._connect_once(user_id, password)
        finally:
            self._connect_gate.release()

    def _connect_once(self, user_id: str, password: str) -> dict[str, Any]:
        with self._lock:
            self._require_ready()
            self._guard_otp_verification()
            self._raise_if_broken()
            identity = self._identity_for(user_id)
            client = self._client(identity, None)
            client.max_login_attempts = 1  # 帳密只試一次
            try:
                client.initial_token()
                result = client.login(user_id, password)
                needs_otp = tdcc_logic.login_needs_otp(result)
            except TdccError as exc:
                if exc.needs_device_verification:
                    needs_otp = True
                else:
                    self._fail(exc)
                    raise TdccUserError(self._human(exc), 502, exc.code) from exc
            finally:
                password = ""  # noqa: F841 — 明確丟掉
            if not needs_otp:
                return self._logged_in(client)
            # 要驗證：寄 email OTP（這是使用者按鈕觸發的請求）
            self._guard_resend()
            try:
                client.request_email_otp(user_id, user_triggered=True)
            except TdccError as exc:
                self._fail(exc)
                raise TdccUserError(self._human(exc), 502, exc.code) from exc
            self._mark_otp_sent()
            self._challenge = {
                "client": client,
                "userId": user_id,
                "channel": "email",
                "expiresAt": time.time() + OTP_TTL_SECONDS,
            }
            self._set("awaiting_otp")
            return self.status()

    def submit_otp(self, otp: str) -> dict[str, Any]:
        otp = otp.strip()
        with self._lock:
            self._guard_otp_verification()
            ch = self._challenge
            if not ch or ch["expiresAt"] <= time.time():
                self._challenge = None
                self._set("needs_action")
                raise TdccUserError("驗證已逾時，請重新連線", 410, "OTP_SESSION_EXPIRED")
            if not otp:
                raise TdccUserError("請輸入驗證碼")
            client: TdccClient = ch["client"]
            try:
                result = client.verify_otp(ch["userId"], otp, ch["channel"])
            except TdccError as exc:
                state = self._load_state()
                state["otpFailures"] = int(state.get("otpFailures") or 0) + 1
                if state["otpFailures"] >= OTP_VERIFY_MAX:
                    state["otpBlockedUntil"] = time.time() + OTP_VERIFY_COOLDOWN
                    state["status"] = "needs_action"
                    self._challenge = None
                    self._save_state(state)
                    raise TdccUserError("驗證碼錯誤次數過多，請 15 分鐘後重新連線", 429, "OTP_THROTTLED") from exc
                self._save_state(state)
                if exc.otp_expired:
                    raise TdccUserError("驗證碼已過期，請重新寄送", 400, exc.code) from exc
                if exc.is_protocol:
                    self._fail(exc)
                    raise TdccUserError(self._human(exc), 502, exc.code) from exc
                # 打錯驗證碼：challenge 留著讓使用者再試
                raise TdccUserError(self._human(exc), 400, exc.code) from exc
            if ch["channel"] == "email" and tdcc_logic.otp_needs_sms(result):
                # 第二段簡訊是流程本身要的，不是使用者重寄：只受 15 分鐘上限約束
                self._guard_resend(ignore_cooldown=True)
                try:
                    client.request_mobile_otp(ch["userId"], user_triggered=True)
                except TdccError as exc:
                    self._fail(exc)
                    raise TdccUserError(self._human(exc), 502, exc.code) from exc
                self._mark_otp_sent()
                ch["channel"] = "sms"
                ch["expiresAt"] = time.time() + OTP_TTL_SECONDS
                self._set("awaiting_otp")
                return self.status()
            state = self._load_state()
            state.update(otpFailures=0, otpBlockedUntil=0)
            self._save_state(state)
            return self._logged_in(client)

    def resend_otp(self) -> dict[str, Any]:
        with self._lock:
            self._guard_otp_verification()
            ch = self._challenge
            if not ch or ch["expiresAt"] <= time.time():
                self._challenge = None
                self._set("needs_action")
                raise TdccUserError("驗證已逾時，請重新連線", 410, "OTP_SESSION_EXPIRED")
            self._guard_resend()
            client: TdccClient = ch["client"]
            try:
                if ch["channel"] == "sms":
                    client.request_mobile_otp(ch["userId"], user_triggered=True)
                else:
                    client.request_email_otp(ch["userId"], user_triggered=True)
            except TdccError as exc:
                raise TdccUserError(self._human(exc), 502, exc.code) from exc
            self._mark_otp_sent()
            ch["expiresAt"] = time.time() + OTP_TTL_SECONDS
            return self.status()

    def disconnect(self, *, forget_device: bool = False) -> dict[str, Any]:
        with self._lock:
            self._challenge = None
            self._snapshot = None
            secret_store.delete(SESSION_KEY)
            if forget_device:
                secret_store.delete(IDENTITY_KEY)
            state = self._load_state()
            state["status"] = "unconfigured" if forget_device or not secret_store.get(IDENTITY_KEY) else "needs_action"
            state["lastError"] = None
            state["lastErrorCode"] = None
            self._save_state(state)
            return self.status()

    # ---------- 查詢（背景／同步路徑用；絕不寄 OTP、絕不重登） ----------

    def settlement_accounts(self, salt: str) -> list[dict[str, Any]]:
        """交割戶餘額：還新鮮的快照優先，否則用存著的 tokenId 查。沒有 session 或 session 死了就 raise。"""
        with self._lock:
            payload = self._query("balances", lambda c: c.bank_balances())
            try:
                accounts = tdcc_logic.settlement_accounts(payload, salt, _now_iso())
            except tdcc_logic.TdccProtocolError as exc:
                raise self._broken(exc) from exc
            self._set("healthy", synced=True)
            return accounts

    def stock_holdings(self) -> list[dict[str, Any]]:
        """TR001：各券商的集保庫存。跟 settlement_accounts 同一套守則（不登入、不寄 OTP）。"""
        with self._lock:
            payload = self._query("positions", lambda c: c.positions())
            try:
                holdings = tdcc_logic.stock_holdings(payload)
            except tdcc_logic.TdccProtocolError as exc:
                raise self._broken(exc) from exc
            self._set("healthy", synced=True)
            return holdings

    def _query(self, key: str, call: Callable[[TdccClient], dict[str, Any]]) -> dict[str, Any]:
        snap = self._fresh_snapshot()
        if snap is not None and snap.get(key) is not None:
            return snap[key]
        identity = secret_store.get(IDENTITY_KEY) or {}
        session = secret_store.get(SESSION_KEY) or {}
        if not identity.get("deviceId") or not session.get("tokenId"):
            raise TdccUserError(NEEDS_LOGIN, 409, "TDCC_NEEDS_VERIFICATION")
        self._raise_if_broken()
        client = self._client(identity, session["tokenId"])
        client.max_login_attempts = 0  # 這條路徑不允許任何登入
        try:
            payload = call(client)
        except TdccError as exc:
            if exc.session_expired:
                secret_store.delete(SESSION_KEY)
                self._snapshot = None
                self._set("needs_action", error=exc)
                raise TdccUserError(SESSION_EXPIRED, 409, "TDCC_NEEDS_VERIFICATION") from exc
            self._fail(exc)
            raise TdccUserError(self._human(exc), 502, exc.code) from exc
        # token 可能被輪替；查到的也放進快照，同一次同步的套用不必再打一次
        self._save_session(client)
        if snap is None:
            self._snapshot = snap = {"at": time.time(), "balances": None, "positions": None}
        snap[key] = payload
        return payload

    def _raise_if_broken(self) -> None:
        state = self._load_state()
        if state["status"] != "broken":
            return
        why = f"（{state['lastError']}）" if state.get("lastError") else ""
        hint = bank_common.resume_hint({"brokenAt": state.get("brokenAt") or state.get("lastErrorAt")})
        raise TdccUserError(f"集保的回應格式跟這個版本預期的不同{why}，已暫停連線；{hint}，或等待更新", 503, "BROKEN")

    def _broken(self, exc: Exception) -> TdccUserError:
        self._snapshot = None
        self._set("broken", error=str(exc))
        return TdccUserError(
            f"集保回應格式與預期不同（{exc}），已暫停連線；{bank_common.BROKEN_COOLDOWN // 3600} 小時後會自動再試，或等待更新",
            502,
            "BROKEN",
        )

    # ---------- 錯誤 ----------

    def _fail(self, exc: TdccError) -> None:
        if exc.is_transient:
            # 集保忙碌或網路斷線：token 可能還活著，狀態不動，只記下錯誤
            self._set(self._load_state()["status"], error=exc)
            return
        self._set("broken" if exc.is_protocol else "needs_action", error=exc)

    @staticmethod
    def _human(exc: TdccError) -> str:
        if exc.code == "NETWORK_TIMEOUT":
            return "集保連線逾時，請確認網路後稍後再試"
        if exc.code == "NETWORK_ERROR":
            return "無法連線到集保，請確認網路後稍後再試"
        if exc.code == "HTTP_429":
            return "集保說請求太頻繁，請過幾分鐘再試"
        if exc.is_transient:
            return f"集保暫時沒有回應（{exc.code.replace('_', ' ')}），可能在維護，請稍後再試"
        if exc.is_protocol:
            return f"集保連線失敗（{exc.code}），可能是網路問題或集保改版"
        if exc.code == "LOGIN_ATTEMPTS":
            return "登入次數已達上限，未再送出"
        detail = exc.detail or ""
        return f"集保回報 {exc.code}" + (f"：{detail}" if detail else "")


def _now_iso() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat()


SESSION = TdccSession()


def _reset_for_tests(root: Path) -> TdccSession:
    global STATE_PATH, SESSION
    STATE_PATH = root / "tdcc_state.json"
    SESSION = TdccSession()
    return SESSION
