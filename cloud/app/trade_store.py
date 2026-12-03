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

import fees
import trade_logic
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from . import snapshot as snapshot_api
from .models import MarketState, Trade
from .version_lock import MissingVersion, VersionConflict, lock_portfolio
from .write_store import sync_stocks


class TradeNotFound(LookupError):
    """找不到這筆交易紀錄。端點轉 404。"""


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
        "cashId": row.cash_id or "",
        "dca": bool(row.dca),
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


async def fee_table(session: AsyncSession, user_id: int) -> dict[str, Any]:
    """各券商費率表，從 market_state.envelope['fees'] 取（本機 agent 推的）。

    舊 agent 只推 `discount` / `minFee`：那就全部券商都套它；什麼都沒推過就是
    `fees.DEFAULT_PROFILE`（無折扣、最低 20 元）。
    """
    state = await session.get(MarketState, user_id)
    env = (state.envelope if state else None) or {}
    return fees.from_json(env.get("fees"))


# ── 試算 ─────────────────────────────────────────────────────────────────


async def preview(
    session: AsyncSession,
    user_id: int,
    body: dict[str, Any],
) -> dict[str, Any]:
    """表單即時試算。**不寫入任何東西。**"""
    data = await snapshot_api.load_data(session, user_id)
    table = await fee_table(session, user_id)
    return trade_logic.preview_from_data(data, body, table)


# ── 記帳 ─────────────────────────────────────────────────────────────────


async def record(
    session: AsyncSession,
    user_id: int,
    body: dict[str, Any],
) -> dict[str, Any]:
    """記一筆交易：FOR UPDATE + version → 改持倉 → 寫 trade → bump → snapshot。

    回傳形狀對齊本機 `POST /api/trades`：snapshot 上再疊 `tradeResult`。
    """
    from .version_lock import parse_version

    client_version = parse_version(body)

    # 先鎖再比 version，避免 check-then-act 競態
    row = await lock_portfolio(session, user_id)
    current = int(row.version)
    if client_version != current:
        raise VersionConflict("資料已被另一台裝置更新，請重新整理")

    data = await snapshot_api.load_data(session, user_id)
    table = await fee_table(session, user_id)

    outcome = trade_logic.apply_to_data(
        data,
        body,
        table,
        new_id=_new_id,
    )

    await sync_stocks(session, user_id, data.get("stocks") or [])
    # 有 cashId 時 apply_to_data 已改 data["cash"]；沒有也全量對齊較安全
    from .write_store import sync_cash

    await sync_cash(session, user_id, data.get("cash") or [])
    await session.flush()
    trade_rows = list(outcome.get("trades") or [outcome["trade"]])
    for trow in trade_rows:
        await _insert_trade(session, user_id, trow)

    row.version = current + 1
    row.updated_at = datetime.now(timezone.utc)

    await session.commit()

    result = await snapshot_api.build(session, user_id)
    result["tradeResult"] = {
        "trade": trade_rows[0],
        "trades": trade_rows,
        "lotClosed": outcome["lotClosed"],
        "stockRemoved": outcome["stockRemoved"],
        "lostDividends": outcome["lostDividends"],
        "cashDelta": outcome.get("cashDelta") or 0,
    }
    return result


async def update(
    session: AsyncSession,
    user_id: int,
    trade_id: str,
    body: dict[str, Any],
) -> dict[str, Any]:
    """編輯：反轉舊筆 → 套用新筆 → 覆寫同一 id 的 trade 列 → bump version。"""
    from .version_lock import parse_version
    from .write_store import sync_cash

    client_version = parse_version(body)

    row = await lock_portfolio(session, user_id)
    current = int(row.version)
    if client_version != current:
        raise VersionConflict("資料已被另一台裝置更新，請重新整理")

    existing_row = await session.get(Trade, trade_id)
    if existing_row is None or existing_row.user_id != user_id:
        raise TradeNotFound("找不到這筆交易紀錄")

    existing = trade_to_dict(existing_row)
    data = await snapshot_api.load_data(session, user_id)
    table = await fee_table(session, user_id)

    import copy

    draft = copy.deepcopy(data)
    outcome = trade_logic.replace_trade(
        draft,
        existing,
        body,
        table,
        new_id=_new_id,
    )
    data["stocks"] = draft.get("stocks") or []
    data["cash"] = draft.get("cash") or []

    await sync_stocks(session, user_id, data.get("stocks") or [])
    await sync_cash(session, user_id, data.get("cash") or [])
    await session.flush()

    # 覆寫同一列
    t = outcome["trade"]
    existing_row.ts = datetime.fromtimestamp(float(t.get("ts") or 0), tz=timezone.utc)
    existing_row.date = date.fromisoformat(str(t.get("date") or date.today().isoformat()))
    existing_row.side = str(t.get("side") or "")
    existing_row.symbol = str(t.get("symbol") or "")
    existing_row.name = str(t.get("name") or "")
    existing_row.shares = float(t.get("shares") or 0)
    existing_row.price = float(t.get("price") or 0)
    existing_row.amount = float(t.get("amount") or 0)
    existing_row.fee = float(t.get("fee") or 0)
    existing_row.tax = float(t.get("tax") or 0)
    existing_row.net = float(t.get("net") or 0)
    existing_row.broker = str(t.get("broker") or "")
    existing_row.note = str(t.get("note") or "")
    existing_row.stock_id = str(t.get("stockId") or "")
    existing_row.lot_id = str(t.get("lotId") or "")
    existing_row.cash_id = str(t.get("cashId") or "")
    existing_row.dca = bool(t.get("dca"))
    existing_row.cost_basis = (
        float(t["costBasis"]) if t.get("costBasis") is not None else None
    )
    existing_row.realized = (
        float(t["realized"]) if t.get("realized") is not None else None
    )
    # 跨批賣出的其餘批次（第一列已覆寫舊列）：追加成新流水，與 record() 同一個 transaction
    for extra in outcome.get("trades") or []:
        if extra is not t:
            await _insert_trade(session, user_id, extra)

    row.version = current + 1
    row.updated_at = datetime.now(timezone.utc)
    await session.commit()

    result = await snapshot_api.build(session, user_id)
    result["tradeResult"] = {
        "trade": outcome["trade"],
        "lotClosed": outcome["lotClosed"],
        "stockRemoved": outcome["stockRemoved"],
        "lostDividends": outcome["lostDividends"],
        "cashDelta": outcome.get("cashDelta") or 0,
    }
    return result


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
            cash_id=str(trade.get("cashId") or ""),
            dca=bool(trade.get("dca")),
            cost_basis=(
                float(trade["costBasis"]) if trade.get("costBasis") is not None else None
            ),
            realized=(
                float(trade["realized"]) if trade.get("realized") is not None else None
            ),
        )
    )
