"""本機 AI 分析歷史；只保存模型輸出，不保存送給模型的資產／消費資料。"""

from __future__ import annotations

import json
import threading
from datetime import datetime, timezone
from typing import Any

import portfolio

DATA_PATH = portfolio.resolve_data_dir() / "ai_analyses.json"
KEEP = 20
_lock = threading.RLock()


def _rows() -> list[dict[str, Any]]:
    if not DATA_PATH.exists():
        return []
    try:
        value = json.loads(DATA_PATH.read_text("utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    return [row for row in value if isinstance(row, dict)] if isinstance(value, list) else []


def load(limit: int = KEEP) -> dict[str, Any]:
    with _lock:
        rows = sorted(_rows(), key=lambda row: str(row.get("createdAt") or ""), reverse=True)
    safe_limit = max(1, min(int(limit or KEEP), KEEP))
    return {"analyses": rows[:safe_limit], "count": len(rows)}


def save(result: dict[str, Any]) -> dict[str, Any]:
    record = {
        **result,
        "id": portfolio.new_id("aia"),
        "createdAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }
    with _lock:
        rows = [record, *_rows()][:KEEP]
        DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
        tmp = DATA_PATH.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n", "utf-8")
        tmp.replace(DATA_PATH)
    return record
