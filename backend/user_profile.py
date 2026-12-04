"""使用者個人資料（顯示名稱＋頭像）的本機快取：`data/profile.json`。

雲端同步開啟時雲端是 SoT，這份檔案由 `cloud_agent` pull 覆寫；未開啟時它就是
唯一的資料來源。驗證規則在共用的 `profile_logic.py`，與雲端同一份。

檔名刻意不叫 `profile.py` —— 那會在 `backend/` 的 sys.path 上蓋掉標準函式庫的
`profile`（`cProfile` 會 import 它）。
"""

from __future__ import annotations

import json
import threading
from typing import Any

import portfolio
import profile_logic
from profile_logic import ProfileError  # re-export

PROFILE_PATH = portfolio.resolve_data_dir() / "profile.json"
_lock = threading.RLock()

__all__ = ["ProfileError", "PROFILE_PATH", "load", "update", "replace"]


def _read_locked() -> dict[str, Any]:
    if not PROFILE_PATH.exists():
        return profile_logic.default_profile()
    try:
        raw = json.loads(PROFILE_PATH.read_text("utf-8"))
    except (OSError, json.JSONDecodeError):
        return profile_logic.default_profile()
    return profile_logic.normalize(raw)


def _write_locked(value: dict[str, Any]) -> None:
    portfolio.private_write(
        PROFILE_PATH,
        json.dumps(value, ensure_ascii=False, indent=2) + "\n",
    )


def load() -> dict[str, Any]:
    with _lock:
        return _read_locked()


def update(body: Any) -> dict[str, Any]:
    """本機寫入（未啟用雲端，或雲端還沒有這個端點）：部分更新後回傳完整資料。"""
    changes = profile_logic.parse_update(body)
    with _lock:
        current = _read_locked()
        if not changes:
            return current
        result = profile_logic.apply_update(current, changes)
        _write_locked(result)
        return result


def replace(raw: Any) -> dict[str, Any]:
    """用雲端回傳的完整資料覆寫本機快取。"""
    value = profile_logic.normalize(raw)
    with _lock:
        _write_locked(value)
    return value
