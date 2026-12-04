"""雲端使用者個人資料（顯示名稱＋頭像）；不修改 portfolio.version。

驗證規則在共用的 `profile_logic.py`（/srv/shared），與本機同一份。
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

import profile_logic
from sqlalchemy.ext.asyncio import AsyncSession

from .models import UserProfile


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    aware = value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)
    return (
        aware.astimezone(timezone.utc)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


def to_dict(row: UserProfile | None) -> dict[str, Any]:
    if row is None:
        return profile_logic.default_profile()
    return {
        "displayName": row.display_name or "",
        "avatar": row.avatar or "",
        "updatedAt": _iso(row.updated_at),
    }


async def load(session: AsyncSession, user_id: int) -> dict[str, Any]:
    return to_dict(await session.get(UserProfile, user_id))


async def update(
    session: AsyncSession, user_id: int, body: Any, *, commit: bool = True
) -> dict[str, Any]:
    """部分更新：只改 body 裡有出現的欄位。驗證失敗丟 `profile_logic.ProfileError`。"""
    changes = profile_logic.parse_update(body)
    row = await session.get(UserProfile, user_id, with_for_update=True)
    if not changes:
        return to_dict(row)
    if row is None:
        row = UserProfile(user_id=user_id, display_name="", avatar="")
        session.add(row)
    if "displayName" in changes:
        row.display_name = changes["displayName"]
    if "avatar" in changes:
        row.avatar = changes["avatar"]
    row.updated_at = datetime.now(timezone.utc)
    if commit:
        await session.commit()
    else:
        await session.flush()
    return to_dict(row)
