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
from .models import CashAccount, Liability, Lot, Portfolio, Stock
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


async def split_stock(
    session: AsyncSession, user_id: int, stock_id: str, body: dict[str, Any]
) -> dict[str, Any]:
    """拆股／反向分割：這檔所有 lot 的股數 × to/from、每股成本 × from/to。"""
    try:
        ratio_from, ratio_to = portfolio.parse_split_ratio(body)
    except ValueError as exc:
        raise WriteError(str(exc)) from exc

    def apply(data: dict[str, Any]) -> None:
        for s in data["stocks"]:
            if s.get("id") == stock_id:
                portfolio.split_stock(s, ratio_from, ratio_to)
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


async def replace_holdings(
    session: AsyncSession, user_id: int, body: dict[str, Any]
) -> dict[str, Any]:
    """整包替換持股（券商 sync apply 結果）。

    body 形狀：
        { "version": N, "stocks": [...], "cash"?: [...] }

    - `stocks` 必填：完整陣列，出現的 upsert、沒出現的刪掉。
    - `cash` 可選：有送才整包替換；沒送則現金不動（本機 sync 通常只動股票）。
    - `targets` 一律不動。
    """
    if "stocks" not in body:
        raise WriteError("stocks 必填")
    raw_stocks = body.get("stocks")
    if not isinstance(raw_stocks, list):
        raise WriteError("stocks 必須是陣列")

    stocks: list[dict[str, Any]] = []
    for raw in raw_stocks:
        if not isinstance(raw, dict):
            continue
        item = portfolio.normalize_stock(raw)
        if not item["symbol"]:
            raise WriteError("股票代碼不可空白")
        stocks.append(item)

    cash: list[dict[str, Any]] | None = None
    if "cash" in body:
        raw_cash = body.get("cash")
        if not isinstance(raw_cash, list):
            raise WriteError("cash 必須是陣列")
        cash = []
        for raw in raw_cash:
            if not isinstance(raw, dict):
                continue
            item = portfolio.normalize_cash(raw)
            if not item["institution"]:
                raise WriteError("帳戶名稱不可空白")
            cash.append(item)

    def apply(data: dict[str, Any]) -> None:
        data["stocks"] = stocks
        if cash is not None:
            data["cash"] = cash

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
    """把完整 data dict 寫回 DB（stocks / lots / cash / liabilities / targets 全量對齊）。"""
    await sync_stocks(session, user_id, data.get("stocks") or [])
    await sync_cash(session, user_id, data.get("cash") or [])
    await sync_liabilities(session, user_id, data.get("liabilities") or [])
    portfolio_row.targets = portfolio.normalize_targets(data.get("targets") or {})
    await session.flush()


async def sync_stocks(
    session: AsyncSession, user_id: int, stocks: list[Any]
) -> None:
    """出現的 upsert，沒出現的刪掉。trade_store 與 replace_holdings 共用。

    先刪再寫：uq_stock_user_symbol 下，id 換掉但 symbol 相同時若先 INSERT
    會撞 unique（sync apply 整包替換常見）。
    """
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

    # 先掃一輪，算出要留下的 id
    desired: list[tuple[int, dict[str, Any]]] = []
    seen_stocks: set[str] = set()
    seen_lots: set[str] = set()
    for order, raw in enumerate(stocks):
        if not isinstance(raw, dict):
            continue
        sid = str(raw.get("id") or "").strip()
        symbol = str(raw.get("symbol") or "").strip()
        if not sid or not symbol:
            continue
        seen_stocks.add(sid)
        for raw_lot in raw.get("lots") or []:
            if not isinstance(raw_lot, dict):
                continue
            lid = str(raw_lot.get("id") or "").strip()
            if lid:
                seen_lots.add(lid)
        desired.append((order, raw))

    for lid, lot in list(existing_lots.items()):
        if lid not in seen_lots:
            await session.delete(lot)
            existing_lots.pop(lid, None)
    for sid, stock in list(existing.items()):
        if sid not in seen_stocks:
            await session.delete(stock)
            existing.pop(sid, None)
    # 釋放 (user_id, symbol) unique，才好 INSERT 新 id
    await session.flush()

    for order, raw in desired:
        sid = str(raw.get("id") or "").strip()
        symbol = str(raw.get("symbol") or "").strip()

        stock = existing.get(sid)
        if stock is None:
            stock = Stock(id=sid, user_id=user_id, symbol=symbol)
            session.add(stock)
            existing[sid] = stock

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

            lot.stock_id = sid
            lot.shares = float(raw_lot.get("shares") or 0)
            lot.cost = float(raw_lot.get("cost") or 0)
            lot.broker = str(raw_lot.get("broker") or "")
            lot.note = str(raw_lot.get("note") or "")
            lot.dca = bool(raw_lot.get("dca"))


async def sync_cash(
    session: AsyncSession, user_id: int, cash: list[Any]
) -> None:
    """出現的 upsert，沒出現的刪掉。trade_store 記帳連動現金時也會呼叫。"""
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


async def sync_liabilities(
    session: AsyncSession, user_id: int, liabilities: list[Any]
) -> None:
    """出現的 upsert，沒出現的刪掉。還款連動負債餘額時也會呼叫。"""
    existing_rows = (
        (await session.execute(select(Liability).where(Liability.user_id == user_id)))
        .scalars()
        .all()
    )
    existing = {l.id: l for l in existing_rows}
    seen: set[str] = set()

    for raw in liabilities:
        if not isinstance(raw, dict):
            continue
        lid = str(raw.get("id") or "").strip()
        if not lid:
            continue

        row = existing.get(lid)
        if row is None:
            row = Liability(id=lid, user_id=user_id)
            session.add(row)
            existing[lid] = row
        seen.add(lid)

        kind = str(raw.get("kind") or "loan").strip().lower()
        row.kind = kind if kind in ("card", "loan") else "loan"
        row.institution = str(raw.get("institution") or "")
        row.currency = str(raw.get("currency") or "TWD").upper()
        row.balance = float(raw.get("balance") or 0)
        row.rate = float(raw.get("rate") or 0)
        row.monthly_payment = float(raw.get("monthlyPayment") or 0)
        row.term_months = max(0, min(600, int(float(raw.get("termMonths") or 0))))
        row.due_day = max(0, min(31, int(float(raw.get("dueDay") or 0))))
        row.cash_id = str(raw.get("cashId") or "")
        row.due_ack_date = str(raw.get("dueAckDate") or "")
        row.note = str(raw.get("note") or "")

    for lid, row in list(existing.items()):
        if lid not in seen:
            await session.delete(row)
            existing.pop(lid, None)
