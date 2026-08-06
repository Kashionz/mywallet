"""已領股息流水帳：JSONL + portfolio.mutate；cloud.enabled 時 proxy。"""

from __future__ import annotations

import json
import threading
from typing import Any

import portfolio
import dividend_logic
from dividend_logic import DividendError  # re-export

DATA_PATH = portfolio.resolve_data_dir() / "dividends.jsonl"

_lock = threading.RLock()

__all__ = [
    "DividendError",
    "DATA_PATH",
    "preview",
    "record",
    "delete",
    "load",
    "replace_all",
    "append_row",
]


def _read_lines() -> list[dict[str, Any]]:
    if not DATA_PATH.exists():
        return []
    rows: list[dict[str, Any]] = []
    try:
        with DATA_PATH.open("r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if isinstance(row, dict) and row.get("id"):
                    rows.append(row)
    except OSError:
        return []
    return rows


def _append_locked(row: dict[str, Any]) -> None:
    DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
    with DATA_PATH.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(row, ensure_ascii=False) + "\n")


def _rewrite_locked(rows: list[dict[str, Any]]) -> None:
    tmp = DATA_PATH.with_suffix(".jsonl.tmp")
    tmp.parent.mkdir(parents=True, exist_ok=True)
    with tmp.open("w", encoding="utf-8") as fh:
        for row in rows:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
    tmp.replace(DATA_PATH)


def replace_all(rows: list[dict[str, Any]]) -> None:
    if not isinstance(rows, list):
        raise DividendError("dividends 必須是陣列")
    cleaned = [r for r in rows if isinstance(r, dict) and r.get("id")]
    with _lock:
        _rewrite_locked(cleaned)


def append_row(row: dict[str, Any]) -> None:
    """已算好的流水列寫入（claim 路徑用，不重複 apply）。"""
    if not isinstance(row, dict) or not row.get("id"):
        raise DividendError("股息紀錄不完整")
    with _lock:
        _append_locked(row)


def load(limit: int = 0, symbol: str = "") -> dict[str, Any]:
    rows = _read_lines()
    if symbol:
        sym = symbol.strip()
        rows = [r for r in rows if str(r.get("symbol") or "") == sym]
    rows.sort(key=lambda r: (str(r.get("date") or ""), float(r.get("ts") or 0)), reverse=True)
    summary = dividend_logic.summarize(rows)
    if limit and limit > 0:
        rows = rows[:limit]
    return {"dividends": rows, "summary": summary}


def preview(payload: dict[str, Any]) -> dict[str, Any]:
    return dividend_logic.preview_from_data(portfolio.load(), payload)


def record(payload: dict[str, Any]) -> dict[str, Any]:
    dividend_logic.parse(payload)
    error: list[str] = []
    box: list[dict[str, Any]] = []

    def apply(data: dict[str, Any]) -> None:
        try:
            box.append(
                dividend_logic.apply_to_data(data, payload, new_id=portfolio.new_id)
            )
        except dividend_logic.DividendError as exc:
            error.append(str(exc))

    portfolio.mutate(apply)
    if error:
        raise DividendError(error[0])
    if not box:
        raise DividendError("無法套用這筆股息")

    row = box[0]["dividend"]
    with _lock:
        _append_locked(row)
    return {"dividend": row}


def delete(dividend_id: str) -> dict[str, Any]:
    """只刪流水，不還原現金與 stock.dividends。"""
    with _lock:
        rows = _read_lines()
        kept = [r for r in rows if str(r.get("id")) != str(dividend_id)]
        if len(kept) == len(rows):
            raise DividendError("找不到這筆股息紀錄")
        _rewrite_locked(kept)
    return {"ok": True}
