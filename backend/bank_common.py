"""直連銀行 connector 共用的一點點東西：使用者看得懂的錯誤、狀態檔、快照快取。

每家銀行的協定層（`*_client.py`）與解析層（`*_logic.py`）各自獨立；只有「怎麼把錯誤講給
使用者聽」「快照放多久」「狀態檔長什麼樣」是一樣的，所以抽在這裡，讓 `runtime` 與
`routers/cashsync.py` 用同一個介面對待玉山與之後的銀行。
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

SNAPSHOT_TTL = 10 * 60
# 「頁面跟預期不同」的暫停多久後自動解除、再試一次。只用在登入**之後**的步驟壞掉時；
# 登入頁本身壞掉不暫停（見 `StateFile.latched`）。
BROKEN_COOLDOWN = 6 * 60 * 60
# 登入頁的那一步：這時還沒輸入任何東西，壞掉也不必暫停 —— 下次開頁會再檢查一次欄位
STAGE_LOGIN_PAGE = "login-page"

# 這些錯誤碼代表「要使用者先去做一件事」，不是連線壞了：回 428／ok:false，不是 502
NEEDS_USER_SUFFIXES = (
    "NEEDS_QUERY",
    "NEEDS_IDENTITY",
    "NEEDS_VERIFICATION",
    "CONFIRM_REQUIRED",
    "VERIFICATION",
    # 國泰的 OTP：選寄送方式、輸入驗證碼、驗證碼錯了再輸入一次
    "OTP_CHANNEL",
    "OTP_REQUIRED",
    "OTP_INVALID",
)
NEEDS_USER_CODES = frozenset({"NO_CRYPTO", "NO_SECRET_STORE", "BROKEN"})


def needs_user(code: str | None) -> bool:
    c = code or ""
    return c in NEEDS_USER_CODES or c.endswith(NEEDS_USER_SUFFIXES)


class BankUserError(Exception):
    """要給使用者看的一行字。`status` 是建議的 HTTP 狀態碼，`code` 給前端分流。"""

    def __init__(self, message: str, status: int = 400, code: str = "", extra: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.extra = extra or {}


class StateFile:
    """`<data>/<bank>_state.json`：只放時間與錯誤碼，沒有任何個資。"""

    def __init__(self, path: Path, protocol_rev: int) -> None:
        self.path = path
        self.protocol_rev = protocol_rev

    def load(self) -> dict[str, Any]:
        base: dict[str, Any] = {
            "lastSyncAt": None,
            "lastError": None,
            "lastErrorCode": None,
            "lastErrorAt": None,
            "broken": False,
            "brokenAt": None,
            "brokenStage": None,
            "protocolRev": self.protocol_rev,
            "diag": None,
            "diagAt": None,
        }
        if not self.path.exists():
            return base
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return base
        base.update(otpFailures=0, otpBlockedUntil=0)
        if isinstance(data, dict):
            base.update({k: data.get(k, v) for k, v in base.items()})
        # 協定改版後解除 broken
        if base["broken"] and base.get("protocolRev") != self.protocol_rev:
            base["broken"] = False
        # 舊版狀態檔沒有 brokenAt：當成現在才壞，至少不會永遠卡住
        if base["broken"] and not base.get("brokenAt"):
            base["brokenAt"] = base.get("lastErrorAt") or time.time()
        if base["broken"] and time.time() - float(base["brokenAt"]) >= BROKEN_COOLDOWN:
            base["broken"] = False
        if not base["broken"]:
            base["brokenAt"] = None
            base["brokenStage"] = None
        return base

    def latched(self) -> dict[str, Any] | None:
        """要擋下新查詢的暫停：登入之後的步驟壞掉、還在冷卻期內才算。

        登入頁的欄位不對（`STAGE_LOGIN_PAGE`）不擋：開頁檢查本身不輸入任何東西，
        下次查詢再檢查一次就好；網銀只是暫時維護或慢，恢復後自動就能用。
        """
        st = self.load()
        if not st["broken"] or st.get("brokenStage") == STAGE_LOGIN_PAGE:
            return None
        return st

    def clear_broken(self) -> None:
        st = self.load()
        if st["broken"]:
            st.update(broken=False, brokenAt=None, brokenStage=None)
            self.save(st)

    def save(self, state: dict[str, Any]) -> None:
        state["protocolRev"] = self.protocol_rev
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self.path)

    def record_error(self, code: str, detail: str, *, broken: bool = False, stage: str | None = None) -> None:
        st = self.load()
        st["lastError"] = detail or code
        st["lastErrorCode"] = code
        st["lastErrorAt"] = time.time()
        if broken:
            st.update(broken=True, brokenAt=time.time(), brokenStage=stage)
        self.save(st)

    def record_diag(self, diag: dict[str, Any]) -> None:
        """除錯用的欄位形狀（呼叫端保證不含值）。只留最近一次。"""
        st = self.load()
        st["diag"] = diag
        st["diagAt"] = time.time()
        self.save(st)

    def record_success(self) -> None:
        st = self.load()
        st["lastSyncAt"] = time.time()
        st["lastError"] = None
        st["lastErrorCode"] = None
        st.update(broken=False, brokenAt=None, brokenStage=None)
        self.save(st)


def resume_hint(st: dict[str, Any]) -> str:
    """暫停什麼時候自動解除，一句話（「約 5 小時後」）。"""
    left = BROKEN_COOLDOWN - (time.time() - float(st.get("brokenAt") or time.time()))
    hours = max(1, round(left / 3600))
    return f"約 {hours} 小時後會自動再試" if left > 3600 else "1 小時內會自動再試"


def fresh(snapshot: dict[str, Any] | None) -> dict[str, Any] | None:
    if snapshot and time.time() - float(snapshot.get("fetchedAt") or 0) < SNAPSHOT_TTL:
        return snapshot
    return None
