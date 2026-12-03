"""雲端各 store 共用的基礎轉換與時間工具。

集中在這裡取代散落於各 *_store.py 的重複 `_f` / `_aware` / `_new_id`。
"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Any

import portfolio

TAIPEI = timezone(timedelta(hours=8))


def to_float(value: Any, default: float = 0.0) -> float:
    """Numeric(18, 4) 在 Postgres 回 Decimal、SQLite 回 float，統一收斂為 float。"""
    if value is None:
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def ensure_utc(dt: datetime | None) -> datetime | None:
    """SQLite 讀出的 DateTime 為 naive，Postgres 為 aware；寫入一律 UTC，naive 補 UTC。"""
    if dt is None:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def to_epoch(dt: datetime | None) -> int:
    aware = ensure_utc(dt)
    return int(aware.timestamp()) if aware else 0


def taipei_today() -> date:
    return datetime.now(TAIPEI).date()


def new_id(prefix: str) -> str:
    return portfolio.new_id(prefix)
