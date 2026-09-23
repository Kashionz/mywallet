"""中信的連線流程與快照快取（本機專用）。

中信沒有可復用的 session：每次查詢都是一次完整登入（bootstrap → login → 查詢 → 登出）。
使用者選了「不記住密碼」，所以：
- 身分證字號、使用者代號、deviceCode 存 `secret_store`（`ctbc.identity`），密碼每次輸入。
- `fetch(password)` 一次把活存與信用卡都查回來，放記憶體快取 `SNAPSHOT_TTL` 秒。
  plan 用它、**apply 也用它**（不再登入第二次）。這仍守住「金額不信任前端」：
  快照是後端自己查的；只是「查詢時刻」提前到 plan 而已。過期就請使用者重新查。
- 重複登入／裝置確認一律**丟回 UI 問使用者**，不自動確認；使用者按下後帶 `confirm`
  重送一次，這是這個 session 物件允許的第二次登入。
"""

from __future__ import annotations

import json
import secrets
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import ctbc_client
import ctbc_logic
import portfolio
import secret_store
from ctbc_client import CtbcConfirmRequired, CtbcError, CtbcSession, CtbcVerificationRequired

STATE_PATH = portfolio.resolve_data_dir() / "ctbc_state.json"
IDENTITY_KEY = "ctbc.identity"
SNAPSHOT_TTL = 10 * 60


class CtbcUserError(Exception):
    def __init__(self, message: str, status: int = 400, code: str = "", extra: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.extra = extra or {}


class CtbcConnector:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._snapshot: dict[str, Any] | None = None
        # 上一次登入被問「要繼續嗎」時留下的時間戳，等使用者確認後重送
        self._pending_confirm: dict[str, str] | None = None

    # ---------- 狀態 ----------

    def _load_state(self) -> dict[str, Any]:
        base = {"lastSyncAt": None, "lastError": None, "lastErrorCode": None, "lastErrorAt": None, "broken": False, "protocolRev": ctbc_client.PROTOCOL_REV}
        if not STATE_PATH.exists():
            return base
        try:
            data = json.loads(STATE_PATH.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return base
        if isinstance(data, dict):
            base.update({k: data.get(k, v) for k, v in base.items()})
        if base["broken"] and base.get("protocolRev") != ctbc_client.PROTOCOL_REV:
            base["broken"] = False
        return base

    def _save_state(self, state: dict[str, Any]) -> None:
        state["protocolRev"] = ctbc_client.PROTOCOL_REV
        STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
        tmp = STATE_PATH.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(STATE_PATH)

    def _record_error(self, exc: CtbcError) -> None:
        state = self._load_state()
        state["lastError"] = exc.detail or exc.code
        state["lastErrorCode"] = exc.code
        state["lastErrorAt"] = time.time()
        if exc.is_protocol and exc.code in ("BAD_JSON", "BAD_SHAPE"):
            state["broken"] = True
        self._save_state(state)

    def status(self) -> dict[str, Any]:
        with self._lock:
            state = self._load_state()
            identity = secret_store.get(IDENTITY_KEY) or {}
            snap = self._fresh_snapshot()
            return {
                "configured": bool(identity.get("userId") and identity.get("account")),
                "secretStoreAvailable": secret_store.available(),
                "cryptoAvailable": ctbc_client.available(),
                "snapshotFresh": snap is not None,
                "snapshotAt": snap["fetchedAt"] if snap else None,
                "pendingConfirm": self._pending_confirm["kind"] if self._pending_confirm else None,
                "broken": bool(state.get("broken")),
                "lastSyncAt": state.get("lastSyncAt"),
                "lastError": state.get("lastError"),
                "lastErrorCode": state.get("lastErrorCode"),
            }

    # ---------- 身分 ----------

    def _identity(self, user_id: str | None, account: str | None) -> dict[str, Any]:
        identity = secret_store.get(IDENTITY_KEY) or {}
        user_id = (user_id or "").strip().upper() or str(identity.get("userId") or "")
        account = (account or "").strip() or str(identity.get("account") or "")
        if not user_id or not account:
            raise CtbcUserError("第一次使用請輸入身分證字號與網銀使用者代號", 400, "CTBC_NEEDS_IDENTITY")
        if identity.get("userId") != user_id or identity.get("account") != account or not identity.get("deviceCode"):
            identity = {"userId": user_id, "account": account, "deviceCode": str(uuid.uuid4())}
            secret_store.put(IDENTITY_KEY, identity)
        return identity

    def forget(self) -> dict[str, Any]:
        with self._lock:
            secret_store.delete(IDENTITY_KEY)
            self._snapshot = None
            self._pending_confirm = None
            return self.status()

    # ---------- 查詢 ----------

    def _fresh_snapshot(self) -> dict[str, Any] | None:
        snap = self._snapshot
        if snap and time.time() - snap["fetchedAt"] < SNAPSHOT_TTL:
            return snap
        return None

    def snapshot(self) -> dict[str, Any]:
        """給 apply 用：只接受還新鮮的快照，過期就請使用者重新查。"""
        with self._lock:
            snap = self._fresh_snapshot()
            if snap is None:
                raise CtbcUserError("中信的查詢結果已過期，請重新輸入密碼查詢", 428, "CTBC_NEEDS_QUERY")
            return snap

    def fetch(
        self,
        password: str,
        *,
        user_id: str | None = None,
        account: str | None = None,
        confirm: bool = False,
        salt: str,
    ) -> dict[str, Any]:
        """登入一次，把活存與信用卡都抓回來。密碼只活在這個函式裡。"""
        if not password:
            raise CtbcUserError("請輸入網銀密碼")
        with self._lock:
            if not ctbc_client.available():
                raise CtbcUserError("需要安裝 cryptography 套件才能連線中信：python -m pip install cryptography", 503, "NO_CRYPTO")
            if not secret_store.available():
                raise CtbcUserError("這個平台沒有可用的機密存放，無法保存中信的裝置身分", 503, "NO_SECRET_STORE")
            state = self._load_state()
            if state.get("broken"):
                raise CtbcUserError("中信協定已變更，這個版本無法連線；請等待更新", 503, "BROKEN")
            identity = self._identity(user_id, account)
            confirm_payload = self._pending_confirm if confirm else None
            self._pending_confirm = None
            session = CtbcSession(identity["deviceCode"])
            try:
                session.bootstrap()
                try:
                    session.login(identity["userId"], identity["account"], password, confirm=confirm_payload)
                except CtbcConfirmRequired as exc:
                    self._pending_confirm = {"kind": exc.kind, "timestamp": exc.timestamp}
                    raise CtbcUserError(
                        "中信偵測到另一個登入中的裝置，繼續會把它登出（例如手機上的官方 App）。要繼續嗎？"
                        if exc.kind == "duplicate-login"
                        else "中信要求確認這台新裝置。要繼續嗎？",
                        409,
                        "CTBC_CONFIRM_REQUIRED",
                        {"confirmKind": exc.kind},
                    ) from exc
                finally:
                    password = ""  # noqa: F841
                now = datetime.now(timezone.utc).isoformat()
                deposits = ctbc_logic.deposit_accounts(session.deposit_overview(), salt, now)
                cards = ctbc_logic.credit_cards(session.credit_card_bills(), now)
            except CtbcVerificationRequired as exc:
                self._record_error(exc)
                raise CtbcUserError(str(exc.detail or "中信要求到官方 App 完成驗證"), 428, "CTBC_VERIFICATION") from exc
            except CtbcError as exc:
                self._record_error(exc)
                raise CtbcUserError(self._human(exc), 502, exc.code) from exc
            except ctbc_logic.CtbcProtocolError as exc:
                st = self._load_state()
                st["broken"] = True
                st["lastError"] = str(exc)
                st["lastErrorCode"] = "BROKEN"
                st["lastErrorAt"] = time.time()
                self._save_state(st)
                raise CtbcUserError(f"中信回應格式與預期不同（{exc}），已停用直到更新", 502, "BROKEN") from exc
            finally:
                try:
                    session.logout()
                except Exception:  # noqa: BLE001
                    pass
            self._snapshot = {"accounts": deposits, "cards": cards, "fetchedAt": time.time()}
            st = self._load_state()
            st["lastSyncAt"] = time.time()
            st["lastError"] = None
            st["lastErrorCode"] = None
            self._save_state(st)
            return self._snapshot

    @staticmethod
    def _human(exc: CtbcError) -> str:
        if exc.code == "LOGIN_ATTEMPTS":
            return "登入次數已達上限，未再送出"
        if exc.is_protocol:
            return f"中信連線失敗（{exc.code}），可能是網路問題或中信改版"
        return f"中信回報 {exc.code}" + (f"：{exc.detail}" if exc.detail else "")


CONNECTOR = CtbcConnector()


def _reset_for_tests(root: Path) -> CtbcConnector:
    global STATE_PATH, CONNECTOR
    STATE_PATH = root / "ctbc_state.json"
    CONNECTOR = CtbcConnector()
    return CONNECTOR


__all__ = ["CONNECTOR", "CtbcConnector", "CtbcUserError", "secrets"]
