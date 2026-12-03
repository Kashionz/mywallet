"""獨立消費流水帳：只讀寫 JSONL，不修改 portfolio 或 history。"""

from __future__ import annotations

import json
import threading
import time
from typing import Any

import expense_logic
import portfolio
from expense_logic import ExpenseError  # re-export

DATA_PATH = portfolio.resolve_data_dir() / "expenses.jsonl"
CATEGORY_PATH = portfolio.resolve_data_dir() / "expense_categories.json"
_lock = threading.RLock()

__all__ = [
    "ExpenseError",
    "DATA_PATH",
    "CATEGORY_PATH",
    "load",
    "record",
    "update",
    "delete",
    "replace_all",
    "upsert_row",
    "load_categories",
    "add_category",
    "delete_category",
    "replace_categories",
]


def load_categories() -> list[str]:
    with _lock:
        if not CATEGORY_PATH.exists():
            return list(expense_logic.DEFAULT_CATEGORIES)
        try:
            raw = json.loads(CATEGORY_PATH.read_text("utf-8"))
        except (OSError, json.JSONDecodeError):
            return list(expense_logic.DEFAULT_CATEGORIES)
    if not isinstance(raw, list):
        return list(expense_logic.DEFAULT_CATEGORIES)
    return [str(value).strip() for value in raw if str(value).strip()]


def replace_categories(values: list[Any]) -> list[str]:
    if not isinstance(values, list):
        raise ExpenseError("消費分類必須是陣列")
    result: list[str] = []
    seen: set[str] = set()
    for value in values:
        name = expense_logic.parse_category_name(value)
        key = name.casefold()
        if key not in seen:
            result.append(name)
            seen.add(key)
    with _lock:
        portfolio.private_write(
            CATEGORY_PATH,
            json.dumps(result, ensure_ascii=False, indent=2) + "\n",
        )
    return result


def add_category(value: Any) -> dict[str, Any]:
    name = expense_logic.parse_category_name(value)
    with _lock:
        categories = load_categories()
        if name.casefold() not in {item.casefold() for item in categories}:
            categories.append(name)
        return {"categories": replace_categories(categories)}


def delete_category(value: Any) -> dict[str, Any]:
    name = expense_logic.parse_category_name(value)
    with _lock:
        categories = load_categories()
        kept = [item for item in categories if item.casefold() != name.casefold()]
        if len(kept) == len(categories):
            raise ExpenseError("找不到這個消費分類")
        return {"categories": replace_categories(kept)}


def _read_lines() -> list[dict[str, Any]]:
    if not DATA_PATH.exists():
        return []
    rows: list[dict[str, Any]] = []
    try:
        with DATA_PATH.open("r", encoding="utf-8") as fh:
            for line in fh:
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if isinstance(row, dict) and row.get("id"):
                    rows.append(row)
    except OSError:
        return []
    return rows


def _rewrite_locked(rows: list[dict[str, Any]]) -> None:
    DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = DATA_PATH.with_suffix(".jsonl.tmp")
    with tmp.open("w", encoding="utf-8") as fh:
        for row in rows:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
    tmp.replace(DATA_PATH)


def rows() -> list[dict[str, Any]]:
    """持鎖讀取所有消費列，供刷卡明細比對等內部呼叫端使用。"""
    with _lock:
        return _read_lines()


def load(
    limit: int = 0,
    year: int = 0,
    category: str = "",
    query: str = "",
) -> dict[str, Any]:
    with _lock:
        all_rows = _read_lines()
        categories = load_categories()
    rows = expense_logic.filter_rows(
        all_rows, year=year, category=category, query=query
    )
    summary = expense_logic.summarize(rows)
    if limit and limit > 0:
        rows = rows[:limit]
    return {"expenses": rows, "categories": categories, "summary": summary}


def record(payload: dict[str, Any]) -> dict[str, Any]:
    row = {
        "id": portfolio.new_id("exp"),
        "ts": int(time.time()),
        **expense_logic.parse(payload),
    }
    with _lock:
        rows = _read_lines()
        rows.append(row)
        _rewrite_locked(rows)
    return {"expense": row}


def update(expense_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    parsed = expense_logic.parse(payload)
    with _lock:
        rows = _read_lines()
        found = False
        result: dict[str, Any] = {}
        for index, row in enumerate(rows):
            if str(row.get("id")) != str(expense_id):
                continue
            result = {"id": str(expense_id), "ts": int(time.time()), **parsed}
            rows[index] = result
            found = True
            break
        if not found:
            raise ExpenseError("找不到這筆消費紀錄")
        _rewrite_locked(rows)
    return {"expense": result}


def delete(expense_id: str) -> dict[str, Any]:
    with _lock:
        rows = _read_lines()
        kept = [row for row in rows if str(row.get("id")) != str(expense_id)]
        if len(kept) == len(rows):
            raise ExpenseError("找不到這筆消費紀錄")
        _rewrite_locked(kept)
    return {"ok": True, "removed": expense_id}


def replace_all(rows: list[dict[str, Any]]) -> None:
    if not isinstance(rows, list):
        raise ExpenseError("expenses 必須是陣列")
    cleaned = [row for row in rows if isinstance(row, dict) and row.get("id")]
    with _lock:
        _rewrite_locked(cleaned)


def upsert_row(row: dict[str, Any]) -> None:
    """雲端寫入成功但 pull 失敗時，只更新本機快取中的同一列。"""
    if not isinstance(row, dict) or not row.get("id"):
        raise ExpenseError("消費紀錄不完整")
    with _lock:
        rows = _read_lines()
        for index, current in enumerate(rows):
            if str(current.get("id")) == str(row["id"]):
                rows[index] = row
                break
        else:
            rows.append(row)
        _rewrite_locked(rows)
