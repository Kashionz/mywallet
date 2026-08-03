"""雲端交易紀錄的讀刪（Task 2）。

`POST` 寫入與持倉變動在 Task 3；這裡只負責：
- ORM ↔ API camelCase 映射（對齊 `src/types.ts` 的 `Trade`）
- `GET` 列表 + summary（新的在前；summary 在 limit 截斷前算）
- `DELETE` 只刪列，**不還原持倉、不 bump portfolio.version**

本階段**不** import `trade_logic`（容器還沒 COPY 它；Task 3 才接）。
summary 的規則與本機 `trade_logic.summarize` 對齊，避免兩邊數字分岔。
"""

from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import Trade


class TradeNotFound(LookupError):
    """找不到這筆交易紀錄。端點轉 404。"""


def _f(value: Any) -> float:
    """Numeric → float。Postgres 回 Decimal，SQLite 回 float。"""
    return float(value or 0)


def _aware(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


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


def _summarize(rows: list[dict[str, Any]], *, year: str | None = None) -> dict[str, Any]:
    """與 `trade_logic.summarize` 同形狀；Task 3 可改呼叫共用模組。"""
    this_year = year if year is not None else str(date.today().year)
    realized = 0.0
    realized_ytd = 0.0
    buy_amount = 0.0
    sell_amount = 0.0
    fee_total = 0.0
    tax_total = 0.0
    buys = 0
    sells = 0

    for r in rows:
        fee_total += _f(r.get("fee"))
        tax_total += _f(r.get("tax"))
        if r.get("side") == "buy":
            buys += 1
            buy_amount += _f(r.get("amount"))
            continue
        sells += 1
        sell_amount += _f(r.get("amount"))
        if isinstance(r.get("realized"), (int, float)):
            realized += float(r["realized"])
            if str(r.get("date", "")).startswith(this_year):
                realized_ytd += float(r["realized"])

    return {
        "count": len(rows),
        "buys": buys,
        "sells": sells,
        "buyAmount": round(buy_amount, 2),
        "sellAmount": round(sell_amount, 2),
        "feeTotal": round(fee_total, 2),
        "taxTotal": round(tax_total, 2),
        "realized": round(realized, 2),
        "realizedYtd": round(realized_ytd, 2),
        "year": this_year,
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
    summary = _summarize(trades)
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
