"""本機 agent 專用路由：心跳、報價狀態、歷史、遷移與定期拉取。"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from .. import agent_auth, agent_store, db, write_store
from ..models import User
from ..schema import SCHEMA_VERSION

router = APIRouter()


@router.post("/api/agent/heartbeat")
async def agent_heartbeat(
    user: User = Depends(agent_auth.require_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    seen = await agent_store.touch_heartbeat(session, user.id)
    return {
        "ok": True,
        "agentSeenAt": seen.isoformat(),
        "schemaVersion": SCHEMA_VERSION,
    }


@router.post("/api/agent/state")
async def agent_state(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        await agent_store.push_state(session, user.id, body)
    except agent_store.PayloadError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc))
    return {"ok": True, "schemaVersion": SCHEMA_VERSION}


@router.post("/api/agent/history")
async def agent_history(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        result = await agent_store.push_history(session, user.id, body.get("points") or [])
    except agent_store.PayloadError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc))
    return {"ok": True, "schemaVersion": SCHEMA_VERSION, **result}


@router.post("/api/agent/import")
async def agent_import(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """整份持倉的遷移入口，由本機的 cloud_migrate 呼叫。"""
    try:
        result = await agent_store.import_all(session, user.id, body)
    except write_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc))
    except write_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc))
    except agent_store.PayloadError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc))
    return {"ok": True, "schemaVersion": SCHEMA_VERSION, **result}


@router.get("/api/agent/export")
async def agent_export(
    user: User = Depends(agent_auth.require_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """原始持倉，給 `cloud_migrate --check` 逐筆比對。不含報價與市值。"""
    return await agent_store.export_all(session, user.id)


@router.get("/api/agent/portfolio")
async def agent_portfolio(
    user: User = Depends(agent_auth.require_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """本機 agent 定時拉的持倉快取：portfolio + version + trades。"""
    return await agent_store.export_portfolio_pull(session, user.id)
