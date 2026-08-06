"""股息待領佇列：JSONL + claim 時 portfolio.mutate 與 dividends 流水。

cloud.enabled 時由 router proxy；本模組只負責本機路徑。
"""

from __future__ import annotations

import json
import threading
from typing import Any

import dividend_logic
import dividends
import portfolio
from dividend_logic import DividendError  # re-export

DATA_PATH = portfolio.resolve_data_dir() / "dividend_rewards.jsonl"

_lock = threading.RLock()

__all__ = [
    "DividendError",
    "DATA_PATH",
    "load",
    "create",
    "discard",
    "claim",
    "replace_all",
    "get",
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
        raise DividendError("dividendRewards 必須是陣列")
    cleaned = [r for r in rows if isinstance(r, dict) and r.get("id")]
    with _lock:
        _rewrite_locked(cleaned)


def load() -> dict[str, Any]:
    with _lock:
        rows = _read_lines()
    rows.sort(key=lambda r: float(r.get("ts") or 0), reverse=True)
    summary = dividend_logic.summarize(rows)
    return {"rewards": rows, "summary": summary}


def get(reward_id: str) -> dict[str, Any] | None:
    rid = str(reward_id)
    with _lock:
        for row in _read_lines():
            if str(row.get("id")) == rid:
                return row
    return None


def create(payload: dict[str, Any]) -> dict[str, Any]:
    """新增待領；不動 portfolio。"""
    reward = dividend_logic.build_reward_from_data(
        portfolio.load(), payload, new_id=portfolio.new_id
    )
    with _lock:
        _append_locked(reward)
    return {"reward": reward}


def discard(reward_id: str) -> dict[str, Any]:
    """只從佇列移除。"""
    with _lock:
        rows = _read_lines()
        kept = [r for r in rows if str(r.get("id")) != str(reward_id)]
        if len(kept) == len(rows):
            raise DividendError("找不到這筆待領")
        _rewrite_locked(kept)
    return {"ok": True, "removed": reward_id}


def claim(reward_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    """領取：apply 入帳 + 寫 Dividend 流水 + 刪待領。"""
    cash_id = str((payload or {}).get("cashId") or "").strip()
    if not cash_id:
        raise DividendError("請指定入帳的台幣現金帳戶")

    with _lock:
        rows = _read_lines()
        reward = next((r for r in rows if str(r.get("id")) == str(reward_id)), None)
        if reward is None:
            raise DividendError("找不到這筆待領")

    apply_body = dividend_logic.claim_payload_from_reward(reward, cash_id)
    dividend_logic.parse(apply_body)

    error: list[str] = []
    box: list[dict[str, Any]] = []

    def apply(data: dict[str, Any]) -> None:
        try:
            box.append(
                dividend_logic.apply_to_data(data, apply_body, new_id=portfolio.new_id)
            )
        except dividend_logic.DividendError as exc:
            error.append(str(exc))

    portfolio.mutate(apply)
    if error:
        raise DividendError(error[0])
    if not box:
        raise DividendError("無法領取這筆股息")

    row = box[0]["dividend"]
    dividends.append_row(row)
    with _lock:
        rows = _read_lines()
        kept = [r for r in rows if str(r.get("id")) != str(reward_id)]
        _rewrite_locked(kept)

    return {"dividend": row, "rewardId": reward_id}
