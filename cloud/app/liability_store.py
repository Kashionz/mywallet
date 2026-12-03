"""雲端負債與還款。"""

from __future__ import annotations

import copy
import uuid
from datetime import date, datetime, timezone
from typing import Any

import liability_logic
import portfolio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from . import snapshot as snapshot_api
from .models import Liability, Repayment
from .version_lock import MissingVersion, VersionConflict, lock_portfolio, parse_version
from .write_store import sync_cash, sync_liabilities

# re-export for endpoints
LiabilityError = liability_logic.LiabilityError
VersionConflict = VersionConflict
MissingVersion = MissingVersion


class LiabilityNotFound(LookupError):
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


def repayment_to_dict(row: Repayment) -> dict[str, Any]:
    ts = _aware(row.ts)
    return {
        "id": row.id,
        "ts": int(ts.timestamp()) if ts else 0,
        "date": row.date.isoformat() if isinstance(row.date, date) else str(row.date),
        "liabilityId": row.liability_id or "",
        "liabilityName": row.liability_name or "",
        "cashId": row.cash_id or "",
        "cashInstitution": row.cash_institution or "",
        "currency": row.currency or "TWD",
        "amount": _f(row.amount),
        "interest": _f(row.interest),
        "principal": _f(row.principal),
        "note": row.note or "",
    }


async def load(session: AsyncSession, user_id: int, *, limit: int = 0) -> dict[str, Any]:
    q = (
        select(Repayment)
        .where(Repayment.user_id == user_id)
        .order_by(Repayment.date.desc(), Repayment.ts.desc())
    )
    rows = (await session.execute(q)).scalars().all()
    repayments = [repayment_to_dict(r) for r in rows]
    summary = {"count": len(repayments)}
    if limit and limit > 0:
        repayments = repayments[:limit]
    return {"repayments": repayments, "summary": summary}


async def list_all_rows(session: AsyncSession, user_id: int) -> list[dict[str, Any]]:
    body = await load(session, user_id)
    return body["repayments"]


async def preview(session: AsyncSession, user_id: int, body: dict[str, Any]) -> dict[str, Any]:
    data = await snapshot_api.load_data(session, user_id)
    existing: dict[str, Any] | None = None
    exclude_id = str((body or {}).get("excludeId") or "").strip()
    if exclude_id:
        row = await session.get(Repayment, exclude_id)
        if row is not None and row.user_id == user_id:
            existing = repayment_to_dict(row)
    return liability_logic.preview_from_data(data, body, existing=existing)


async def create_liability(
    session: AsyncSession, user_id: int, body: dict[str, Any]
) -> dict[str, Any]:
    client_version = parse_version(body)
    prow = await lock_portfolio(session, user_id)
    current = int(prow.version)
    if client_version != current:
        raise VersionConflict("資料已被另一台裝置更新，請重新整理")

    item = portfolio.normalize_liability(body)
    if not item["institution"]:
        raise LiabilityError("負債名稱不可空白")

    data = await snapshot_api.load_data(session, user_id)
    liability_logic.check_cash_link(data, item)
    data.setdefault("liabilities", []).append(item)
    await sync_liabilities(session, user_id, data.get("liabilities") or [])

    prow.version = current + 1
    prow.updated_at = datetime.now(timezone.utc)
    await session.commit()
    return await snapshot_api.build(session, user_id)


async def update_liability(
    session: AsyncSession, user_id: int, liability_id: str, body: dict[str, Any]
) -> dict[str, Any]:
    client_version = parse_version(body)
    prow = await lock_portfolio(session, user_id)
    current = int(prow.version)
    if client_version != current:
        raise VersionConflict("資料已被另一台裝置更新，請重新整理")

    item = portfolio.normalize_liability(body, existing_id=liability_id)
    if not item["institution"]:
        raise LiabilityError("負債名稱不可空白")

    data = await snapshot_api.load_data(session, user_id)
    liability_logic.check_cash_link(data, item)
    rows = data.setdefault("liabilities", [])
    found = False
    for i, l in enumerate(rows):
        if l.get("id") == liability_id:
            rows[i] = liability_logic.start_due_tracking(item, l, datetime.now(snapshot_api.TAIPEI).date())
            found = True
            break
    if not found:
        raise LiabilityNotFound("找不到該負債")

    await sync_liabilities(session, user_id, rows)
    prow.version = current + 1
    prow.updated_at = datetime.now(timezone.utc)
    await session.commit()
    return await snapshot_api.build(session, user_id)


async def delete_liability(
    session: AsyncSession, user_id: int, liability_id: str, body: dict[str, Any]
) -> dict[str, Any]:
    """刪負債**保留**既有還款紀錄。"""
    client_version = parse_version(body)
    prow = await lock_portfolio(session, user_id)
    current = int(prow.version)
    if client_version != current:
        raise VersionConflict("資料已被另一台裝置更新，請重新整理")

    data = await snapshot_api.load_data(session, user_id)
    before = len(data.get("liabilities") or [])
    data["liabilities"] = [
        l for l in (data.get("liabilities") or []) if l.get("id") != liability_id
    ]
    if len(data["liabilities"]) == before:
        raise LiabilityNotFound("找不到該負債")

    await sync_liabilities(session, user_id, data["liabilities"])
    prow.version = current + 1
    prow.updated_at = datetime.now(timezone.utc)
    await session.commit()
    return await snapshot_api.build(session, user_id)


async def record(session: AsyncSession, user_id: int, body: dict[str, Any]) -> dict[str, Any]:
    client_version = parse_version(body)
    prow = await lock_portfolio(session, user_id)
    current = int(prow.version)
    if client_version != current:
        raise VersionConflict("資料已被另一台裝置更新，請重新整理")

    data = await snapshot_api.load_data(session, user_id)
    outcome = liability_logic.apply_to_data(data, body, new_id=_new_id)
    # 現金與負債在同一個 transaction 內改完
    await sync_cash(session, user_id, data.get("cash") or [])
    await sync_liabilities(session, user_id, data.get("liabilities") or [])
    await _insert(session, user_id, outcome["repayment"])
    prow.version = current + 1
    prow.updated_at = datetime.now(timezone.utc)
    await session.commit()
    result = await snapshot_api.build(session, user_id)
    result["repaymentResult"] = outcome
    return result


async def update(
    session: AsyncSession, user_id: int, repayment_id: str, body: dict[str, Any]
) -> dict[str, Any]:
    client_version = parse_version(body)
    prow = await lock_portfolio(session, user_id)
    current = int(prow.version)
    if client_version != current:
        raise VersionConflict("資料已被另一台裝置更新，請重新整理")

    existing_row = await session.get(Repayment, repayment_id)
    if existing_row is None or existing_row.user_id != user_id:
        raise LiabilityNotFound("找不到這筆還款紀錄")

    existing = repayment_to_dict(existing_row)
    data = await snapshot_api.load_data(session, user_id)
    draft = copy.deepcopy(data)
    outcome = liability_logic.replace_repayment(draft, existing, body, new_id=_new_id)
    data["cash"] = draft.get("cash") or []
    data["liabilities"] = draft.get("liabilities") or []

    await sync_cash(session, user_id, data.get("cash") or [])
    await sync_liabilities(session, user_id, data.get("liabilities") or [])

    r = outcome["repayment"]
    existing_row.ts = datetime.fromtimestamp(float(r.get("ts") or 0), tz=timezone.utc)
    existing_row.date = date.fromisoformat(str(r.get("date") or date.today().isoformat()))
    existing_row.liability_id = str(r.get("liabilityId") or "")
    existing_row.liability_name = str(r.get("liabilityName") or "")
    existing_row.cash_id = str(r.get("cashId") or "")
    existing_row.cash_institution = str(r.get("cashInstitution") or "")
    existing_row.currency = str(r.get("currency") or "TWD")
    existing_row.amount = float(r.get("amount") or 0)
    existing_row.interest = float(r.get("interest") or 0)
    existing_row.principal = float(r.get("principal") or 0)
    existing_row.note = str(r.get("note") or "")
    # 編輯可能換 id（replace_repayment 給新 id）—— 保留原 id 讓前端 list 穩定
    if str(r.get("id") or "") and str(r.get("id")) != repayment_id:
        existing_row.id = repayment_id
        r["id"] = repayment_id

    prow.version = current + 1
    prow.updated_at = datetime.now(timezone.utc)
    await session.commit()
    result = await snapshot_api.build(session, user_id)
    result["repaymentResult"] = outcome
    return result


async def delete(session: AsyncSession, user_id: int, repayment_id: str) -> dict[str, Any]:
    """只刪紀錄，現金與負債餘額**不還原**。"""
    row = await session.get(Repayment, repayment_id)
    if row is None or row.user_id != user_id:
        raise LiabilityNotFound("找不到這筆還款紀錄")
    await session.delete(row)
    await session.commit()
    return {"ok": True, "removed": repayment_id}


async def _insert(session: AsyncSession, user_id: int, r: dict[str, Any]) -> None:
    ts_raw = r.get("ts")
    if isinstance(ts_raw, (int, float)):
        ts = datetime.fromtimestamp(float(ts_raw), tz=timezone.utc)
    else:
        ts = datetime.now(timezone.utc)
    day = date.fromisoformat(str(r.get("date") or date.today().isoformat()))
    session.add(
        Repayment(
            id=str(r["id"]),
            user_id=user_id,
            ts=ts,
            date=day,
            liability_id=str(r.get("liabilityId") or ""),
            liability_name=str(r.get("liabilityName") or ""),
            cash_id=str(r.get("cashId") or ""),
            cash_institution=str(r.get("cashInstitution") or ""),
            currency=str(r.get("currency") or "TWD"),
            amount=float(r.get("amount") or 0),
            interest=float(r.get("interest") or 0),
            principal=float(r.get("principal") or 0),
            note=str(r.get("note") or ""),
        )
    )
