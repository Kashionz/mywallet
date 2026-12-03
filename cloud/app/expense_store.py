"""雲端消費流水帳；所有操作都不修改 portfolio.version。"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from typing import Any

import expense_logic
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import Expense, ExpenseCategoryConfig


class ExpenseNotFound(LookupError):
    pass


async def categories(
    session: AsyncSession, user_id: int, *, for_update: bool = False
) -> list[str]:
    row = await session.get(ExpenseCategoryConfig, user_id, with_for_update=for_update)
    if row is None:
        return list(expense_logic.DEFAULT_CATEGORIES)
    return [str(value) for value in (row.categories or [])]


async def replace_categories(
    session: AsyncSession, user_id: int, values: list[Any], *, commit: bool = True
) -> list[str]:
    if not isinstance(values, list):
        raise expense_logic.ExpenseError("消費分類必須是陣列")
    cleaned: list[str] = []
    seen: set[str] = set()
    for value in values:
        name = expense_logic.parse_category_name(value)
        key = name.casefold()
        if key not in seen:
            cleaned.append(name)
            seen.add(key)
    row = await session.get(ExpenseCategoryConfig, user_id, with_for_update=True)
    if row is None:
        row = ExpenseCategoryConfig(user_id=user_id, categories=cleaned)
        session.add(row)
    else:
        row.categories = cleaned
    if commit:
        await session.commit()
    else:
        await session.flush()
    return cleaned


async def add_category(
    session: AsyncSession, user_id: int, value: Any
) -> dict[str, Any]:
    name = expense_logic.parse_category_name(value)
    values = await categories(session, user_id, for_update=True)
    if name.casefold() not in {item.casefold() for item in values}:
        values.append(name)
    return {"categories": await replace_categories(session, user_id, values)}


async def delete_category(
    session: AsyncSession, user_id: int, value: Any
) -> dict[str, Any]:
    name = expense_logic.parse_category_name(value)
    values = await categories(session, user_id, for_update=True)
    kept = [item for item in values if item.casefold() != name.casefold()]
    if len(kept) == len(values):
        raise ExpenseNotFound("找不到這個消費分類")
    return {"categories": await replace_categories(session, user_id, kept)}


def _aware(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def _kind(value: str | None) -> str:
    kind = str(value or "expense").strip().lower()
    return kind if kind in expense_logic.KINDS else "expense"


def expense_to_dict(row: Expense) -> dict[str, Any]:
    ts = _aware(row.ts)
    return {
        "id": row.id,
        "ts": int(ts.timestamp()) if ts else 0,
        "date": row.date.isoformat(),
        "kind": _kind(row.kind),
        "title": row.title,
        "category": row.category or "其他",
        "merchant": row.merchant or "",
        "currency": row.currency or "TWD",
        "amount": float(row.amount or 0),
        "note": row.note or "",
    }


async def load(
    session: AsyncSession,
    user_id: int,
    *,
    limit: int = 0,
    year: int = 0,
    category: str = "",
    query: str = "",
) -> dict[str, Any]:
    rows = (
        (
            await session.execute(
                select(Expense)
                .where(Expense.user_id == user_id)
                .order_by(Expense.date.desc(), Expense.ts.desc())
            )
        )
        .scalars()
        .all()
    )
    all_items = [expense_to_dict(row) for row in rows]
    category_values = await categories(session, user_id)
    items = expense_logic.filter_rows(
        all_items, year=year, category=category, query=query
    )
    summary = expense_logic.summarize(items)
    if limit and limit > 0:
        items = items[:limit]
    return {"expenses": items, "categories": category_values, "summary": summary}


async def record(
    session: AsyncSession, user_id: int, body: dict[str, Any]
) -> dict[str, Any]:
    parsed = expense_logic.parse(body)
    row = Expense(
        id=f"exp-{uuid.uuid4().hex[:8]}",
        user_id=user_id,
        ts=datetime.now(timezone.utc),
        date=date.fromisoformat(parsed["date"]),
        kind=parsed["kind"],
        title=parsed["title"],
        category=parsed["category"],
        merchant=parsed["merchant"],
        currency=parsed["currency"],
        amount=parsed["amount"],
        note=parsed["note"],
    )
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return {"expense": expense_to_dict(row)}


async def update(
    session: AsyncSession, user_id: int, expense_id: str, body: dict[str, Any]
) -> dict[str, Any]:
    parsed = expense_logic.parse(body)
    row = await session.get(Expense, expense_id)
    if row is None or row.user_id != user_id:
        raise ExpenseNotFound("找不到這筆消費紀錄")
    row.ts = datetime.now(timezone.utc)
    row.date = date.fromisoformat(parsed["date"])
    row.kind = parsed["kind"]
    row.title = parsed["title"]
    row.category = parsed["category"]
    row.merchant = parsed["merchant"]
    row.currency = parsed["currency"]
    row.amount = parsed["amount"]
    row.note = parsed["note"]
    await session.commit()
    await session.refresh(row)
    return {"expense": expense_to_dict(row)}


async def delete(
    session: AsyncSession, user_id: int, expense_id: str
) -> dict[str, Any]:
    row = await session.get(Expense, expense_id)
    if row is None or row.user_id != user_id:
        raise ExpenseNotFound("找不到這筆消費紀錄")
    await session.delete(row)
    await session.commit()
    return {"ok": True, "removed": expense_id}


async def upsert_many(
    session: AsyncSession, user_id: int, items: list[dict[str, Any]]
) -> dict[str, int]:
    existing = {
        row.id: row
        for row in (
            await session.execute(select(Expense).where(Expense.user_id == user_id))
        )
        .scalars()
        .all()
    }
    created = 0
    updated = 0
    for item in items:
        if not isinstance(item, dict):
            raise expense_logic.ExpenseError("expenses 的每一筆都必須是物件")
        expense_id = str(item.get("id") or "").strip()
        if not expense_id:
            raise expense_logic.ExpenseError("每一筆消費都要有 id")
        parsed = expense_logic.parse(item)
        raw_ts = item.get("ts")
        ts = (
            datetime.fromtimestamp(float(raw_ts), tz=timezone.utc)
            if isinstance(raw_ts, (int, float)) and not isinstance(raw_ts, bool)
            else datetime.fromisoformat(parsed["date"]).replace(tzinfo=timezone.utc)
        )
        row = existing.get(expense_id)
        if row is None:
            row = Expense(id=expense_id, user_id=user_id, ts=ts, date=date.today(), title="")
            session.add(row)
            existing[expense_id] = row
            created += 1
        else:
            updated += 1
        row.ts = ts
        row.date = date.fromisoformat(parsed["date"])
        row.kind = parsed["kind"]
        row.title = parsed["title"]
        row.category = parsed["category"]
        row.merchant = parsed["merchant"]
        row.currency = parsed["currency"]
        row.amount = parsed["amount"]
        row.note = parsed["note"]
    await session.flush()
    return {"created": created, "updated": updated}
