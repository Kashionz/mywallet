"""固定收入本機 adapter；獨立於 portfolio 與現金帳戶。"""

from __future__ import annotations

import json
import threading
import time
from datetime import date
from typing import Any

import income_logic
import portfolio
from income_logic import IncomeError

RULES_PATH = portfolio.resolve_data_dir() / "recurring_incomes.json"
OCCURRENCES_PATH = portfolio.resolve_data_dir() / "income_occurrences.jsonl"
_lock = threading.RLock()


def _read_rules() -> list[dict[str, Any]]:
    if not RULES_PATH.exists():
        return []
    try:
        rows = json.loads(RULES_PATH.read_text("utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    return [row for row in rows if isinstance(row, dict) and row.get("id")] if isinstance(rows, list) else []


def _read_occurrences() -> list[dict[str, Any]]:
    if not OCCURRENCES_PATH.exists():
        return []
    rows: list[dict[str, Any]] = []
    try:
        for line in OCCURRENCES_PATH.read_text("utf-8").splitlines():
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(row, dict) and row.get("id"):
                rows.append(row)
    except OSError:
        pass
    return rows


def _write_rules(rows: list[dict[str, Any]]) -> None:
    RULES_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = RULES_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n", "utf-8")
    tmp.replace(RULES_PATH)


def _write_occurrences(rows: list[dict[str, Any]]) -> None:
    OCCURRENCES_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = OCCURRENCES_PATH.with_suffix(".jsonl.tmp")
    tmp.write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows), "utf-8")
    tmp.replace(OCCURRENCES_PATH)


def load(year: int = 0, query: str = "", today: date | None = None) -> dict[str, Any]:
    with _lock:
        rules = _read_rules()
        all_occurrences = _read_occurrences()
    occurrences = income_logic.filter_occurrences(all_occurrences, year=year, query=query)
    return {
        "rules": sorted(rules, key=lambda row: (not row.get("active", True), str(row.get("name") or "").casefold())),
        "occurrences": occurrences,
        "due": income_logic.due_items(rules, all_occurrences, today),
        "summary": income_logic.summarize(occurrences),
        "categories": list(income_logic.DEFAULT_CATEGORIES),
    }


def create_rule(payload: dict[str, Any]) -> dict[str, Any]:
    row = {"id": portfolio.new_id("rin"), "ts": int(time.time()), **income_logic.parse_rule(payload)}
    with _lock:
        rules = _read_rules()
        rules.append(row)
        _write_rules(rules)
    return {"rule": row}


def update_rule(rule_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    parsed = income_logic.parse_rule(payload)
    with _lock:
        rules = _read_rules()
        for index, row in enumerate(rules):
            if str(row.get("id")) == str(rule_id):
                result = {"id": rule_id, "ts": int(time.time()), **parsed}
                rules[index] = result
                _write_rules(rules)
                return {"rule": result}
    raise IncomeError("找不到這筆固定收入")


def archive_rule(rule_id: str) -> dict[str, Any]:
    with _lock:
        rules = _read_rules()
        for index, row in enumerate(rules):
            if str(row.get("id")) == str(rule_id):
                current = date.today().strftime("%Y-%m")
                end = str(row.get("endMonth") or "")
                result = {
                    **row,
                    "active": False,
                    "endMonth": min(end, current) if end else current,
                    "ts": int(time.time()),
                }
                rules[index] = result
                _write_rules(rules)
                return {"rule": result}
    raise IncomeError("找不到這筆固定收入")


def resolve_period(rule_id: str, period: str, status: str, payload: dict[str, Any]) -> dict[str, Any]:
    with _lock:
        rule = next((row for row in _read_rules() if str(row.get("id")) == str(rule_id)), None)
        if rule is None:
            raise IncomeError("找不到這筆固定收入")
        rows = _read_occurrences()
        if any(str(row.get("recurringIncomeId")) == str(rule_id) and row.get("period") == period for row in rows):
            raise IncomeError("這個月份已經處理過了")
        row = {
            "id": portfolio.new_id("inc"),
            "ts": int(time.time()),
            **income_logic.parse_resolution(rule, period, status, payload),
        }
        rows.append(row)
        _write_occurrences(rows)
    return {"occurrence": row}


def update_occurrence(occurrence_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    with _lock:
        rows = _read_occurrences()
        current = next((row for row in rows if str(row.get("id")) == str(occurrence_id)), None)
        if current is None:
            raise IncomeError("找不到這筆收入紀錄")
        # 編輯實際金額／日期不能把歷史快照換成規則目前的新名稱或分類。
        rule = {
            "id": current.get("recurringIncomeId"),
            "name": current.get("sourceName"),
            "category": current.get("category"),
            "currency": current.get("currency"),
            "startMonth": current.get("period"),
            "endMonth": current.get("period"),
        }
        parsed = income_logic.parse_resolution(rule, str(current.get("period")), "received", payload)
        result = {"id": occurrence_id, "ts": int(time.time()), **parsed}
        for index, row in enumerate(rows):
            if str(row.get("id")) == str(occurrence_id):
                rows[index] = result
                break
        _write_occurrences(rows)
    return {"occurrence": result}


def delete_occurrence(occurrence_id: str) -> dict[str, Any]:
    with _lock:
        rows = _read_occurrences()
        kept = [row for row in rows if str(row.get("id")) != str(occurrence_id)]
        if len(kept) == len(rows):
            raise IncomeError("找不到這筆收入紀錄")
        _write_occurrences(kept)
    return {"ok": True, "removed": occurrence_id}


def replace_all(rules: list[dict[str, Any]], occurrences: list[dict[str, Any]]) -> None:
    if not isinstance(rules, list) or not isinstance(occurrences, list):
        raise IncomeError("固定收入同步資料格式不正確")
    with _lock:
        _write_rules([row for row in rules if isinstance(row, dict) and row.get("id")])
        _write_occurrences([row for row in occurrences if isinstance(row, dict) and row.get("id")])


def upsert_rule(row: dict[str, Any]) -> None:
    with _lock:
        rows = _read_rules()
        for index, current in enumerate(rows):
            if str(current.get("id")) == str(row.get("id")):
                rows[index] = row
                break
        else:
            rows.append(row)
        _write_rules(rows)


def upsert_occurrence(row: dict[str, Any]) -> None:
    with _lock:
        rows = _read_occurrences()
        for index, current in enumerate(rows):
            if str(current.get("id")) == str(row.get("id")):
                rows[index] = row
                break
        else:
            rows.append(row)
        _write_occurrences(rows)
