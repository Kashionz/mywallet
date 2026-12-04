"""使用者個人資料（顯示名稱＋頭像）的純邏輯：驗證、預設值與合併。

不碰檔案、資料庫或 portfolio；本機與雲端共用同一套規則（`cloud/Dockerfile`
COPY 進 /srv/shared）。

**刻意不用雲端 `User.name` / `User.picture`** —— Google 登入每次都會把那兩欄
蓋回 Google 帳號的值，使用者自己改的名字會在下次登入時消失。
"""

from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any


class ProfileError(ValueError):
    """個人資料內容不合法。訊息直接給使用者看。"""


# 顯示名稱以 Unicode code point 計（Python 的 len() 就是 code point 數）
MAX_NAME_LENGTH = 24
# 頭像是前端裁切壓縮後的 data URL；64 KB 足夠一張 256px 的 JPEG／WebP
MAX_AVATAR_LENGTH = 65536
_AVATAR_RE = re.compile(r"data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+")

# 可更新的欄位；其他鍵一律忽略
FIELDS = ("displayName", "avatar")


def default_profile() -> dict[str, Any]:
    return {"displayName": "", "avatar": "", "updatedAt": None}


def now_iso() -> str:
    """ISO 8601 UTC，例如 `2026-12-04T03:15:00.123Z`。"""
    return (
        datetime.now(timezone.utc)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


def parse_display_name(value: Any) -> str:
    if not isinstance(value, str):
        raise ProfileError("顯示名稱必須是文字")
    name = value.strip()
    if len(name) > MAX_NAME_LENGTH:
        raise ProfileError(f"顯示名稱不可超過 {MAX_NAME_LENGTH} 個字")
    return name


def parse_avatar(value: Any) -> str:
    if not isinstance(value, str):
        raise ProfileError("頭像格式不正確")
    if value == "":
        return ""
    if len(value) > MAX_AVATAR_LENGTH:
        raise ProfileError("頭像檔案太大，請換一張較小的圖片")
    # fullmatch 而不是 `$`：`$` 會放過結尾的換行
    if not _AVATAR_RE.fullmatch(value):
        raise ProfileError("頭像只接受 JPEG、PNG 或 WebP 圖片")
    return value


def parse_update(body: Any) -> dict[str, str]:
    """PUT 的部分更新：只回傳 body 裡**有出現**的欄位。"""
    if not isinstance(body, dict):
        raise ProfileError("個人資料必須是物件")
    changes: dict[str, str] = {}
    if "displayName" in body:
        changes["displayName"] = parse_display_name(body["displayName"])
    if "avatar" in body:
        changes["avatar"] = parse_avatar(body["avatar"])
    return changes


def normalize(raw: Any) -> dict[str, Any]:
    """把儲存的資料（本機快取或雲端回應）整理成固定形狀。

    寬鬆讀取：壞掉的欄位退回預設值，而不是讓整個讀取失敗。
    """
    result = default_profile()
    if not isinstance(raw, dict):
        return result
    try:
        result["displayName"] = parse_display_name(raw.get("displayName", ""))
    except ProfileError:
        pass
    try:
        result["avatar"] = parse_avatar(raw.get("avatar", ""))
    except ProfileError:
        pass
    updated_at = raw.get("updatedAt")
    if isinstance(updated_at, str) and updated_at.strip():
        result["updatedAt"] = updated_at.strip()
    return result


def apply_update(
    current: Any, changes: dict[str, str], updated_at: str | None = None
) -> dict[str, Any]:
    """把已驗證的 changes 合併到目前的資料上。沒有任何欄位要改時原樣回傳。"""
    result = normalize(current)
    if not changes:
        return result
    for key in FIELDS:
        if key in changes:
            result[key] = changes[key]
    result["updatedAt"] = updated_at or now_iso()
    return result
