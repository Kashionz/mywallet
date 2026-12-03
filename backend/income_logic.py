"""固定收入的純邏輯：驗證、到期推導、篩選與摘要。"""

from __future__ import annotations

import calendar
from datetime import date
from typing import Any


class IncomeError(ValueError):
    """固定收入資料不合法。"""


DEFAULT_CATEGORIES = ("薪資", "租金", "年金", "津貼", "其他")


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
        raise IncomeError(f"請輸入正確的{label}") from exc
    if parsed.strftime("%Y-%m") != raw:
        raise IncomeError(f"請輸入正確的{label}")
    return raw


def parse_rule(payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise IncomeError("固定收入資料格式不正確")
    name = str(payload.get("name") or "").strip()
    if not name:
        raise IncomeError("請輸入收入名稱")
    amount = _number(payload.get("expectedAmount"))
    if amount <= 0:
        raise IncomeError("預期金額必須大於 0")
    try:
        day = int(payload.get("dayOfMonth") or 0)
    except (TypeError, ValueError) as exc:
        raise IncomeError("每月入帳日必須是 1 到 31") from exc
    if day < 1 or day > 31:
        raise IncomeError("每月入帳日必須是 1 到 31")
    start = parse_month(payload.get("startMonth"), label="開始月份")
    end = parse_month(payload.get("endMonth"), label="結束月份", allow_empty=True)
    if end and end < start:
        raise IncomeError("結束月份不可早於開始月份")
    return {
        "name": name,
        "category": str(payload.get("category") or "").strip() or "其他",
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
    if month == 12:
        return f"{year + 1:04d}-01"
    return f"{year:04d}-{month + 1:02d}"


def due_items(
    rules: list[dict[str, Any]],
    occurrences: list[dict[str, Any]],
    today: date | None = None,
) -> list[dict[str, Any]]:
    now = today or date.today()
    current = now.strftime("%Y-%m")
    handled = {
        (str(row.get("recurringIncomeId") or ""), str(row.get("period") or ""))
        for row in occurrences
    }
    result: list[dict[str, Any]] = []
    for rule in rules:
        # 停用時 adapter 會把 endMonth 鎖在停用月份；既有逾期仍可處理，
        # 但舊資料若只有 active=false 而沒有截止月份，就不再產生待確認。
        if not rule.get("active", True) and not rule.get("endMonth"):
            continue
        period = str(rule.get("startMonth") or "")
        end = str(rule.get("endMonth") or "") or current
        last = min(end, current)
        while period and period <= last:
            key = (str(rule.get("id") or ""), period)
            if key not in handled:
                due = due_date(period, int(rule.get("dayOfMonth") or 1))
                state = "upcoming" if due > now else "due" if due == now else "overdue"
                result.append(
                    {
                        "recurringIncomeId": key[0],
                        "period": period,
                        "dueDate": due.isoformat(),
                        "state": state,
                    }
                )
            period = _next_month(period)
    result.sort(key=lambda item: (item["dueDate"], item["recurringIncomeId"]))
    return result


def parse_resolution(
    rule: dict[str, Any], period: str, status: str, payload: dict[str, Any]
) -> dict[str, Any]:
    clean_period = parse_month(period)
    start = str(rule.get("startMonth") or "")
    end = str(rule.get("endMonth") or "")
    if clean_period < start or (end and clean_period > end):
        raise IncomeError("這個月份不在固定收入的有效期間")
    if status not in {"received", "skipped"}:
        raise IncomeError("收入狀態不正確")
    if status == "received":
        raw_date = str(payload.get("receivedDate") or "").strip()
        try:
            received = date.fromisoformat(raw_date).isoformat()
        except ValueError as exc:
            raise IncomeError("請輸入正確的收到日期") from exc
        amount = _number(payload.get("amount"))
        if amount <= 0:
            raise IncomeError("實際收入金額必須大於 0")
    else:
        received = ""
        amount = 0.0
    return {
        "recurringIncomeId": str(rule.get("id") or ""),
        "period": clean_period,
        "status": status,
        "receivedDate": received,
        "amount": amount,
        "sourceName": str(rule.get("name") or ""),
        "category": str(rule.get("category") or "其他"),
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
            str(row.get(key) or "") for key in ("sourceName", "category", "note")
        ).casefold()
        if needle and needle not in haystack:
            continue
        result.append(row)
    result.sort(key=lambda row: (str(row.get("period") or ""), _number(row.get("ts"))), reverse=True)
    return result


def summarize(rows: list[dict[str, Any]]) -> dict[str, Any]:
    totals: dict[str, dict[str, Any]] = {}
    months: dict[str, dict[str, dict[str, Any]]] = {}
    skipped = 0
    received = 0
    for row in rows:
        if row.get("status") != "received":
            skipped += 1
            continue
        received += 1
        currency = str(row.get("currency") or "TWD")
        amount = _number(row.get("amount"))
        total = totals.setdefault(currency, {"currency": currency, "amount": 0.0, "count": 0})
        total["amount"] += amount
        total["count"] += 1
        month = str(row.get("period") or "")
        monthly = months.setdefault(month, {}).setdefault(
            currency, {"currency": currency, "amount": 0.0, "count": 0}
        )
        monthly["amount"] += amount
        monthly["count"] += 1
    key = lambda value: (0 if value == "TWD" else 1, value)
    return {
        "receivedCount": received,
        "skippedCount": skipped,
        "byCurrency": sorted(totals.values(), key=lambda item: key(item["currency"])),
        "byMonth": [
            {"month": month, "byCurrency": sorted(values.values(), key=lambda item: key(item["currency"]))}
            for month, values in sorted(months.items(), reverse=True)
        ],
    }
