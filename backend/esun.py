"""玉山的連線流程與快照快取（本機專用）。跟 `ctbc.py` 同一個形狀。

- 身分證字號與使用者名稱存 `secret_store`（`esun.identity`），密碼每次輸入、用完即丟。
- `fetch(password)` 登入一次，把存款總覽與信用卡抓成記憶體快照（10 分鐘）；plan／apply
  都用快照，不登入第二次。
- 別處已登入（9017）不自動接管：回 `ESUN_CONFIRM_REQUIRED`，使用者按過確認才帶
  `confirm` 重送（會把那邊的網銀登出）。
- 玉山沒有登出 API 可用（上游也沒有呼叫），session 交給伺服器逾時。
"""

from __future__ import annotations

import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import bank_common
import esun_client
import esun_logic
import portfolio
import secret_store
from bank_common import BankUserError
from esun_client import EsunConfirmRequired, EsunError, EsunSession

IDENTITY_KEY = "esun.identity"


class EsunConnector:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._snapshot: dict[str, Any] | None = None
        self._pending_confirm = False
        self.state = bank_common.StateFile(portfolio.resolve_data_dir() / "esun_state.json", esun_client.PROTOCOL_REV)

    def status(self) -> dict[str, Any]:
        with self._lock:
            st = self.state.load()
            identity = secret_store.get(IDENTITY_KEY) or {}
            snap = bank_common.fresh(self._snapshot)
            return {
                "configured": bool(identity.get("userId") and identity.get("account")),
                "secretStoreAvailable": secret_store.available(),
                "cryptoAvailable": esun_client.available(),
                "snapshotFresh": snap is not None,
                "snapshotAt": snap["fetchedAt"] if snap else None,
                "pendingConfirm": "duplicate-login" if self._pending_confirm else None,
                "broken": bool(st.get("broken")),
                "lastSyncAt": st.get("lastSyncAt"),
                "lastError": st.get("lastError"),
                "lastErrorCode": st.get("lastErrorCode"),
                # 這條登入路徑在上游沒有經過正式環境驗證，UI 要講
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
            self._pending_confirm = False
            return self.status()

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            snap = bank_common.fresh(self._snapshot)
            if snap is None:
                raise BankUserError("玉山的查詢結果已過期，請重新輸入密碼查詢", 428, "ESUN_NEEDS_QUERY")
            return snap

    def fetch(self, password: str, *, user_id: str | None = None, account: str | None = None, confirm: bool = False, salt: str) -> dict[str, Any]:
        if not password:
            raise BankUserError("請輸入網銀密碼")
        with self._lock:
            if not esun_client.available():
                raise BankUserError("需要安裝 cryptography 套件才能連線玉山：python -m pip install cryptography", 503, "NO_CRYPTO")
            if not secret_store.available():
                raise BankUserError("這個平台沒有可用的機密存放，無法保存玉山的登入身分", 503, "NO_SECRET_STORE")
            if self.state.load().get("broken"):
                raise BankUserError("玉山協定已變更，這個版本無法連線；請等待更新", 503, "BROKEN")
            identity = self._identity(user_id, account)
            confirm_dup = confirm and self._pending_confirm
            self._pending_confirm = False
            session = EsunSession()
            try:
                try:
                    session.login(identity["userId"], identity["account"], password, confirm_duplicate=confirm_dup)
                except EsunConfirmRequired as exc:
                    self._pending_confirm = True
                    raise BankUserError(
                        "玉山偵測到另一處已登入（例如你的手機 App 或網銀），繼續會把它登出。要繼續嗎？",
                        409,
                        "ESUN_CONFIRM_REQUIRED",
                        {"confirmKind": exc.kind},
                    ) from exc
                finally:
                    password = ""  # noqa: F841
                now = datetime.now(timezone.utc).isoformat()
                deposits = esun_logic.deposit_accounts(session.account_overview(), salt, now)
                cards = esun_logic.credit_cards(session.credit_card_overview(), session.credit_card_detail(), now)
            except EsunError as exc:
                self.state.record_error(exc.code, exc.detail, broken=exc.code in ("BAD_JSON", "BAD_SHAPE"))
                raise BankUserError(self._human(exc), 502, exc.code) from exc
            except esun_logic.EsunProtocolError as exc:
                self.state.record_error("BROKEN", str(exc), broken=True)
                raise BankUserError(f"玉山回應格式與預期不同（{exc}），已停用直到更新", 502, "BROKEN") from exc
            self._snapshot = {"accounts": deposits, "cards": cards, "fetchedAt": time.time()}
            self.state.record_success()
            return self._snapshot

    @staticmethod
    def _human(exc: EsunError) -> str:
        if exc.code == "LOGIN_ATTEMPTS":
            return "登入次數已達上限，未再送出"
        if exc.is_protocol:
            return f"玉山連線失敗（{exc.code}），可能是網路問題、玉山改版，或這條登入方式已不適用"
        return f"玉山回報 {exc.code}" + (f"：{exc.detail}" if exc.detail else "")


CONNECTOR = EsunConnector()


def _reset_for_tests(root: Path) -> EsunConnector:
    global CONNECTOR
    CONNECTOR = EsunConnector()
    CONNECTOR.state = bank_common.StateFile(root / "esun_state.json", esun_client.PROTOCOL_REV)
    return CONNECTOR
