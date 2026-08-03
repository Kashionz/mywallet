"""雲端交易紀錄：list / preview / record / delete。

- ORM ↔ API camelCase 映射（對齊 `src/types.ts` 的 `Trade`）
- `GET` 列表 + summary（新的在前；summary 在 limit 截斷前算）
- `POST` preview：試算，**不寫庫**
- `POST` record：樂觀鎖 version → `trade_logic.apply_to_data` → 持久化持倉
  → 插入 trade → bump version → 回完整 snapshot + `tradeResult`
- `DELETE` 只刪列，**不還原持倉、不 bump portfolio.version**

規則在共用的 `trade_logic`（容器 `/srv/shared/`，本機測試走 `backend/`）。
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from typing import Any

import trade_logic
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from . import snapshot as snapshot_api
from .models import Lot, MarketState, Portfolio, Stock, Trade


class TradeNotFound(LookupError):
    """找不到這筆交易紀錄。端點轉 404。"""


class VersionConflict(Exception):
    """樂觀鎖失敗。端點轉 409。"""


class MissingVersion(ValueError):
    """POST record 沒帶 version。端點轉 400。"""


def _f(value: Any) -> float:
    """Numeric → float。Postgres 回 Decimal，SQLite 回 float。"""
    return float(value or 0)


def _aware(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _new_id(prefix: str) -> str:
    """與本機 `portfolio.new_id` 同風格：`{prefix}-{8 hex}`。"""
    return f"{prefix}-{uuid.uuid4().hex[:8]}"


def trade_to_dict(row: Trade) -> dict[str, Any]:
    """ORM 列 → 前端 `Trade` 形狀（camelCase、ts 是 epoch 秒）。"""
    ts = _aware(row.ts)
    return {
        "id": row.id,
        "ts": int(ts.timestamp()) if ts else 0,
        "date": row.date.isoformat() if isinstance(row.date, date) else str(row.date),
        "side": row.side,
        "symbol": row.symbol,
        "name": row.name or "",
        "shares": _f(row.shares),
        "price": _f(row.price),
        "amount": _f(row.amount),
        "fee": _f(row.fee),
        "tax": _f(row.tax),
        "net": _f(row.net),
        "broker": row.broker or "",
        "note": row.note or "",
        "stockId": row.stock_id or "",
        "lotId": row.lot_id or "",
        "costBasis": _f(row.cost_basis) if row.cost_basis is not None else None,
        "realized": _f(row.realized) if row.realized is not None else None,
    }


async def load(
    session: AsyncSession,
    user_id: int,
    *,
    limit: int = 0,
    symbol: str = "",
) -> dict[str, Any]:
    """交易紀錄，新的在前。`summary` 一律是篩選後、limit 截斷前的統計。"""
    q = select(Trade).where(Trade.user_id == user_id)
    want = (symbol or "").strip()
    if want:
        q = q.where(Trade.symbol == want)
    # 先 date 再 ts，與本機 filter_sort_trades 一致
    q = q.order_by(Trade.date.desc(), Trade.ts.desc())

    rows = (await session.execute(q)).scalars().all()
    trades = [trade_to_dict(r) for r in rows]
    summary = trade_logic.summarize(trades)
    if limit and limit > 0:
        trades = trades[:limit]
    return {"trades": trades, "summary": summary}


async def delete(
    session: AsyncSession,
    user_id: int,
    trade_id: str,
) -> dict[str, Any]:
    """刪掉一筆紀錄。**持倉不動、version 不動。**

    與本機 `trades.delete` 同一條不變條件：不反向套用持倉。
    """
    row = await session.get(Trade, trade_id)
    if row is None or row.user_id != user_id:
        raise TradeNotFound("找不到這筆交易紀錄")
    await session.delete(row)
    await session.commit()
    return {"ok": True, "removed": trade_id}


# ── 費率 ─────────────────────────────────────────────────────────────────


async def _fee_params(session: AsyncSession, user_id: int) -> tuple[float, float]:
    """從 market_state.envelope['fees'] 取；沒有就用本機預設 1.0 / 20。"""
    state = await session.get(MarketState, user_id)
    env = (state.envelope if state else None) or {}
    fees = env.get("fees") or {}
    discount = float(fees.get("discount") if fees.get("discount") is not None else 1.0)
    min_fee = float(fees.get("minFee") if fees.get("minFee") is not None else 20.0)
    return discount, min_fee


# ── 試算 ─────────────────────────────────────────────────────────────────


async def preview(
    session: AsyncSession,
    user_id: int,
    body: dict[str, Any],
) -> dict[str, Any]:
    """表單即時試算。**不寫入任何東西。**"""
    data = await snapshot_api.load_data(session, user_id)
    discount, min_fee = await _fee_params(session, user_id)
    return trade_logic.preview_from_data(data, body, discount, min_fee)


# ── 記帳 ─────────────────────────────────────────────────────────────────


async def _lock_portfolio(session: AsyncSession, user_id: int) -> Portfolio:
    """載入 portfolio 列並 `SELECT … FOR UPDATE`，串行化同使用者的寫入。

    樂觀鎖的 version 比對必須在**持鎖之後**做，否則兩個同 version 的請求會都
    通過檢查、各自改持倉，變成 last-write-wins。

    列不存在時先 insert（version=1），flush 用 savepoint 包住，撞到併發建立
    就改鎖既有列；鎖完後呼叫端再比 version，併發那一方會拿到 409。
    """
    row = await session.get(Portfolio, user_id, with_for_update=True)
    if row is not None:
        return row

    try:
        async with session.begin_nested():
            session.add(Portfolio(user_id=user_id, version=1))
            await session.flush()
    except IntegrityError:
        # 另一交易剛插入同一 PK；savepoint 已回滾，下面改鎖對方那列
        pass

    row = await session.get(Portfolio, user_id, with_for_update=True)
    if row is None:
        # 極端情況（對方建完又刪？）—— 寧可 409 讓客戶端重試
        raise VersionConflict("資料已被另一台裝置更新，請重新整理")
    return row


async def record(
    session: AsyncSession,
    user_id: int,
    body: dict[str, Any],
) -> dict[str, Any]:
    """記一筆交易：FOR UPDATE + version → 改持倉 → 寫 trade → bump → snapshot。

    回傳形狀對齊本機 `POST /api/trades`：snapshot 上再疊 `tradeResult`。
    """
    if "version" not in body or body.get("version") is None:
        raise MissingVersion("缺少 version，請重新整理後再送")

    try:
        client_version = int(body["version"])
    except (TypeError, ValueError) as exc:
        raise MissingVersion("version 必須是整數") from exc

    # 先鎖再比 version，避免 check-then-act 競態
    row = await _lock_portfolio(session, user_id)
    current = int(row.version)
    if client_version != current:
        raise VersionConflict("資料已被另一台裝置更新，請重新整理")

    data = await snapshot_api.load_data(session, user_id)
    discount, min_fee = await _fee_params(session, user_id)

    outcome = trade_logic.apply_to_data(
        data,
        body,
        discount,
        min_fee,
        new_id=_new_id,
    )

    await _sync_stocks_from_data(session, user_id, data)
    await _insert_trade(session, user_id, outcome["trade"])

    row.version = current + 1
    row.updated_at = datetime.now(timezone.utc)

    await session.commit()

    result = await snapshot_api.build(session, user_id)
    result["tradeResult"] = {
        "trade": outcome["trade"],
        "lotClosed": outcome["lotClosed"],
        "stockRemoved": outcome["stockRemoved"],
        "lostDividends": outcome["lostDividends"],
    }
    return result


async def _sync_stocks_from_data(
    session: AsyncSession,
    user_id: int,
    data: dict[str, Any],
) -> None:
    """把 `data["stocks"]` 寫回 DB（新增／更新／刪除）。現金與 targets 不動。

    apply_to_data 已經產出完整 stocks 陣列（含賣光後移除的檔），所以這裡用
    replace 策略：出現的 upsert，沒出現的刪掉。模式對齊 `agent_store.import_all`
    的「一次 SELECT → Python 分流」，不用方言相關的 ON CONFLICT。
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

    seen_stocks: set[str] = set()
    seen_lots: set[str] = set()

    for order, raw in enumerate(data.get("stocks") or []):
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

    # 賣光批次／整檔清空：從 DB 拿掉 apply 後已不在 data 裡的列
    for lid, lot in list(existing_lots.items()):
        if lid not in seen_lots:
            await session.delete(lot)
            existing_lots.pop(lid, None)
    for sid, stock in list(existing.items()):
        if sid not in seen_stocks:
            await session.delete(stock)
            existing.pop(sid, None)

    await session.flush()


async def _insert_trade(
    session: AsyncSession,
    user_id: int,
    trade: dict[str, Any],
) -> None:
    """把 apply_to_data 回傳的 trade dict 寫成 ORM 列。"""
    ts_raw = trade.get("ts")
    if isinstance(ts_raw, (int, float)):
        ts = datetime.fromtimestamp(float(ts_raw), tz=timezone.utc)
    else:
        ts = datetime.now(timezone.utc)

    day = date.fromisoformat(str(trade.get("date") or date.today().isoformat()))

    session.add(
        Trade(
            id=str(trade["id"]),
            user_id=user_id,
            ts=ts,
            date=day,
            side=str(trade.get("side") or ""),
            symbol=str(trade.get("symbol") or ""),
            name=str(trade.get("name") or ""),
            shares=float(trade.get("shares") or 0),
            price=float(trade.get("price") or 0),
            amount=float(trade.get("amount") or 0),
            fee=float(trade.get("fee") or 0),
            tax=float(trade.get("tax") or 0),
            net=float(trade.get("net") or 0),
            broker=str(trade.get("broker") or ""),
            note=str(trade.get("note") or ""),
            stock_id=str(trade.get("stockId") or ""),
            lot_id=str(trade.get("lotId") or ""),
            cost_basis=(
                float(trade["costBasis"]) if trade.get("costBasis") is not None else None
            ),
            realized=(
                float(trade["realized"]) if trade.get("realized") is not None else None
            ),
        )
    )
