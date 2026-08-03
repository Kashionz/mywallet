"""換匯／轉帳流水帳：JSONL `data/fx_transfers.jsonl`。

持倉（現金）變更走 portfolio.mutate；紀錄本身可刪（不還原）或 update（反轉再套用）。
"""

from __future__ import annotations

import json
import threading
from pathlib import Path
from typing import Any

import fx_logic
import portfolio

BASE_DIR = Path(__file__).resolve().parent
DATA_PATH = BASE_DIR / "data" / "fx_transfers.jsonl"
_lock = threading.RLock()

FxError = fx_logic.FxError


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


def _rewrite_locked(rows: list[dict[str, Any]]) -> None:
    tmp = DATA_PATH.with_suffix(".jsonl.tmp")
    tmp.parent.mkdir(parents=True, exist_ok=True)
    with tmp.open("w", encoding="utf-8") as fh:
        for row in rows:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
    tmp.replace(DATA_PATH)


def _append_locked(row: dict[str, Any]) -> None:
    DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
    with DATA_PATH.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(row, ensure_ascii=False) + "\n")


def replace_all(rows: list[dict[str, Any]]) -> None:
    if not isinstance(rows, list):
        raise FxError("fxTransfers 必須是陣列")
    cleaned = [r for r in rows if isinstance(r, dict) and r.get("id")]
    with _lock:
        _rewrite_locked(cleaned)


def load(limit: int = 0) -> dict[str, Any]:
    with _lock:
        rows = _read_lines()
    rows.sort(key=lambda r: (str(r.get("date") or ""), float(r.get("ts") or 0)), reverse=True)
    if limit and limit > 0:
        rows = rows[:limit]
    return {
        "transfers": rows,
        "summary": {
            "count": len(rows),
            "fxCount": sum(1 for r in rows if r.get("isFx")),
            "transferCount": sum(1 for r in rows if not r.get("isFx")),
        },
    }


def preview(payload: dict[str, Any]) -> dict[str, Any]:
    return fx_logic.preview_from_data(portfolio.load(), payload)


def record(payload: dict[str, Any]) -> dict[str, Any]:
    fx_logic.parse(payload)
    error: list[str] = []
    box: list[dict[str, Any]] = []

    def apply(data: dict[str, Any]) -> None:
        try:
            box.append(fx_logic.apply_to_data(data, payload, new_id=portfolio.new_id))
        except fx_logic.FxError as exc:
            error.append(str(exc))

    portfolio.mutate(apply)
    if error:
        raise FxError(error[0])
    if not box:
        raise FxError("無法套用這筆換匯")
    row = box[0]["transfer"]
    with _lock:
        _append_locked(row)
    return box[0]


def update(transfer_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    fx_logic.parse(payload)
    with _lock:
        rows = _read_lines()
        existing = next((r for r in rows if str(r.get("id")) == str(transfer_id)), None)
        if existing is None:
            raise FxError("找不到這筆換匯紀錄")

    error: list[str] = []
    box: list[dict[str, Any]] = []

    def apply(data: dict[str, Any]) -> None:
        try:
            import copy

            draft = copy.deepcopy(data)
            outcome = fx_logic.replace_transfer(
                draft, existing, payload, new_id=portfolio.new_id
            )
            data["cash"] = draft.get("cash") or []
            if "stocks" in draft:
                data["stocks"] = draft["stocks"]
            box.append(outcome)
        except fx_logic.FxError as exc:
            error.append(str(exc))

    portfolio.mutate(apply)
    if error:
        raise FxError(error[0])
    if not box:
        raise FxError("無法更新這筆換匯")
    new_row = box[0]["transfer"]
    with _lock:
        rows = _read_lines()
        found = False
        for i, r in enumerate(rows):
            if str(r.get("id")) == str(transfer_id):
                rows[i] = new_row
                found = True
                break
        if not found:
            rows.append(new_row)
        _rewrite_locked(rows)
    return box[0]


def delete(transfer_id: str) -> dict[str, Any]:
    """只刪紀錄，現金不還原。"""
    with _lock:
        rows = _read_lines()
        keep = [r for r in rows if str(r.get("id")) != str(transfer_id)]
        if len(keep) == len(rows):
            raise FxError("找不到這筆換匯紀錄")
        _rewrite_locked(keep)
    return {"ok": True, "removed": transfer_id}
