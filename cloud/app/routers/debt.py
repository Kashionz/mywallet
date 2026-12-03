"""負債與還款路由。"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from .. import agent_auth, auth, db, liability_store
from ..models import User

router = APIRouter()


@router.get("/api/liabilities")
async def list_liabilities(
    limit: int = 0,
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """還款紀錄列表（路徑名對齊本機；負債本體在 snapshot.liabilities）。"""
    return await liability_store.load(session, user.id, limit=limit)


@router.post("/api/repayments/preview")
async def preview_repayment(
    body: dict[str, Any] = Body(...),
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await liability_store.preview(session, user.id, body)
    except liability_store.LiabilityError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.post("/api/liabilities")
async def create_liability(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await liability_store.create_liability(session, user.id, body)
    except liability_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except liability_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except liability_store.LiabilityError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.put("/api/liabilities/{liability_id}")
async def update_liability(
    liability_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await liability_store.update_liability(session, user.id, liability_id, body)
    except liability_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except liability_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except liability_store.LiabilityNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except liability_store.LiabilityError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.delete("/api/liabilities/{liability_id}")
async def remove_liability(
    liability_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await liability_store.delete_liability(session, user.id, liability_id, body)
    except liability_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except liability_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except liability_store.LiabilityNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


@router.post("/api/repayments")
async def create_repayment(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await liability_store.record(session, user.id, body)
    except liability_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except liability_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except liability_store.LiabilityError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.put("/api/repayments/{repayment_id}")
async def update_repayment(
    repayment_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await liability_store.update(session, user.id, repayment_id, body)
    except liability_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except liability_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except liability_store.LiabilityNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except liability_store.LiabilityError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.delete("/api/repayments/{repayment_id}")
async def remove_repayment(
    repayment_id: str,
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await liability_store.delete(session, user.id, repayment_id)
    except liability_store.LiabilityNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
