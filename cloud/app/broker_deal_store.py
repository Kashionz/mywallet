"""永豐成交紀錄的唯讀匯入；不改 portfolio.version、持股或現金。"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import math
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import BrokerDeal


class BrokerDealError(ValueError):
    pass


_TAIPEI = timezone(timedelta(hours=8))


def _validate(row: Any) -> dict[str, Any]:
    if not isinstance(row, dict):
        raise BrokerDealError("成交紀錄格式不正確")
    try:
        deal_id = str(row["id"])
        stamp = int(row["ts"])
        day = date.fromisoformat(str(row["date"]))
        side = str(row["side"])
        symbol = str(row["symbol"])
        shares = int(row["shares"])
        price = float(row["price"])
        lot = str(row["orderLot"])
        instant = datetime.fromtimestamp(stamp, tz=_TAIPEI)
    except (KeyError, TypeError, ValueError, OverflowError, OSError) as exc:
        raise BrokerDealError("成交紀錄缺少必要欄位") from exc
    if (
        not deal_id.startswith("sinopac-")
        or row.get("broker") != "sinopac"
        or side not in ("buy", "sell")
        or not symbol
        or shares <= 0
        or float(row["shares"]) != shares
        or not math.isfinite(price)
        or price <= 0
        or lot not in ("Common", "Odd", "IntradayOdd", "Fixing")
        or instant.date() != day
    ):
        raise BrokerDealError("成交紀錄欄位不正確")
    return {
        "id": deal_id, "broker": "sinopac", "date": day.isoformat(), "ts": stamp,
        "side": side, "symbol": symbol, "shares": shares, "price": price,
        "orderLot": lot,
    }


async def load(session: AsyncSession, user_id: int) -> dict[str, Any]:
    rows = (
        await session.execute(
            select(BrokerDeal).where(BrokerDeal.user_id == user_id)
            .order_by(BrokerDeal.ts.desc(), BrokerDeal.id.desc())
        )
    ).scalars().all()
    return {"deals": [row.payload for row in rows]}


async def import_deals(session: AsyncSession, user_id: int, payload: Any) -> dict[str, Any]:
    if not isinstance(payload, list):
        raise BrokerDealError("deals 必須是陣列")
    rows = [_validate(row) for row in payload]
    added = 0
    seen: set[str] = set()
    for row in rows:
        if row["id"] in seen:
            continue
        seen.add(row["id"])
        existing = await session.get(BrokerDeal, row["id"])
        if existing is not None:
            if existing.user_id != user_id:
                raise BrokerDealError("成交紀錄識別碼已被其他使用者使用")
            continue
        session.add(BrokerDeal(
            id=row["id"], user_id=user_id,
            ts=datetime.fromtimestamp(row["ts"], tz=timezone.utc),
            date=date.fromisoformat(row["date"]), payload=row,
        ))
        added += 1
    await session.commit()
    result = await load(session, user_id)
    return {"added": added, **result}
