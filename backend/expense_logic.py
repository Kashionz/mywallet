"""消費紀錄的純邏輯：驗證、篩選與摘要。

不碰檔案、資料庫或 portfolio；本機與雲端共用同一套規則。
"""

from __future__ import annotations

from datetime import date
from typing import Any


class ExpenseError(ValueError):
    """消費紀錄內容不合法。"""


DEFAULT_CATEGORIES = (
    "房租居住",
    "3C 家電",
    "家具家飾",
    "居家修繕",
    "汽機車",
    "交通通勤",
    "醫療保健",
    "保險",
    "稅費",
    "教育進修",
    "旅遊住宿",
    "餐飲聚會",
    "娛樂休閒",
    "服飾精品",
    "婚禮喜慶",
    "育兒",
    "寵物",
    "家庭支出",
    "禮物捐贈",
    "其他",
)


def parse_category_name(value: Any) -> str:
    name = str(value or "").strip()
    if not name:
        raise ExpenseError("請輸入分類名稱")
    if len(name) > 30:
        raise ExpenseError("分類名稱不可超過 30 個字")
    return name


def _number(value: Any) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def parse(payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ExpenseError("消費資料格式不正確")

    raw_date = str(payload.get("date") or "").strip()
    try:
        day = date.fromisoformat(raw_date)
    except ValueError as exc:
        raise ExpenseError("請輸入正確的消費日期") from exc

    title = str(payload.get("title") or "").strip()
    if not title:
        raise ExpenseError("請輸入消費項目")

    amount = _number(payload.get("amount"))
    if amount <= 0:
        raise ExpenseError("消費金額必須大於 0")

    return {
        "date": day.isoformat(),
        "title": title,
        "category": str(payload.get("category") or "").strip() or "其他",
        "merchant": str(payload.get("merchant") or "").strip(),
        "currency": str(payload.get("currency") or "TWD").strip().upper() or "TWD",
        "amount": amount,
        "note": str(payload.get("note") or "").strip(),
    }


def filter_rows(
    rows: list[dict[str, Any]],
    *,
    year: int = 0,
    category: str = "",
    query: str = "",
) -> list[dict[str, Any]]:
    want_category = category.strip().casefold()
    want_query = query.strip().casefold()
    result: list[dict[str, Any]] = []

    for row in rows:
        row_date = str(row.get("date") or "")
        if year and not row_date.startswith(f"{year:04d}-"):
            continue
        if want_category and str(row.get("category") or "").casefold() != want_category:
            continue
        if want_query:
            haystack = " ".join(
                str(row.get(key) or "")
                for key in ("title", "category", "merchant", "note")
            ).casefold()
            if want_query not in haystack:
                continue
        result.append(row)

    result.sort(
        key=lambda row: (str(row.get("date") or ""), _number(row.get("ts"))),
        reverse=True,
    )
    return result


def summarize(rows: list[dict[str, Any]]) -> dict[str, Any]:
    currency_totals: dict[str, dict[str, Any]] = {}
    largest: dict[str, dict[str, Any]] = {}
    categories: dict[str, dict[str, dict[str, Any]]] = {}

    for row in rows:
        currency = str(row.get("currency") or "TWD").strip().upper() or "TWD"
        amount = _number(row.get("amount"))
        total = currency_totals.setdefault(
            currency, {"currency": currency, "amount": 0.0, "count": 0}
        )
        total["amount"] += amount
        total["count"] += 1

        current = largest.get(currency)
        if current is None or amount > _number(current.get("amount")):
            largest[currency] = row

        category = str(row.get("category") or "其他").strip() or "其他"
        by_currency = categories.setdefault(category, {})
        cat_total = by_currency.setdefault(
            currency, {"currency": currency, "amount": 0.0, "count": 0}
        )
        cat_total["amount"] += amount
        cat_total["count"] += 1

    def currency_key(value: str) -> tuple[int, str]:
        return (0 if value == "TWD" else 1, value)

    by_currency = sorted(currency_totals.values(), key=lambda item: currency_key(item["currency"]))
    largest_rows = [
        {"currency": currency, "expense": largest[currency]}
        for currency in sorted(largest, key=currency_key)
    ]
    by_category = [
        {
            "category": category,
            "byCurrency": sorted(values.values(), key=lambda item: currency_key(item["currency"])),
        }
        for category, values in sorted(categories.items(), key=lambda item: item[0].casefold())
    ]
    return {
        "count": len(rows),
        "byCurrency": by_currency,
        "largestByCurrency": largest_rows,
        "byCategory": by_category,
    }
