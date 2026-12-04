"""使用者個人資料路由：顯示名稱＋頭像。

讀寫都接受 session（瀏覽器／iOS）或 agent Bearer（本機 App 轉送）。
不碰 portfolio，也不 bump version。
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

import profile_logic

from .. import agent_auth, db, profile_store
from ..models import User

router = APIRouter()


@router.get("/api/profile")
async def get_profile(
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await profile_store.load(session, user.id)


@router.put("/api/profile")
async def update_profile(
    # Any 而不是 dict：非物件的 body 要回 400（中文訊息），不是 FastAPI 的 422
    body: Any = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await profile_store.update(session, user.id, body)
    except profile_logic.ProfileError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
