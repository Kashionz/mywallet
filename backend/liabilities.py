"""還款流水帳：JSONL `data/repayments.jsonl`。

負債與現金的變更走 `portfolio.mutate()`（同一把鎖、同一次寫入）；紀錄本身
可刪（**不還原**）或 update（反轉再套用）。

`cloud.enabled = true` 時本機不是真實來源 —— `main.py` 會先 proxy 到雲端，
成功後由 agent 把雲端資料寫回這裡當快取（`replace_all`）。
"""

from __future__ import annotations

import copy
import json
import threading
from pathlib import Path
from typing import Any

import liability_logic
import portfolio

BASE_DIR = Path(__file__).resolve().parent
DATA_PATH = BASE_DIR / "data" / "repayments.jsonl"
_lock = threading.RLock()

LiabilityError = liability_logic.LiabilityError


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


def _rewrite_locked(data: list[dict[str, Any]]) -> None:
    tmp = DATA_PATH.with_suffix(".jsonl.tmp")
    tmp.parent.mkdir(parents=True, exist_ok=True)
    with tmp.open("w", encoding="utf-8") as fh:
        for row in data:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
    tmp.replace(DATA_PATH)


def _append_locked(row: dict[str, Any]) -> None:
    DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
    with DATA_PATH.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(row, ensure_ascii=False) + "\n")


def replace_all(data: list[dict[str, Any]]) -> None:
    """整批換掉（agent 從雲端拉回來時用）。"""
    if not isinstance(data, list):
        raise LiabilityError("repayments 必須是陣列")
    cleaned = [r for r in data if isinstance(r, dict) and r.get("id")]
    with _lock:
        _rewrite_locked(cleaned)


def rows() -> list[dict[str, Any]]:
    """只取列，給 snapshot 掛 `due` 用。"""
    with _lock:
        return _read_lines()


def load(limit: int = 0) -> dict[str, Any]:
    data = rows()
    data.sort(key=lambda r: (str(r.get("date") or ""), float(r.get("ts") or 0)), reverse=True)
    total = len(data)
    if limit and limit > 0:
        data = data[:limit]
    return {"repayments": data, "summary": {"count": total}}


def preview(payload: dict[str, Any]) -> dict[str, Any]:
    return liability_logic.preview_from_data(portfolio.load(), payload)


def record(payload: dict[str, Any]) -> dict[str, Any]:
    liability_logic.parse(payload)
    error: list[str] = []
    box: list[dict[str, Any]] = []

    def apply(data: dict[str, Any]) -> None:
        try:
            box.append(liability_logic.apply_to_data(data, payload, new_id=portfolio.new_id))
        except LiabilityError as exc:
            error.append(str(exc))

    portfolio.mutate(apply)
    if error:
        raise LiabilityError(error[0])
    if not box:
        raise LiabilityError("無法套用這筆還款")
    with _lock:
        _append_locked(box[0]["repayment"])
    return box[0]


def update(repayment_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    liability_logic.parse(payload)
    with _lock:
        existing = next(
            (r for r in _read_lines() if str(r.get("id")) == str(repayment_id)), None
        )
    if existing is None:
        raise LiabilityError("找不到這筆還款紀錄")

    error: list[str] = []
    box: list[dict[str, Any]] = []

    def apply(data: dict[str, Any]) -> None:
        try:
            # 先在副本上跑完反轉＋套用，成功了才寫回 data —— 中途失敗時
            # data 一個欄位都沒被改過
            draft = copy.deepcopy(data)
            outcome = liability_logic.replace_repayment(
                draft, existing, payload, new_id=portfolio.new_id
            )
            data["cash"] = draft.get("cash") or []
            data["liabilities"] = draft.get("liabilities") or []
            box.append(outcome)
        except LiabilityError as exc:
            error.append(str(exc))

    portfolio.mutate(apply)
    if error:
        raise LiabilityError(error[0])
    if not box:
        raise LiabilityError("無法更新這筆還款")

    new_row = box[0]["repayment"]
    with _lock:
        current = _read_lines()
        found = False
        for i, r in enumerate(current):
            if str(r.get("id")) == str(repayment_id):
                current[i] = new_row
                found = True
                break
        if not found:
            current.append(new_row)
        _rewrite_locked(current)
    return box[0]


def delete(repayment_id: str) -> dict[str, Any]:
    """只刪紀錄，現金與負債餘額**不還原**。

    紀錄寫下之後餘額可能已被手動改過、負債可能已刪除，「反向套用」在那些情況
    下不是失敗就是安靜地寫錯數字。寧可讓使用者自己去負債頁改一行。
    """
    with _lock:
        current = _read_lines()
        keep = [r for r in current if str(r.get("id")) != str(repayment_id)]
        if len(keep) == len(current):
            raise LiabilityError("找不到這筆還款紀錄")
        _rewrite_locked(keep)
    return {"ok": True, "removed": repayment_id}
