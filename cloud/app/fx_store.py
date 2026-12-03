"""雲端換匯／轉帳。"""

from __future__ import annotations

import copy
import uuid
from datetime import date, datetime, timezone
from typing import Any

import fx_logic
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from . import snapshot as snapshot_api
from .models import FxTransfer, Portfolio
from .version_lock import MissingVersion, VersionConflict, lock_portfolio, parse_version
from .write_store import sync_cash

# re-export for endpoints
FxError = fx_logic.FxError


class FxNotFound(LookupError):
    pass


def _new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8]}"


def _f(v: Any) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def _aware(ts: datetime | None) -> datetime | None:
    if ts is None:
        return None
    if ts.tzinfo is None:
        return ts.replace(tzinfo=timezone.utc)
    return ts


def transfer_to_dict(row: FxTransfer) -> dict[str, Any]:
    ts = _aware(row.ts)
    return {
        "id": row.id,
        "ts": int(ts.timestamp()) if ts else 0,
        "date": row.date.isoformat() if isinstance(row.date, date) else str(row.date),
        "fromCashId": row.from_cash_id or "",
        "toCashId": row.to_cash_id or "",
        "fromInstitution": row.from_institution or "",
        "toInstitution": row.to_institution or "",
        "fromCurrency": row.from_currency or "TWD",
        "toCurrency": row.to_currency or "TWD",
        "fromAmount": _f(row.from_amount),
        "toAmount": _f(row.to_amount),
        "rate": _f(row.rate),
        "isFx": bool(row.is_fx),
        "note": row.note or "",
    }


async def load(session: AsyncSession, user_id: int, *, limit: int = 0) -> dict[str, Any]:
    q = (
        select(FxTransfer)
        .where(FxTransfer.user_id == user_id)
        .order_by(FxTransfer.date.desc(), FxTransfer.ts.desc())
    )
    rows = (await session.execute(q)).scalars().all()
    transfers = [transfer_to_dict(r) for r in rows]
    summary = {
        "count": len(transfers),
        "fxCount": sum(1 for r in transfers if r.get("isFx")),
        "transferCount": sum(1 for r in transfers if not r.get("isFx")),
    }
    if limit and limit > 0:
        transfers = transfers[:limit]
    return {"transfers": transfers, "summary": summary}


async def preview(session: AsyncSession, user_id: int, body: dict[str, Any]) -> dict[str, Any]:
    data = await snapshot_api.load_data(session, user_id)
    existing: dict[str, Any] | None = None
    exclude_id = str((body or {}).get("excludeId") or "").strip()
    if exclude_id:
        row = await session.get(FxTransfer, exclude_id)
        if row is not None and row.user_id == user_id:
            existing = transfer_to_dict(row)
    return fx_logic.preview_from_data(data, body, existing=existing)


async def record(session: AsyncSession, user_id: int, body: dict[str, Any]) -> dict[str, Any]:
    client_version = parse_version(body)
    prow = await lock_portfolio(session, user_id)
    current = int(prow.version)
    if client_version != current:
        raise VersionConflict("資料已被另一台裝置更新，請重新整理")

    data = await snapshot_api.load_data(session, user_id)
    outcome = fx_logic.apply_to_data(data, body, new_id=_new_id)
    await sync_cash(session, user_id, data.get("cash") or [])
    await _insert(session, user_id, outcome["transfer"])
    prow.version = current + 1
    prow.updated_at = datetime.now(timezone.utc)
    await session.commit()
    result = await snapshot_api.build(session, user_id)
    result["fxResult"] = outcome
    return result


async def update(
    session: AsyncSession, user_id: int, transfer_id: str, body: dict[str, Any]
) -> dict[str, Any]:
    client_version = parse_version(body)
    prow = await lock_portfolio(session, user_id)
    current = int(prow.version)
    if client_version != current:
        raise VersionConflict("資料已被另一台裝置更新，請重新整理")

    existing_row = await session.get(FxTransfer, transfer_id)
    if existing_row is None or existing_row.user_id != user_id:
        raise FxNotFound("找不到這筆換匯紀錄")

    existing = transfer_to_dict(existing_row)
    data = await snapshot_api.load_data(session, user_id)
    draft = copy.deepcopy(data)
    outcome = fx_logic.replace_transfer(draft, existing, body, new_id=_new_id)
    data["cash"] = draft.get("cash") or []

    await sync_cash(session, user_id, data.get("cash") or [])
    t = outcome["transfer"]
    existing_row.ts = datetime.fromtimestamp(float(t.get("ts") or 0), tz=timezone.utc)
    existing_row.date = date.fromisoformat(str(t.get("date") or date.today().isoformat()))
    existing_row.from_cash_id = str(t.get("fromCashId") or "")
    existing_row.to_cash_id = str(t.get("toCashId") or "")
    existing_row.from_institution = str(t.get("fromInstitution") or "")
    existing_row.to_institution = str(t.get("toInstitution") or "")
    existing_row.from_currency = str(t.get("fromCurrency") or "TWD")
    existing_row.to_currency = str(t.get("toCurrency") or "TWD")
    existing_row.from_amount = float(t.get("fromAmount") or 0)
    existing_row.to_amount = float(t.get("toAmount") or 0)
    existing_row.rate = float(t.get("rate") or 0)
    existing_row.is_fx = bool(t.get("isFx"))
    existing_row.note = str(t.get("note") or "")

    prow.version = current + 1
    prow.updated_at = datetime.now(timezone.utc)
    await session.commit()
    result = await snapshot_api.build(session, user_id)
    result["fxResult"] = outcome
    return result


async def delete(session: AsyncSession, user_id: int, transfer_id: str) -> dict[str, Any]:
    row = await session.get(FxTransfer, transfer_id)
    if row is None or row.user_id != user_id:
        raise FxNotFound("找不到這筆換匯紀錄")
    await session.delete(row)
    await session.commit()
    return {"ok": True, "removed": transfer_id}


async def _insert(session: AsyncSession, user_id: int, t: dict[str, Any]) -> None:
    ts_raw = t.get("ts")
    if isinstance(ts_raw, (int, float)):
        ts = datetime.fromtimestamp(float(ts_raw), tz=timezone.utc)
    else:
        ts = datetime.now(timezone.utc)
    day = date.fromisoformat(str(t.get("date") or date.today().isoformat()))
    session.add(
        FxTransfer(
            id=str(t["id"]),
            user_id=user_id,
            ts=ts,
            date=day,
            from_cash_id=str(t.get("fromCashId") or ""),
            to_cash_id=str(t.get("toCashId") or ""),
            from_institution=str(t.get("fromInstitution") or ""),
            to_institution=str(t.get("toInstitution") or ""),
            from_currency=str(t.get("fromCurrency") or "TWD"),
            to_currency=str(t.get("toCurrency") or "TWD"),
            from_amount=float(t.get("fromAmount") or 0),
            to_amount=float(t.get("toAmount") or 0),
            rate=float(t.get("rate") or 0),
            is_fx=bool(t.get("isFx")),
            note=str(t.get("note") or ""),
        )
    )
