"""雲端持股／現金／目標配置寫入。

對齊本機 `backend/main.py` 的 stocks / cash / targets CRUD，但每筆 mutation
必帶 `version`（樂觀鎖）。流程：

    FOR UPDATE → version 比對 → 改 data dict → 寫回 ORM → bump → full snapshot

正規化走共用的 `portfolio.normalize_*`（容器 `/srv/shared/`）。
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Callable

import portfolio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from . import snapshot as snapshot_api
from .models import CashAccount, Lot, Portfolio, Stock
from .version_lock import MissingVersion, VersionConflict, lock_portfolio, parse_version


class NotFound(LookupError):
    """找不到持股或現金帳戶。端點轉 404。"""


class WriteError(ValueError):
    """輸入不合法（空白代碼等）。端點轉 400。"""


# ── 對外 API ─────────────────────────────────────────────────────────────


async def create_stock(
    session: AsyncSession, user_id: int, body: dict[str, Any]
) -> dict[str, Any]:
    item = portfolio.normalize_stock(body)
    if not item["symbol"]:
        raise WriteError("股票代碼不可空白")

    def apply(data: dict[str, Any]) -> None:
        data["stocks"].append(item)

    return await _mutate(session, user_id, body, apply)


async def update_stock(
    session: AsyncSession, user_id: int, stock_id: str, body: dict[str, Any]
) -> dict[str, Any]:
    item = portfolio.normalize_stock(body, existing_id=stock_id)
    if not item["symbol"]:
        raise WriteError("股票代碼不可空白")

    def apply(data: dict[str, Any]) -> None:
        for i, s in enumerate(data["stocks"]):
            if s.get("id") == stock_id:
                data["stocks"][i] = item
                return
        raise NotFound("找不到該持股")

    return await _mutate(session, user_id, body, apply)


async def delete_stock(
    session: AsyncSession, user_id: int, stock_id: str, body: dict[str, Any]
) -> dict[str, Any]:
    def apply(data: dict[str, Any]) -> None:
        data["stocks"] = [s for s in data["stocks"] if s.get("id") != stock_id]

    return await _mutate(session, user_id, body, apply)


async def create_cash(
    session: AsyncSession, user_id: int, body: dict[str, Any]
) -> dict[str, Any]:
    item = portfolio.normalize_cash(body)
    if not item["institution"]:
        raise WriteError("帳戶名稱不可空白")

    def apply(data: dict[str, Any]) -> None:
        data["cash"].append(item)

    return await _mutate(session, user_id, body, apply)


async def update_cash(
    session: AsyncSession, user_id: int, cash_id: str, body: dict[str, Any]
) -> dict[str, Any]:
    item = portfolio.normalize_cash(body, existing_id=cash_id)

    def apply(data: dict[str, Any]) -> None:
        for i, c in enumerate(data["cash"]):
            if c.get("id") == cash_id:
                data["cash"][i] = item
                return
        raise NotFound("找不到該帳戶")

    return await _mutate(session, user_id, body, apply)


async def delete_cash(
    session: AsyncSession, user_id: int, cash_id: str, body: dict[str, Any]
) -> dict[str, Any]:
    def apply(data: dict[str, Any]) -> None:
        data["cash"] = [c for c in data["cash"] if c.get("id") != cash_id]

    return await _mutate(session, user_id, body, apply)


async def set_targets(
    session: AsyncSession, user_id: int, body: dict[str, Any]
) -> dict[str, Any]:
    targets = portfolio.normalize_targets(body)

    def apply(data: dict[str, Any]) -> None:
        data["targets"] = targets

    return await _mutate(session, user_id, body, apply)


# ── 共用 mutation 管線 ───────────────────────────────────────────────────


async def _mutate(
    session: AsyncSession,
    user_id: int,
    body: dict[str, Any],
    apply: Callable[[dict[str, Any]], None],
) -> dict[str, Any]:
    """FOR UPDATE → version → load → apply → persist → bump → snapshot。"""
    client_version = parse_version(body)

    row = await lock_portfolio(session, user_id)
    current = int(row.version)
    if client_version != current:
        raise VersionConflict("資料已被另一台裝置更新，請重新整理")

    data = await snapshot_api.load_data(session, user_id)
    apply(data)
    await _persist_data(session, user_id, data, row)

    row.version = current + 1
    row.updated_at = datetime.now(timezone.utc)

    await session.commit()
    return await snapshot_api.build(session, user_id)


async def _persist_data(
    session: AsyncSession,
    user_id: int,
    data: dict[str, Any],
    portfolio_row: Portfolio,
) -> None:
    """把完整 data dict 寫回 DB（stocks / lots / cash / targets 全量對齊）。"""
    await _sync_stocks(session, user_id, data.get("stocks") or [])
    await _sync_cash(session, user_id, data.get("cash") or [])
    targets = data.get("targets") or {}
    portfolio_row.targets = {
        "stock": float(targets.get("stock") or 0),
        "cash": float(targets.get("cash") or 0),
    }
    await session.flush()


async def _sync_stocks(
    session: AsyncSession, user_id: int, stocks: list[Any]
) -> None:
    """出現的 upsert，沒出現的刪掉。模式對齊 trade_store / agent_store。"""
    existing_rows = (
        (
            await session.execute(
                select(Stock)
                .where(Stock.user_id == user_id)
                .options(selectinload(Stock.lots))
            )
        )
        .scalars()
        .all()
    )
    existing = {s.id: s for s in existing_rows}
    existing_lots = {lot.id: lot for s in existing.values() for lot in s.lots}

    seen_stocks: set[str] = set()
    seen_lots: set[str] = set()

    for order, raw in enumerate(stocks):
        if not isinstance(raw, dict):
            continue
        sid = str(raw.get("id") or "").strip()
        symbol = str(raw.get("symbol") or "").strip()
        if not sid or not symbol:
            continue

        stock = existing.get(sid)
        if stock is None:
            stock = Stock(id=sid, user_id=user_id, symbol=symbol)
            session.add(stock)
            existing[sid] = stock
        seen_stocks.add(sid)

        stock.symbol = symbol
        stock.name = str(raw.get("name") or "")
        stock.market = str(raw.get("market") or "TSE")
        stock.dividends = float(raw.get("dividends") or 0)
        stock.sort_order = order

        for raw_lot in raw.get("lots") or []:
            if not isinstance(raw_lot, dict):
                continue
            lid = str(raw_lot.get("id") or "").strip()
            if not lid:
                continue

            lot = existing_lots.get(lid)
            if lot is None:
                lot = Lot(id=lid, stock_id=sid)
                session.add(lot)
                existing_lots[lid] = lot
            seen_lots.add(lid)

            lot.stock_id = sid
            lot.shares = float(raw_lot.get("shares") or 0)
            lot.cost = float(raw_lot.get("cost") or 0)
            lot.broker = str(raw_lot.get("broker") or "")
            lot.note = str(raw_lot.get("note") or "")

    for lid, lot in list(existing_lots.items()):
        if lid not in seen_lots:
            await session.delete(lot)
            existing_lots.pop(lid, None)
    for sid, stock in list(existing.items()):
        if sid not in seen_stocks:
            await session.delete(stock)
            existing.pop(sid, None)


async def _sync_cash(
    session: AsyncSession, user_id: int, cash: list[Any]
) -> None:
    existing_rows = (
        (await session.execute(select(CashAccount).where(CashAccount.user_id == user_id)))
        .scalars()
        .all()
    )
    existing = {c.id: c for c in existing_rows}
    seen: set[str] = set()

    for raw in cash:
        if not isinstance(raw, dict):
            continue
        cid = str(raw.get("id") or "").strip()
        if not cid:
            continue

        acct = existing.get(cid)
        if acct is None:
            acct = CashAccount(id=cid, user_id=user_id)
            session.add(acct)
            existing[cid] = acct
        seen.add(cid)

        acct.institution = str(raw.get("institution") or "")
        acct.currency = str(raw.get("currency") or "TWD").upper()
        acct.amount = float(raw.get("amount") or 0)
        acct.note = str(raw.get("note") or "")

    for cid, acct in list(existing.items()):
        if cid not in seen:
            await session.delete(acct)
            existing.pop(cid, None)
