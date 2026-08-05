"""雲端已領股息：list / preview / record / delete。"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from typing import Any

import dividend_logic
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from . import snapshot as snapshot_api
from .models import Dividend
from .version_lock import MissingVersion, VersionConflict, lock_portfolio, parse_version
from .write_store import sync_cash, sync_stocks

# re-export for main.py
__all__ = ["VersionConflict", "MissingVersion", "DividendNotFound"]


class DividendNotFound(LookupError):
    pass


def _f(value: Any) -> float:
    return float(value or 0)


def _aware(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8]}"


def dividend_to_dict(row: Dividend) -> dict[str, Any]:
    ts = _aware(row.ts)
    return {
        "id": row.id,
        "ts": int(ts.timestamp()) if ts else 0,
        "date": row.date.isoformat() if isinstance(row.date, date) else str(row.date),
        "stockId": row.stock_id or "",
        "symbol": row.symbol or "",
        "name": row.name or "",
        "cashId": row.cash_id or "",
        "cashInstitution": row.cash_institution or "",
        "amount": _f(row.amount),
        "note": row.note or "",
    }


async def load(
    session: AsyncSession, user_id: int, *, limit: int = 0, symbol: str = ""
) -> dict[str, Any]:
    q = select(Dividend).where(Dividend.user_id == user_id)
    want = (symbol or "").strip()
    if want:
        q = q.where(Dividend.symbol == want)
    q = q.order_by(Dividend.date.desc(), Dividend.ts.desc())
    rows = (await session.execute(q)).scalars().all()
    items = [dividend_to_dict(r) for r in rows]
    summary = dividend_logic.summarize(items)
    if limit and limit > 0:
        items = items[:limit]
    return {"dividends": items, "summary": summary}


async def preview(session: AsyncSession, user_id: int, body: dict[str, Any]) -> dict[str, Any]:
    data = await snapshot_api.load_data(session, user_id)
    return dividend_logic.preview_from_data(data, body)


async def record(session: AsyncSession, user_id: int, body: dict[str, Any]) -> dict[str, Any]:
    client_version = parse_version(body)
    prow = await lock_portfolio(session, user_id)
    current = int(prow.version)
    if client_version != current:
        raise VersionConflict("資料已被另一台裝置更新，請重新整理")

    data = await snapshot_api.load_data(session, user_id)
    outcome = dividend_logic.apply_to_data(data, body, new_id=_new_id)
    row = outcome["dividend"]

    await sync_stocks(session, user_id, data.get("stocks") or [])
    await sync_cash(session, user_id, data.get("cash") or [])

    day = date.fromisoformat(str(row["date"]))
    ts = datetime.fromtimestamp(int(row.get("ts") or 0), tz=timezone.utc)
    session.add(
        Dividend(
            id=row["id"],
            user_id=user_id,
            ts=ts,
            date=day,
            stock_id=row.get("stockId") or "",
            symbol=row.get("symbol") or "",
            name=row.get("name") or "",
            cash_id=row.get("cashId") or "",
            cash_institution=row.get("cashInstitution") or "",
            amount=float(row.get("amount") or 0),
            note=row.get("note") or "",
        )
    )

    prow.version = current + 1
    prow.updated_at = datetime.now(timezone.utc)
    await session.commit()

    snap = await snapshot_api.build(session, user_id)
    snap["dividendResult"] = outcome
    return snap


async def delete(session: AsyncSession, user_id: int, dividend_id: str) -> dict[str, Any]:
    row = (
        await session.execute(
            select(Dividend).where(
                Dividend.user_id == user_id, Dividend.id == str(dividend_id)
            )
        )
    ).scalar_one_or_none()
    if row is None:
        raise DividendNotFound("找不到這筆股息紀錄")
    await session.delete(row)
    await session.commit()
    return {"ok": True, "removed": dividend_id}
