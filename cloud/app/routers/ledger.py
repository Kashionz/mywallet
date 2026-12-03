"""流水帳路由：消費紀錄、券商成交、交易、已領股息、股息待領、換匯／轉帳。"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

import dividend_logic
import expense_logic
import trade_logic

from .. import (
    agent_auth,
    auth,
    broker_deal_store,
    db,
    dividend_store,
    expense_store,
    fx_store,
    reward_store,
    trade_store,
)
from ..models import User
from ..schema import SCHEMA_VERSION

router = APIRouter()


# ── 消費紀錄（純流水，不改 portfolio）──────────────────────────────────


@router.post("/api/expense-categories")
async def create_expense_category(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await expense_store.add_category(session, user.id, body.get("name"))
    except expense_logic.ExpenseError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.delete("/api/expense-categories")
async def remove_expense_category(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await expense_store.delete_category(session, user.id, body.get("name"))
    except expense_store.ExpenseNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except expense_logic.ExpenseError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.get("/api/expenses")
async def list_expenses(
    limit: int = 0,
    year: int = 0,
    category: str = "",
    q: str = "",
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await expense_store.load(
        session, user.id, limit=limit, year=year, category=category, query=q
    )


@router.post("/api/expenses")
async def create_expense(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await expense_store.record(session, user.id, body)
    except expense_logic.ExpenseError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.put("/api/expenses/{expense_id}")
async def update_expense(
    expense_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await expense_store.update(session, user.id, expense_id, body)
    except expense_store.ExpenseNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except expense_logic.ExpenseError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.delete("/api/expenses/{expense_id}")
async def remove_expense(
    expense_id: str,
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await expense_store.delete(session, user.id, expense_id)
    except expense_store.ExpenseNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


# ── 券商成交與交易紀錄 ──────────────────────────────────────────────────


@router.get("/api/broker-deals")
async def list_broker_deals(
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await broker_deal_store.load(session, user.id)


@router.post("/api/broker-deals/import")
async def import_broker_deals(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        result = await broker_deal_store.import_deals(session, user.id, body.get("deals"))
        return {"schemaVersion": SCHEMA_VERSION, **result}
    except broker_deal_store.BrokerDealError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.get("/api/trades")
async def list_trades(
    limit: int = 0,
    symbol: str = "",
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await trade_store.load(session, user.id, limit=limit, symbol=symbol)


@router.post("/api/trades/preview")
async def preview_trade(
    body: dict[str, Any] = Body(...),
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """表單即時試算。費率取自 agent 推上的 envelope，沒有就用預設。"""
    try:
        return await trade_store.preview(session, user.id, body)
    except trade_logic.TradeError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.post("/api/trades")
async def create_trade(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """記一筆買進或賣出，並同步扣加持倉。body 必須帶當前 portfolio.version。"""
    try:
        return await trade_store.record(session, user.id, body)
    except trade_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except trade_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except trade_logic.TradeError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.put("/api/trades/{trade_id}")
async def update_trade(
    trade_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """編輯一筆：反轉舊影響後套用新內容。body 必須帶 version。"""
    try:
        return await trade_store.update(session, user.id, trade_id, body)
    except trade_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except trade_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except trade_store.TradeNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except trade_logic.TradeError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.delete("/api/trades/{trade_id}")
async def remove_trade(
    trade_id: str,
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """只刪紀錄，持倉不動 —— 理由見本機 trades.delete()。"""
    try:
        return await trade_store.delete(session, user.id, trade_id)
    except trade_store.TradeNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


# ── 已領股息 ────────────────────────────────────────────────────────────


@router.get("/api/dividends")
async def list_dividends(
    limit: int = 0,
    symbol: str = "",
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await dividend_store.load(session, user.id, limit=limit, symbol=symbol)


@router.delete("/api/dividends/{dividend_id}")
async def remove_dividend(
    dividend_id: str,
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await dividend_store.delete(session, user.id, dividend_id)
    except dividend_store.DividendNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


# ── 股息待領 ────────────────────────────────────────────────────────────


@router.get("/api/dividend-rewards")
async def list_dividend_rewards(
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await reward_store.load(session, user.id)


@router.post("/api/dividend-rewards")
async def create_dividend_reward(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await reward_store.create(session, user.id, body)
    except dividend_logic.DividendError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.delete("/api/dividend-rewards/{reward_id}")
async def discard_dividend_reward(
    reward_id: str,
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await reward_store.discard(session, user.id, reward_id)
    except reward_store.RewardNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


@router.post("/api/dividend-rewards/{reward_id}/claim")
async def claim_dividend_reward(
    reward_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await reward_store.claim(session, user.id, reward_id, body)
    except reward_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except reward_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except reward_store.RewardNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except dividend_logic.DividendError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


# ── 換匯／轉帳 ──────────────────────────────────────────────────────────


@router.get("/api/fx-transfers")
async def list_fx_transfers(
    limit: int = 0,
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await fx_store.load(session, user.id, limit=limit)


@router.post("/api/fx-transfers/preview")
async def preview_fx(
    body: dict[str, Any] = Body(...),
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await fx_store.preview(session, user.id, body)
    except fx_store.FxError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.post("/api/fx-transfers")
async def create_fx(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await fx_store.record(session, user.id, body)
    except fx_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except fx_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except fx_store.FxError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.put("/api/fx-transfers/{transfer_id}")
async def update_fx(
    transfer_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await fx_store.update(session, user.id, transfer_id, body)
    except fx_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except fx_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except fx_store.FxNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except fx_store.FxError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.delete("/api/fx-transfers/{transfer_id}")
async def remove_fx(
    transfer_id: str,
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await fx_store.delete(session, user.id, transfer_id)
    except fx_store.FxNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
