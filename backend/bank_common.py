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
        base: dict[str, Any] = {"lastSyncAt": None, "lastError": None, "lastErrorCode": None, "lastErrorAt": None, "broken": False, "protocolRev": self.protocol_rev, "diag": None, "diagAt": None}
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
        return base

    def save(self, state: dict[str, Any]) -> None:
        state["protocolRev"] = self.protocol_rev
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self.path)

    def record_error(self, code: str, detail: str, *, broken: bool = False) -> None:
        st = self.load()
        st["lastError"] = detail or code
        st["lastErrorCode"] = code
        st["lastErrorAt"] = time.time()
        if broken:
            st["broken"] = True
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
        self.save(st)


def fresh(snapshot: dict[str, Any] | None) -> dict[str, Any] | None:
    if snapshot and time.time() - float(snapshot.get("fetchedAt") or 0) < SNAPSHOT_TTL:
        return snapshot
    return None
