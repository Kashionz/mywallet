"""雲端固定收入 adapter；不修改 portfolio.version。"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any

import income_logic
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from .models import IncomeOccurrence, RecurringIncome

TAIPEI = timezone(timedelta(hours=8))


class IncomeNotFound(LookupError):
    pass


def _ts(value: datetime) -> int:
    aware = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    return int(aware.timestamp())


def rule_dict(row: RecurringIncome) -> dict[str, Any]:
    return {"id": row.id, "ts": _ts(row.ts), "name": row.name, "category": row.category,
            "currency": row.currency, "expectedAmount": float(row.expected_amount),
            "dayOfMonth": row.day_of_month, "startMonth": row.start_month,
            "endMonth": row.end_month or "", "active": bool(row.active), "note": row.note or ""}


def occurrence_dict(row: IncomeOccurrence) -> dict[str, Any]:
    return {"id": row.id, "ts": _ts(row.ts), "recurringIncomeId": row.recurring_income_id,
            "period": row.period, "status": row.status,
            "receivedDate": row.received_date.isoformat() if row.received_date else "",
            "amount": float(row.amount or 0), "sourceName": row.source_name,
            "category": row.category, "currency": row.currency, "note": row.note or ""}


async def _rows(session: AsyncSession, user_id: int):
    rules = (await session.execute(select(RecurringIncome).where(RecurringIncome.user_id == user_id))).scalars().all()
    occurrences = (await session.execute(select(IncomeOccurrence).where(IncomeOccurrence.user_id == user_id))).scalars().all()
    return list(rules), list(occurrences)


async def load(session: AsyncSession, user_id: int, *, year: int = 0, query: str = "") -> dict[str, Any]:
    rule_rows, occurrence_rows = await _rows(session, user_id)
    rules = [rule_dict(row) for row in rule_rows]
    all_occurrences = [occurrence_dict(row) for row in occurrence_rows]
    occurrences = income_logic.filter_occurrences(all_occurrences, year=year, query=query)
    return {"rules": sorted(rules, key=lambda row: (not row["active"], row["name"].casefold())),
            "occurrences": occurrences,
            "due": income_logic.due_items(rules, all_occurrences, datetime.now(TAIPEI).date()),
            "summary": income_logic.summarize(occurrences), "categories": list(income_logic.DEFAULT_CATEGORIES)}


def _apply_rule(row: RecurringIncome, parsed: dict[str, Any]) -> None:
    row.name = parsed["name"]; row.category = parsed["category"]; row.currency = parsed["currency"]
    row.expected_amount = parsed["expectedAmount"]; row.day_of_month = parsed["dayOfMonth"]
    row.start_month = parsed["startMonth"]; row.end_month = parsed["endMonth"]
    row.active = parsed["active"]; row.note = parsed["note"]


async def create_rule(session: AsyncSession, user_id: int, body: dict[str, Any]) -> dict[str, Any]:
    parsed = income_logic.parse_rule(body)
    row = RecurringIncome(id=f"rin-{uuid.uuid4().hex[:8]}", user_id=user_id, ts=datetime.now(timezone.utc),
                          name="", category="", currency="", expected_amount=0, day_of_month=1,
                          start_month="", end_month="", active=True, note="")
    _apply_rule(row, parsed); session.add(row); await session.commit(); await session.refresh(row)
    return {"rule": rule_dict(row)}


async def update_rule(session: AsyncSession, user_id: int, rule_id: str, body: dict[str, Any]) -> dict[str, Any]:
    row = await session.get(RecurringIncome, rule_id)
    if row is None or row.user_id != user_id: raise IncomeNotFound("找不到這筆固定收入")
    _apply_rule(row, income_logic.parse_rule(body)); row.ts = datetime.now(timezone.utc)
    await session.commit(); await session.refresh(row); return {"rule": rule_dict(row)}


async def archive_rule(session: AsyncSession, user_id: int, rule_id: str) -> dict[str, Any]:
    row = await session.get(RecurringIncome, rule_id)
    if row is None or row.user_id != user_id: raise IncomeNotFound("找不到這筆固定收入")
    current = datetime.now(TAIPEI).strftime("%Y-%m")
    row.active = False
    row.end_month = min(row.end_month, current) if row.end_month else current
    row.ts = datetime.now(timezone.utc); await session.commit(); await session.refresh(row)
    return {"rule": rule_dict(row)}


async def resolve(session: AsyncSession, user_id: int, rule_id: str, period: str, status: str, body: dict[str, Any]) -> dict[str, Any]:
    rule = await session.get(RecurringIncome, rule_id)
    if rule is None or rule.user_id != user_id: raise IncomeNotFound("找不到這筆固定收入")
    parsed = income_logic.parse_resolution(rule_dict(rule), period, status, body)
    row = IncomeOccurrence(id=f"inc-{uuid.uuid4().hex[:8]}", user_id=user_id,
        recurring_income_id=rule_id, ts=datetime.now(timezone.utc), period=parsed["period"], status=status,
        received_date=date.fromisoformat(parsed["receivedDate"]) if parsed["receivedDate"] else None,
        amount=parsed["amount"], source_name=parsed["sourceName"], category=parsed["category"],
        currency=parsed["currency"], note=parsed["note"])
    session.add(row)
    try: await session.commit()
    except IntegrityError as exc:
        await session.rollback(); raise income_logic.IncomeError("這個月份已經處理過了") from exc
    await session.refresh(row); return {"occurrence": occurrence_dict(row)}


async def update_occurrence(session: AsyncSession, user_id: int, occurrence_id: str, body: dict[str, Any]) -> dict[str, Any]:
    row = await session.get(IncomeOccurrence, occurrence_id)
    if row is None or row.user_id != user_id: raise IncomeNotFound("找不到這筆收入紀錄")
    synthetic = {"id": row.recurring_income_id, "name": row.source_name, "category": row.category,
                 "currency": row.currency, "startMonth": row.period, "endMonth": row.period}
    parsed = income_logic.parse_resolution(synthetic, row.period, "received", body)
    row.ts = datetime.now(timezone.utc); row.status = "received"; row.received_date = date.fromisoformat(parsed["receivedDate"])
    row.amount = parsed["amount"]; row.note = parsed["note"]
    await session.commit(); await session.refresh(row); return {"occurrence": occurrence_dict(row)}


async def delete_occurrence(session: AsyncSession, user_id: int, occurrence_id: str) -> dict[str, Any]:
    row = await session.get(IncomeOccurrence, occurrence_id)
    if row is None or row.user_id != user_id: raise IncomeNotFound("找不到這筆收入紀錄")
    await session.delete(row); await session.commit(); return {"ok": True, "removed": occurrence_id}


async def upsert_many(session: AsyncSession, user_id: int, rules: list[dict[str, Any]], occurrences: list[dict[str, Any]]) -> dict[str, int]:
    created = updated = 0
    existing_rules, existing_occurrences = await _rows(session, user_id)
    rule_map = {row.id: row for row in existing_rules}; occurrence_map = {row.id: row for row in existing_occurrences}
    for item in rules:
        parsed = income_logic.parse_rule(item); row = rule_map.get(str(item.get("id")))
        if row is None:
            row = RecurringIncome(id=str(item["id"]), user_id=user_id, ts=datetime.now(timezone.utc), name="", category="", currency="", expected_amount=0, day_of_month=1, start_month="", end_month="", active=True, note=""); session.add(row); created += 1
        else: updated += 1
        _apply_rule(row, parsed); row.ts = datetime.fromtimestamp(float(item.get("ts") or 0), timezone.utc)
    for item in occurrences:
        occurrence_id = str(item.get("id") or ""); rule_id = str(item.get("recurringIncomeId") or "")
        rule = rule_map.get(rule_id) or next((r for r in rules if str(r.get("id")) == rule_id), None)
        if not occurrence_id or rule is None: raise income_logic.IncomeError("固定收入處理紀錄不完整")
        rule_data = rule_dict(rule) if isinstance(rule, RecurringIncome) else rule
        parsed = income_logic.parse_resolution(rule_data, str(item.get("period")), str(item.get("status")), item)
        row = occurrence_map.get(occurrence_id)
        if row is None:
            row = IncomeOccurrence(id=occurrence_id, user_id=user_id, recurring_income_id=rule_id, ts=datetime.now(timezone.utc), period=parsed["period"], status=parsed["status"], received_date=None, amount=0, source_name="", category="", currency="", note=""); session.add(row); created += 1
        else: updated += 1
        row.ts = datetime.fromtimestamp(float(item.get("ts") or 0), timezone.utc); row.status = parsed["status"]
        row.received_date = date.fromisoformat(parsed["receivedDate"]) if parsed["receivedDate"] else None
        row.amount = parsed["amount"]; row.source_name = str(item.get("sourceName") or parsed["sourceName"])
        row.category = str(item.get("category") or parsed["category"]); row.currency = str(item.get("currency") or parsed["currency"]); row.note = parsed["note"]
    await session.flush(); return {"created": created, "updated": updated}
