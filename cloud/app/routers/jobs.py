"""券商／現金同步的遠端指令佇列路由。

雲端不碰券商：這裡只搬意圖（瀏覽器建立 job，本機 agent 領走並回報結果）。
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from .. import agent_auth, agent_store, auth, db, job_store
from ..models import User
from ..schema import SCHEMA_VERSION

router = APIRouter()


@router.post("/api/jobs")
async def create_job(
    body: dict[str, Any] = Body(...),
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """瀏覽器下指令。只認 session —— agent 不該給自己派工。"""
    try:
        return await job_store.create(session, user.id, body)
    except job_store.JobError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.get("/api/jobs")
async def list_jobs(
    limit: int = 20,
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await job_store.load(session, user.id, limit=limit)


@router.get("/api/jobs/{job_id}")
async def get_job(
    job_id: str,
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """前端輪詢這一支等結果。"""
    try:
        return await job_store.get_one(session, user.id, job_id)
    except job_store.JobNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


@router.post("/api/agent/jobs/claim")
async def claim_job(
    body: dict[str, Any] = Body(default={}),
    user: User = Depends(agent_auth.require_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """本機 agent 領一筆待處理的指令。沒有就回 `{"job": null}`。"""
    kinds = body.get("kinds")
    if kinds is not None and (not isinstance(kinds, list) or any(k not in job_store.JOB_KINDS for k in kinds)):
        raise HTTPException(400, "未知的同步能力")
    state = await agent_store._state_row(session, user.id)
    state.envelope = {**(state.envelope or {}), "remoteJobKinds": kinds or ["sync.plan", "sync.apply"]}
    return {"job": await job_store.claim(session, user.id, kinds), "schemaVersion": SCHEMA_VERSION}


@router.post("/api/agent/jobs/{job_id}/result")
async def report_job(
    job_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        res = await job_store.report(session, user.id, job_id, body)
        return {"schemaVersion": SCHEMA_VERSION, **res}
    except job_store.JobNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
