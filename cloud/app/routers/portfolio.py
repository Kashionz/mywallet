"""持股、現金帳戶、目標配置與整包持倉套用路由。"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

import portfolio

from .. import agent_auth, auth, db, trade_store, write_store
from ..models import MarketState, User

router = APIRouter()


def _write_errors(exc: Exception) -> HTTPException:
    if isinstance(exc, write_store.VersionConflict):
        return HTTPException(status.HTTP_409_CONFLICT, str(exc))
    if isinstance(exc, write_store.MissingVersion):
        return HTTPException(status.HTTP_400_BAD_REQUEST, str(exc))
    if isinstance(exc, write_store.WriteError):
        return HTTPException(status.HTTP_400_BAD_REQUEST, str(exc))
    if isinstance(exc, write_store.NotFound):
        return HTTPException(status.HTTP_404_NOT_FOUND, str(exc))
    raise exc


@router.post("/api/targets")
async def set_targets(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await write_store.set_targets(session, user.id, body)
    except (write_store.VersionConflict, write_store.MissingVersion, write_store.WriteError) as exc:
        raise _write_errors(exc) from exc


@router.post("/api/holdings/preview")
async def preview_holding(
    body: dict[str, Any] = Body(...),
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """持股視窗的即時試算（美股、英股的買進手續費）。不寫入。"""
    state = await session.get(MarketState, user.id)
    quotes = (state.quotes if state else None) or {}
    q = quotes.get(portfolio.quote_key(body.get("symbol"), body.get("market")))
    kind = q.get("instrumentType") if isinstance(q, dict) else None
    table = await trade_store.fee_table(session, user.id)
    return portfolio.preview_holding(body, instrument_type=kind, fee_table=table)


@router.post("/api/stocks")
async def create_stock(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await write_store.create_stock(session, user.id, body)
    except (
        write_store.VersionConflict,
        write_store.MissingVersion,
        write_store.WriteError,
        write_store.NotFound,
    ) as exc:
        raise _write_errors(exc) from exc


@router.put("/api/stocks/{stock_id}")
async def update_stock(
    stock_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await write_store.update_stock(session, user.id, stock_id, body)
    except (
        write_store.VersionConflict,
        write_store.MissingVersion,
        write_store.WriteError,
        write_store.NotFound,
    ) as exc:
        raise _write_errors(exc) from exc


@router.post("/api/stocks/{stock_id}/split")
async def split_stock(
    stock_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await write_store.split_stock(session, user.id, stock_id, body)
    except (
        write_store.VersionConflict,
        write_store.MissingVersion,
        write_store.WriteError,
        write_store.NotFound,
    ) as exc:
        raise _write_errors(exc) from exc


@router.delete("/api/stocks/{stock_id}")
async def delete_stock(
    stock_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await write_store.delete_stock(session, user.id, stock_id, body)
    except (write_store.VersionConflict, write_store.MissingVersion) as exc:
        raise _write_errors(exc) from exc


@router.post("/api/cash")
async def create_cash(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await write_store.create_cash(session, user.id, body)
    except (
        write_store.VersionConflict,
        write_store.MissingVersion,
        write_store.WriteError,
        write_store.NotFound,
    ) as exc:
        raise _write_errors(exc) from exc


@router.put("/api/cash/{cash_id}")
async def update_cash(
    cash_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await write_store.update_cash(session, user.id, cash_id, body)
    except (
        write_store.VersionConflict,
        write_store.MissingVersion,
        write_store.WriteError,
        write_store.NotFound,
    ) as exc:
        raise _write_errors(exc) from exc


@router.delete("/api/cash/{cash_id}")
async def delete_cash(
    cash_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await write_store.delete_cash(session, user.id, cash_id, body)
    except (write_store.VersionConflict, write_store.MissingVersion) as exc:
        raise _write_errors(exc) from exc


@router.post("/api/portfolio/apply")
async def apply_portfolio(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """本機 sync apply 算完後的整包持倉寫入。cash 可選；沒送則現金不動。"""
    try:
        return await write_store.replace_holdings(session, user.id, body)
    except (
        write_store.VersionConflict,
        write_store.MissingVersion,
        write_store.WriteError,
    ) as exc:
        raise _write_errors(exc) from exc
