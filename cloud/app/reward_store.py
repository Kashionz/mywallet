"""雲端股息待領：list / create / discard / claim。"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

import dividend_logic
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from . import snapshot as snapshot_api
from .models import Dividend, DividendReward
from .version_lock import MissingVersion, VersionConflict, lock_portfolio, parse_version
from .write_store import sync_cash, sync_stocks

__all__ = [
    "VersionConflict",
    "MissingVersion",
    "RewardNotFound",
    "load",
    "create",
    "discard",
    "claim",
    "reward_to_dict",
    "replace_all",
]


class RewardNotFound(LookupError):
    pass


def _f(value: Any) -> float:
    return float(value or 0)


def _aware(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8]}"


def reward_to_dict(row: DividendReward) -> dict[str, Any]:
    ts = _aware(row.ts)
    return {
        "id": row.id,
        "ts": int(ts.timestamp()) if ts else 0,
        "stockId": row.stock_id or "",
        "symbol": row.symbol or "",
        "name": row.name or "",
        "amount": _f(row.amount),
        "note": row.note or "",
    }


async def load(session: AsyncSession, user_id: int) -> dict[str, Any]:
    rows = (
        (
            await session.execute(
                select(DividendReward)
                .where(DividendReward.user_id == user_id)
                .order_by(DividendReward.ts.desc())
            )
        )
        .scalars()
        .all()
    )
    items = [reward_to_dict(r) for r in rows]
    return {"rewards": items, "summary": dividend_logic.summarize(items)}


async def create(session: AsyncSession, user_id: int, body: dict[str, Any]) -> dict[str, Any]:
    data = await snapshot_api.load_data(session, user_id)
    reward = dividend_logic.build_reward_from_data(data, body, new_id=_new_id)
    ts = datetime.fromtimestamp(int(reward.get("ts") or 0), tz=timezone.utc)
    session.add(
        DividendReward(
            id=reward["id"],
            user_id=user_id,
            ts=ts,
            stock_id=reward.get("stockId") or "",
            symbol=reward.get("symbol") or "",
            name=reward.get("name") or "",
            amount=float(reward.get("amount") or 0),
            note=reward.get("note") or "",
        )
    )
    await session.commit()
    return {"reward": reward}


async def discard(session: AsyncSession, user_id: int, reward_id: str) -> dict[str, Any]:
    row = (
        await session.execute(
            select(DividendReward).where(
                DividendReward.user_id == user_id,
                DividendReward.id == str(reward_id),
            )
        )
    ).scalar_one_or_none()
    if row is None:
        raise RewardNotFound("找不到這筆待領")
    await session.delete(row)
    await session.commit()
    return {"ok": True, "removed": reward_id}


async def claim(
    session: AsyncSession, user_id: int, reward_id: str, body: dict[str, Any]
) -> dict[str, Any]:
    client_version = parse_version(body)
    prow = await lock_portfolio(session, user_id)
    current = int(prow.version)
    if client_version != current:
        raise VersionConflict("資料已被另一台裝置更新，請重新整理")

    reward_row = (
        await session.execute(
            select(DividendReward).where(
                DividendReward.user_id == user_id,
                DividendReward.id == str(reward_id),
            )
        )
    ).scalar_one_or_none()
    if reward_row is None:
        raise RewardNotFound("找不到這筆待領")

    reward = reward_to_dict(reward_row)
    cash_id = str((body or {}).get("cashId") or "").strip()
    apply_body = dividend_logic.claim_payload_from_reward(reward, cash_id)

    data = await snapshot_api.load_data(session, user_id)
    outcome = dividend_logic.apply_to_data(data, apply_body, new_id=_new_id)
    div = outcome["dividend"]

    await sync_stocks(session, user_id, data.get("stocks") or [])
    await sync_cash(session, user_id, data.get("cash") or [])

    from datetime import date

    day = date.fromisoformat(str(div["date"]))
    ts = datetime.fromtimestamp(int(div.get("ts") or 0), tz=timezone.utc)
    session.add(
        Dividend(
            id=div["id"],
            user_id=user_id,
            ts=ts,
            date=day,
            stock_id=div.get("stockId") or "",
            symbol=div.get("symbol") or "",
            name=div.get("name") or "",
            cash_id=div.get("cashId") or "",
            cash_institution=div.get("cashInstitution") or "",
            amount=float(div.get("amount") or 0),
            note=div.get("note") or "",
        )
    )
    await session.delete(reward_row)

    prow.version = current + 1
    prow.updated_at = datetime.now(timezone.utc)
    await session.commit()

    snap = await snapshot_api.build(session, user_id)
    snap["dividendResult"] = {"dividend": div, "rewardId": reward_id}
    return snap


async def replace_all(
    session: AsyncSession, user_id: int, rewards: list[dict[str, Any]]
) -> dict[str, int]:
    """遷移／import：依 id upsert 待領；不入帳。"""
    if not isinstance(rewards, list):
        raise ValueError("dividendRewards 必須是陣列")

    existing: dict[str, DividendReward] = {
        r.id: r
        for r in (
            await session.execute(
                select(DividendReward).where(DividendReward.user_id == user_id)
            )
        )
        .scalars()
        .all()
    }
    created = updated = 0
    for item in rewards:
        if not isinstance(item, dict) or not item.get("id"):
            continue
        rid = str(item["id"])
        ts_raw = item.get("ts") or 0
        try:
            ts = datetime.fromtimestamp(int(ts_raw), tz=timezone.utc)
        except (TypeError, ValueError, OSError):
            ts = datetime.now(timezone.utc)
        fields = dict(
            stock_id=str(item.get("stockId") or ""),
            symbol=str(item.get("symbol") or ""),
            name=str(item.get("name") or ""),
            amount=float(item.get("amount") or 0),
            note=str(item.get("note") or ""),
            ts=ts,
        )
        row = existing.get(rid)
        if row is None:
            session.add(DividendReward(id=rid, user_id=user_id, **fields))
            created += 1
        else:
            for k, v in fields.items():
                setattr(row, k, v)
            updated += 1
    return {"created": created, "updated": updated}
