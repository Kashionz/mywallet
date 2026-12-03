"""固定支出本機 adapter；獨立於 portfolio 與現金帳戶。"""

from __future__ import annotations

import json
import threading
import time
from datetime import date
from typing import Any

import portfolio
import recurring_expense_logic as logic
from recurring_expense_logic import RecurringExpenseError

RULES_PATH = portfolio.resolve_data_dir() / "recurring_expenses.json"
OCCURRENCES_PATH = portfolio.resolve_data_dir() / "expense_occurrences.jsonl"
_lock = threading.RLock()


def _read_json(path, *, lines: bool = False) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    try:
        if lines:
            result = []
            for line in path.read_text("utf-8").splitlines():
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if isinstance(row, dict) and row.get("id"):
                    result.append(row)
            return result
        rows = json.loads(path.read_text("utf-8"))
        return [row for row in rows if isinstance(row, dict) and row.get("id")] if isinstance(rows, list) else []
    except (OSError, json.JSONDecodeError):
        return []


def _write(path, rows: list[dict[str, Any]], *, lines: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    content = "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows) if lines else json.dumps(rows, ensure_ascii=False, indent=2) + "\n"
    tmp.write_text(content, "utf-8")
    tmp.replace(path)


def _rules() -> list[dict[str, Any]]:
    return _read_json(RULES_PATH)


def _occurrences() -> list[dict[str, Any]]:
    return _read_json(OCCURRENCES_PATH, lines=True)


def load(year: int = 0, query: str = "", today: date | None = None) -> dict[str, Any]:
    with _lock:
        rules = _rules()
        occurrences = _occurrences()
    return {
        "rules": sorted(rules, key=lambda row: (not row.get("active", True), str(row.get("name") or "").casefold())),
        "occurrences": logic.filter_occurrences(occurrences, year=year, query=query),
        "due": logic.due_items(rules, occurrences, today),
        "categories": list(logic.DEFAULT_CATEGORIES),
    }


def create_rule(payload: dict[str, Any]) -> dict[str, Any]:
    row = {"id": portfolio.new_id("rex"), "ts": int(time.time()), **logic.parse_rule(payload)}
    with _lock:
        rows = _rules(); rows.append(row); _write(RULES_PATH, rows)
    return {"rule": row}


def update_rule(rule_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    parsed = logic.parse_rule(payload)
    with _lock:
        rows = _rules()
        for index, row in enumerate(rows):
            if str(row.get("id")) == str(rule_id):
                result = {"id": rule_id, "ts": int(time.time()), **parsed}
                rows[index] = result; _write(RULES_PATH, rows); return {"rule": result}
    raise RecurringExpenseError("找不到這筆固定支出")


def archive_rule(rule_id: str) -> dict[str, Any]:
    with _lock:
        rows = _rules()
        for index, row in enumerate(rows):
            if str(row.get("id")) == str(rule_id):
                current = date.today().strftime("%Y-%m")
                end = str(row.get("endMonth") or "")
                result = {**row, "active": False, "endMonth": min(end, current) if end else current, "ts": int(time.time())}
                rows[index] = result; _write(RULES_PATH, rows); return {"rule": result}
    raise RecurringExpenseError("找不到這筆固定支出")


def resolve_period(rule_id: str, period: str, status: str, payload: dict[str, Any]) -> dict[str, Any]:
    with _lock:
        rule = next((row for row in _rules() if str(row.get("id")) == str(rule_id)), None)
        if rule is None:
            raise RecurringExpenseError("找不到這筆固定支出")
        rows = _occurrences()
        if any(str(row.get("recurringExpenseId")) == str(rule_id) and row.get("period") == period for row in rows):
            raise RecurringExpenseError("這個月份已經處理過了")
        row = {"id": portfolio.new_id("exo"), "ts": int(time.time()), **logic.parse_resolution(rule, period, status, payload)}
        rows.append(row); _write(OCCURRENCES_PATH, rows, lines=True)
    return {"occurrence": row}


def update_occurrence(occurrence_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    with _lock:
        rows = _occurrences()
        current = next((row for row in rows if str(row.get("id")) == str(occurrence_id)), None)
        if current is None:
            raise RecurringExpenseError("找不到這筆固定支出紀錄")
        rule = {"id": current.get("recurringExpenseId"), "name": current.get("itemName"), "category": current.get("category"), "merchant": current.get("merchant"), "currency": current.get("currency"), "startMonth": current.get("period"), "endMonth": current.get("period")}
        result = {"id": occurrence_id, "ts": int(time.time()), **logic.parse_resolution(rule, str(current.get("period")), "paid", payload)}
        for index, row in enumerate(rows):
            if str(row.get("id")) == str(occurrence_id):
                rows[index] = result; break
        _write(OCCURRENCES_PATH, rows, lines=True)
    return {"occurrence": result}


def delete_occurrence(occurrence_id: str) -> dict[str, Any]:
    with _lock:
        rows = _occurrences(); kept = [row for row in rows if str(row.get("id")) != str(occurrence_id)]
        if len(kept) == len(rows):
            raise RecurringExpenseError("找不到這筆固定支出紀錄")
        _write(OCCURRENCES_PATH, kept, lines=True)
    return {"ok": True, "removed": occurrence_id}


def replace_all(rules: list[dict[str, Any]], occurrences: list[dict[str, Any]]) -> None:
    with _lock:
        _write(RULES_PATH, [row for row in rules if isinstance(row, dict) and row.get("id")])
        _write(OCCURRENCES_PATH, [row for row in occurrences if isinstance(row, dict) and row.get("id")], lines=True)


def upsert_rule(row: dict[str, Any]) -> None:
    with _lock:
        rows = _rules()
        for index, current in enumerate(rows):
            if str(current.get("id")) == str(row.get("id")):
                rows[index] = row; break
        else: rows.append(row)
        _write(RULES_PATH, rows)


def upsert_occurrence(row: dict[str, Any]) -> None:
    with _lock:
        rows = _occurrences()
        for index, current in enumerate(rows):
            if str(current.get("id")) == str(row.get("id")):
                rows[index] = row; break
        else: rows.append(row)
        _write(OCCURRENCES_PATH, rows, lines=True)
