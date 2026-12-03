"""資產淨值歷史。

以 JSONL 追加寫入，每行一筆快照。同一天可能有多筆（每次自動更新都會寫），
讀取時以「日期」去重、保留當天最後一筆，所以呈現出來就是每日收盤淨值。

只有在真的取得即時報價時才記錄 —— 以成本價估算的快照寫進歷史只會製造假平線。
"""

from __future__ import annotations

import json
import threading
import time
from datetime import date, datetime, timedelta
from typing import Any

import portfolio

DATA_PATH = portfolio.resolve_data_dir() / "history.jsonl"

# 超過這個行數就壓實成每日一筆，避免檔案無限成長
COMPACT_THRESHOLD = 2000

_lock = threading.RLock()

# 從 snapshot 的 `totals` 取哪些欄位留存。
#
# **加欄位是單向的：舊資料不會回頭補值。** 所以讀取端一律要把缺值當成
# 「那天沒有這個資訊」而不是 0 —— 把 liabilities 缺值當 0 會在走勢圖上畫出
# 一段「負債從無到有」的假斜坡，而那段期間其實只是還沒有這個欄位。
#
# 這裡改了就要同步 `cloud/app/agent_store.py` 的 `HISTORY_FIELDS`
# 與 `cloud/app/models.py` 的 `HistoryPoint` 欄位，否則推上雲端會被丟掉。
FIELDS = (
    "total",
    "stockMarketValue",
    "stockCostValue",
    "cashTwd",
    "unrealized",
    "netUnrealized",
    "dividends",
    # 負債與淨資產。`total` 本身**不含**負債（見 portfolio.compute），
    # netWorth = total − liabilities。
    "liabilities",
    "netWorth",
)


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
                    continue  # 壞行直接跳過，不要讓整個歷史掛掉
                if isinstance(row, dict) and row.get("date"):
                    rows.append(row)
    except OSError:
        return []
    return rows


def _dedupe(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """同一天保留最後一筆，並依日期排序。"""
    by_date: dict[str, dict[str, Any]] = {}
    for row in rows:
        by_date[str(row["date"])] = row
    return [by_date[k] for k in sorted(by_date)]


def _compact_locked(rows: list[dict[str, Any]]) -> None:
    tmp = DATA_PATH.with_suffix(".jsonl.tmp")
    with tmp.open("w", encoding="utf-8") as fh:
        for row in rows:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
    tmp.replace(DATA_PATH)


def record(snapshot: dict[str, Any]) -> dict[str, Any] | None:
    """從一份 snapshot 取出要留存的欄位並追加一行。

    回傳實際寫進去的那一列（沒寫就是 None），讓雲端 agent 可以直接推同一列 ——
    「什麼時候該記錄」這條規則只實作在這裡一次。在別的地方重判一次的話，本機
    的走勢圖與雲端的走勢圖遲早會不一樣，而且沒有東西會發現。
    """
    conn = snapshot.get("connection") or {}
    if not conn.get("activeProvider"):
        return None  # 沒有即時報價就不記錄

    totals = snapshot.get("totals") or {}
    if not totals.get("total"):
        return None

    row: dict[str, Any] = {
        "date": date.today().isoformat(),
        "ts": round(time.time()),
        "source": conn.get("activeProvider"),
    }
    for key in FIELDS:
        value = totals.get(key)
        row[key] = round(float(value), 2) if isinstance(value, (int, float)) else None

    with _lock:
        DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
        try:
            with DATA_PATH.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(row, ensure_ascii=False) + "\n")
        except OSError:
            return None

        # 先用快速位元組換行計數檢查是否超過門檻，避免每次追加都整檔 json.loads 2000 列
        try:
            line_count = DATA_PATH.read_bytes().count(b"\n")
        except OSError:
            line_count = 0
        if line_count > COMPACT_THRESHOLD:
            rows = _read_lines()
            if len(rows) > COMPACT_THRESHOLD:
                _compact_locked(_dedupe(rows))

    return row


def load(days: int | None = None) -> dict[str, Any]:
    """回傳每日一筆的歷史，days=None 代表全部。"""
    with _lock:
        rows = _dedupe(_read_lines())

    if days and days > 0:
        cutoff = (datetime.now() - timedelta(days=days)).date().isoformat()
        rows = [r for r in rows if str(r["date"]) >= cutoff]

    first = rows[0] if rows else None
    last = rows[-1] if rows else None
    change = None
    change_pct = None
    if first and last and isinstance(first.get("total"), (int, float)):
        base = float(first["total"])
        change = round(float(last["total"]) - base, 2)
        change_pct = round(change / base * 100, 2) if base else 0.0

    return {
        "points": rows,
        "count": len(rows),
        "firstDate": first["date"] if first else None,
        "lastDate": last["date"] if last else None,
        "change": change,
        "changePct": change_pct,
    }
