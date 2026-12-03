"""固定支出的純邏輯：驗證、到期推導與處理紀錄。"""

from __future__ import annotations

import calendar
from datetime import date
from typing import Any

import expense_logic


class RecurringExpenseError(ValueError):
    """固定支出資料不合法。"""


def _number(value: Any) -> float:
    if isinstance(value, bool):
        return 0.0
    try:
        n = float(value)
    except (TypeError, ValueError):
        return 0.0
    return n if n == n and n not in (float("inf"), float("-inf")) else 0.0


def parse_month(value: Any, *, label: str = "月份", allow_empty: bool = False) -> str:
    raw = str(value or "").strip()
    if not raw and allow_empty:
        return ""
    try:
        parsed = date.fromisoformat(f"{raw}-01")
    except ValueError as exc:
        raise RecurringExpenseError(f"請輸入正確的{label}") from exc
    if parsed.strftime("%Y-%m") != raw:
        raise RecurringExpenseError(f"請輸入正確的{label}")
    return raw


def parse_rule(payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise RecurringExpenseError("固定支出資料格式不正確")
    name = str(payload.get("name") or "").strip()
    if not name:
        raise RecurringExpenseError("請輸入支出名稱")
    amount = _number(payload.get("expectedAmount"))
    if amount <= 0:
        raise RecurringExpenseError("預期金額必須大於 0")
    try:
        day = int(payload.get("dayOfMonth") or 0)
    except (TypeError, ValueError) as exc:
        raise RecurringExpenseError("每月付款日必須是 1 到 31") from exc
    if day < 1 or day > 31:
        raise RecurringExpenseError("每月付款日必須是 1 到 31")
    start = parse_month(payload.get("startMonth"), label="開始月份")
    end = parse_month(payload.get("endMonth"), label="結束月份", allow_empty=True)
    if end and end < start:
        raise RecurringExpenseError("結束月份不可早於開始月份")
    return {
        "name": name,
        "category": str(payload.get("category") or "").strip() or "其他",
        "merchant": str(payload.get("merchant") or "").strip(),
        "currency": str(payload.get("currency") or "TWD").strip().upper() or "TWD",
        "expectedAmount": amount,
        "dayOfMonth": day,
        "startMonth": start,
        "endMonth": end,
        "active": bool(payload.get("active", True)),
        "note": str(payload.get("note") or "").strip(),
    }


def due_date(period: str, day_of_month: int) -> date:
    month = parse_month(period)
    year, month_number = (int(part) for part in month.split("-"))
    day = min(max(1, int(day_of_month)), calendar.monthrange(year, month_number)[1])
    return date(year, month_number, day)


def _next_month(period: str) -> str:
    year, month = (int(part) for part in period.split("-"))
    return f"{year + 1:04d}-01" if month == 12 else f"{year:04d}-{month + 1:02d}"


def due_items(
    rules: list[dict[str, Any]],
    occurrences: list[dict[str, Any]],
    today: date | None = None,
) -> list[dict[str, Any]]:
    now = today or date.today()
    current = now.strftime("%Y-%m")
    handled = {
        (str(row.get("recurringExpenseId") or ""), str(row.get("period") or ""))
        for row in occurrences
    }
    result: list[dict[str, Any]] = []
    for rule in rules:
        if not rule.get("active", True) and not rule.get("endMonth"):
            continue
        period = str(rule.get("startMonth") or "")
        end = str(rule.get("endMonth") or "") or current
        last = min(end, current)
        while period and period <= last:
            rule_id = str(rule.get("id") or "")
            if (rule_id, period) not in handled:
                due = due_date(period, int(rule.get("dayOfMonth") or 1))
                state = "upcoming" if due > now else "due" if due == now else "overdue"
                result.append({
                    "recurringExpenseId": rule_id,
                    "period": period,
                    "dueDate": due.isoformat(),
                    "state": state,
                })
            period = _next_month(period)
    result.sort(key=lambda item: (item["dueDate"], item["recurringExpenseId"]))
    return result


def parse_resolution(
    rule: dict[str, Any], period: str, status: str, payload: dict[str, Any]
) -> dict[str, Any]:
    clean_period = parse_month(period)
    start = str(rule.get("startMonth") or "")
    end = str(rule.get("endMonth") or "")
    if clean_period < start or (end and clean_period > end):
        raise RecurringExpenseError("這個月份不在固定支出的有效期間")
    if status not in {"paid", "skipped"}:
        raise RecurringExpenseError("支出狀態不正確")
    if status == "paid":
        raw_date = str(payload.get("paidDate") or "").strip()
        try:
            paid_date = date.fromisoformat(raw_date).isoformat()
        except ValueError as exc:
            raise RecurringExpenseError("請輸入正確的支付日期") from exc
        amount = _number(payload.get("amount"))
        if amount <= 0:
            raise RecurringExpenseError("實際支出金額必須大於 0")
    else:
        paid_date = ""
        amount = 0.0
    merchant = payload.get("merchant") if "merchant" in payload else rule.get("merchant")
    return {
        "recurringExpenseId": str(rule.get("id") or ""),
        "period": clean_period,
        "status": status,
        "paidDate": paid_date,
        "amount": amount,
        "itemName": str(rule.get("name") or ""),
        "category": str(rule.get("category") or "其他"),
        "merchant": str(merchant or "").strip(),
        "currency": str(rule.get("currency") or "TWD"),
        "note": str(payload.get("note") or "").strip(),
    }


def filter_occurrences(
    rows: list[dict[str, Any]], *, year: int = 0, query: str = ""
) -> list[dict[str, Any]]:
    needle = query.strip().casefold()
    result = []
    for row in rows:
        if year and not str(row.get("period") or "").startswith(f"{year:04d}-"):
            continue
        haystack = " ".join(
            str(row.get(key) or "")
            for key in ("itemName", "category", "merchant", "note", "status")
        ).casefold()
        if needle and needle not in haystack:
            continue
        result.append(row)
    result.sort(key=lambda row: (str(row.get("period") or ""), _number(row.get("ts"))), reverse=True)
    return result


DEFAULT_CATEGORIES = expense_logic.DEFAULT_CATEGORIES
