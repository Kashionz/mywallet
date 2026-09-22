"""雲端固定支出 adapter；不修改 portfolio.version。"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any

import recurring_expense_logic as logic
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from .models import ExpenseOccurrence, RecurringExpense

TAIPEI = timezone(timedelta(hours=8))


class RecurringExpenseNotFound(LookupError):
    pass


def _ts(value: datetime) -> int:
    aware = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    return int(aware.timestamp())


def rule_dict(row: RecurringExpense) -> dict[str, Any]:
    return {"id": row.id, "ts": _ts(row.ts), "name": row.name, "category": row.category,
            "merchant": row.merchant or "", "currency": row.currency,
            "expectedAmount": float(row.expected_amount), "dayOfMonth": row.day_of_month,
            "startMonth": row.start_month, "endMonth": row.end_month or "",
            "active": bool(row.active), "note": row.note or ""}


def occurrence_dict(row: ExpenseOccurrence) -> dict[str, Any]:
    return {"id": row.id, "ts": _ts(row.ts), "recurringExpenseId": row.recurring_expense_id,
            "period": row.period, "status": row.status,
            "paidDate": row.paid_date.isoformat() if row.paid_date else "",
            "amount": float(row.amount or 0), "itemName": row.item_name,
            "category": row.category, "merchant": row.merchant or "",
            "currency": row.currency, "note": row.note or ""}


async def _rows(session: AsyncSession, user_id: int):
    rules = (await session.execute(select(RecurringExpense).where(RecurringExpense.user_id == user_id))).scalars().all()
    occurrences = (await session.execute(select(ExpenseOccurrence).where(ExpenseOccurrence.user_id == user_id))).scalars().all()
    return list(rules), list(occurrences)


async def load(session: AsyncSession, user_id: int, *, year: int = 0, query: str = "") -> dict[str, Any]:
    rule_rows, occurrence_rows = await _rows(session, user_id)
    rules = [rule_dict(row) for row in rule_rows]
    occurrences = [occurrence_dict(row) for row in occurrence_rows]
    return {"rules": sorted(rules, key=lambda row: (not row["active"], row["name"].casefold())),
            "occurrences": logic.filter_occurrences(occurrences, year=year, query=query),
            "due": logic.due_items(rules, occurrences, datetime.now(TAIPEI).date()),
            "categories": list(logic.DEFAULT_CATEGORIES)}


def _apply_rule(row: RecurringExpense, parsed: dict[str, Any]) -> None:
    row.name = parsed["name"]; row.category = parsed["category"]; row.merchant = parsed["merchant"]
    row.currency = parsed["currency"]; row.expected_amount = parsed["expectedAmount"]
    row.day_of_month = parsed["dayOfMonth"]; row.start_month = parsed["startMonth"]
    row.end_month = parsed["endMonth"]; row.active = parsed["active"]; row.note = parsed["note"]


async def create_rule(session: AsyncSession, user_id: int, body: dict[str, Any]) -> dict[str, Any]:
    parsed = logic.parse_rule(body)
    row = RecurringExpense(id=f"rex-{uuid.uuid4().hex[:8]}", user_id=user_id, ts=datetime.now(timezone.utc),
        name="", category="", merchant="", currency="", expected_amount=0, day_of_month=1,
        start_month="", end_month="", active=True, note="")
    _apply_rule(row, parsed); session.add(row); await session.commit(); await session.refresh(row)
    return {"rule": rule_dict(row)}


async def update_rule(session: AsyncSession, user_id: int, rule_id: str, body: dict[str, Any]) -> dict[str, Any]:
    row = await session.get(RecurringExpense, rule_id)
    if row is None or row.user_id != user_id: raise RecurringExpenseNotFound("找不到這筆固定支出")
    _apply_rule(row, logic.parse_rule(body)); row.ts = datetime.now(timezone.utc)
    await session.commit(); await session.refresh(row); return {"rule": rule_dict(row)}


async def archive_rule(session: AsyncSession, user_id: int, rule_id: str) -> dict[str, Any]:
    row = await session.get(RecurringExpense, rule_id)
    if row is None or row.user_id != user_id: raise RecurringExpenseNotFound("找不到這筆固定支出")
    current = datetime.now(TAIPEI).strftime("%Y-%m")
    row.active = False; row.end_month = min(row.end_month, current) if row.end_month else current
    row.ts = datetime.now(timezone.utc); await session.commit(); await session.refresh(row)
    return {"rule": rule_dict(row)}


async def resolve(session: AsyncSession, user_id: int, rule_id: str, period: str, status: str, body: dict[str, Any]) -> dict[str, Any]:
    rule = await session.get(RecurringExpense, rule_id)
    if rule is None or rule.user_id != user_id: raise RecurringExpenseNotFound("找不到這筆固定支出")
    parsed = logic.parse_resolution(rule_dict(rule), period, status, body)
    row = ExpenseOccurrence(id=f"exo-{uuid.uuid4().hex[:8]}", user_id=user_id,
        recurring_expense_id=rule_id, ts=datetime.now(timezone.utc), period=parsed["period"], status=status,
        paid_date=date.fromisoformat(parsed["paidDate"]) if parsed["paidDate"] else None,
        amount=parsed["amount"], item_name=parsed["itemName"], category=parsed["category"],
        merchant=parsed["merchant"], currency=parsed["currency"], note=parsed["note"])
    session.add(row)
    try: await session.commit()
    except IntegrityError as exc:
        await session.rollback(); raise logic.RecurringExpenseError("這個月份已經處理過了") from exc
    await session.refresh(row); return {"occurrence": occurrence_dict(row)}


async def update_occurrence(session: AsyncSession, user_id: int, occurrence_id: str, body: dict[str, Any]) -> dict[str, Any]:
    row = await session.get(ExpenseOccurrence, occurrence_id)
    if row is None or row.user_id != user_id: raise RecurringExpenseNotFound("找不到這筆固定支出紀錄")
    synthetic = {"id": row.recurring_expense_id, "name": row.item_name, "category": row.category,
                 "merchant": row.merchant, "currency": row.currency, "startMonth": row.period, "endMonth": row.period}
    parsed = logic.parse_resolution(synthetic, row.period, "paid", body)
    row.ts = datetime.now(timezone.utc); row.status = "paid"; row.paid_date = date.fromisoformat(parsed["paidDate"])
    row.amount = parsed["amount"]; row.merchant = parsed["merchant"]; row.note = parsed["note"]
    await session.commit(); await session.refresh(row); return {"occurrence": occurrence_dict(row)}


async def delete_occurrence(session: AsyncSession, user_id: int, occurrence_id: str) -> dict[str, Any]:
    row = await session.get(ExpenseOccurrence, occurrence_id)
    if row is None or row.user_id != user_id: raise RecurringExpenseNotFound("找不到這筆固定支出紀錄")
    await session.delete(row); await session.commit(); return {"ok": True, "removed": occurrence_id}


async def upsert_many(session: AsyncSession, user_id: int, rules: list[dict[str, Any]], occurrences: list[dict[str, Any]]) -> dict[str, int]:
    created = updated = 0
    existing_rules, existing_occurrences = await _rows(session, user_id)
    rule_map = {row.id: row for row in existing_rules}; occurrence_map = {row.id: row for row in existing_occurrences}
    for item in rules:
        parsed = logic.parse_rule(item); row = rule_map.get(str(item.get("id")))
        if row is None:
            row = RecurringExpense(id=str(item["id"]), user_id=user_id, ts=datetime.now(timezone.utc), name="", category="", merchant="", currency="", expected_amount=0, day_of_month=1, start_month="", end_month="", active=True, note=""); session.add(row); rule_map[row.id] = row; created += 1
        else: updated += 1
        _apply_rule(row, parsed); row.ts = datetime.fromtimestamp(float(item.get("ts") or 0), timezone.utc)
    for item in occurrences:
        occurrence_id = str(item.get("id") or ""); rule_id = str(item.get("recurringExpenseId") or "")
        source = rule_map.get(rule_id) or next((rule for rule in rules if str(rule.get("id")) == rule_id), None)
        if not occurrence_id or source is None: raise logic.RecurringExpenseError("固定支出處理紀錄不完整")
        parsed = logic.parse_resolution(rule_dict(source) if isinstance(source, RecurringExpense) else source, str(item.get("period")), str(item.get("status")), item)
        row = occurrence_map.get(occurrence_id)
        if row is None:
            row = ExpenseOccurrence(id=occurrence_id, user_id=user_id, recurring_expense_id=rule_id, ts=datetime.now(timezone.utc), period=parsed["period"], status=parsed["status"], paid_date=None, amount=0, item_name="", category="", merchant="", currency="", note=""); session.add(row); created += 1
        else: updated += 1
        row.ts = datetime.fromtimestamp(float(item.get("ts") or 0), timezone.utc); row.status = parsed["status"]
        row.paid_date = date.fromisoformat(parsed["paidDate"]) if parsed["paidDate"] else None
        row.amount = parsed["amount"]; row.item_name = str(item.get("itemName") or parsed["itemName"])
        row.category = str(item.get("category") or parsed["category"]); row.merchant = parsed["merchant"]
        row.currency = str(item.get("currency") or parsed["currency"]); row.note = parsed["note"]
    await session.flush(); return {"created": created, "updated": updated}
