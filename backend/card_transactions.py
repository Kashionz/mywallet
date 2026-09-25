"""信用卡刷卡明細的本機存檔（`<data>/card_transactions.json`）。

只給畫面看：**不改任何持倉、現金、負債**，也不上雲（不在 `cloud_agent.ENVELOPE_KEYS`）。
每次向銀行查詢成功就以那家卡片 key 為單位**整份替換**（明細本來就涵蓋近一年；
合併的話未入帳那筆入帳後商店名稱會變，會留下一筆永遠不消失的重複）。

形狀：`{key: {source, fetchedAt, partial, items: [...], imported: {txId: expenseId}}}`，
items 見 `esun_logic.card_transactions`。

**匯入到收支**（`import_payloads`／`mark_imported`）：只匯入**已入帳、金額為正**的列 ——
未入帳那筆入帳後商店名稱會變、id 跟著變，先匯入的話入帳後會再出現一筆可匯入的；退款
在收支沒有對應的形狀（消費金額必須 > 0）。`imported` 記「哪一筆交易變成了哪一筆消費」，
整份替換明細時保留；那筆消費被刪掉之後，交易就又可以匯入。消費紀錄不扣現金、不改負債，
所以匯入不會動到任何餘額。
"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Any

import portfolio

DATA_PATH = portfolio.resolve_data_dir() / "card_transactions.json"
_lock = threading.RLock()


def load() -> dict[str, Any]:
    with _lock:
        try:
            data = json.loads(DATA_PATH.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        return data if isinstance(data, dict) else {}


def save_snapshot(source: str, by_key: dict[str, Any], fetched_at: float | None = None) -> None:
    """`by_key`：connector 快照的 `cardTransactions`。空的就什麼都不動（保留上次的）。"""
    if not by_key:
        return
    with _lock:
        data = load()
        for key, entry in by_key.items():
            if not isinstance(entry, dict) or not isinstance(entry.get("items"), list):
                continue
            prev = data.get(str(key)) if isinstance(data.get(str(key)), dict) else {}
            data[str(key)] = {
                "source": source,
                "fetchedAt": fetched_at or time.time(),
                "partial": bool(entry.get("partial")),
                # 未入帳的來源：unbilled（銀行的未入帳明細）／realtime（授權紀錄反推）
                "unpostedFeed": entry.get("unpostedFeed"),
                "items": entry["items"],
                # 匯入紀錄跨查詢保留：明細整份換新，但「已匯入」不能忘
                "imported": dict(prev.get("imported") or {}),
            }
        _write_locked(data)


def _write_locked(data: dict[str, Any]) -> None:
    DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = DATA_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    tmp.replace(DATA_PATH)


def for_key(key: str) -> dict[str, Any] | None:
    entry = load().get(key)
    return entry if isinstance(entry, dict) else None


def mark_imported(key: str, mapping: dict[str, str]) -> None:
    if not mapping:
        return
    with _lock:
        data = load()
        entry = data.get(key)
        if not isinstance(entry, dict):
            return
        imported = dict(entry.get("imported") or {})
        imported.update(mapping)
        entry["imported"] = imported
        _write_locked(data)


def importable(item: dict[str, Any]) -> str | None:
    """不能匯入的原因；可以匯入回 None。"""
    if item.get("status") != "posted":
        return "未入帳，入帳後再匯入"
    amount = item.get("amount")
    if not isinstance(amount, (int, float)) or isinstance(amount, bool) or amount <= 0:
        return "退款不匯入"
    return None


def annotate(entry: dict[str, Any] | None, expense_rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """每一列加上 `imported`（匯入的那筆消費還在）、`blocked`（不能匯入的原因）、
    `possibleDuplicate`（收支已經有同日、同幣別、同金額的消費，可能是手動記過了）。"""
    if not entry:
        return []
    live = {str(r.get("id")) for r in expense_rows}
    imported_ids = {tx for tx, exp in (entry.get("imported") or {}).items() if str(exp) in live}
    imported_exp = {str(exp) for tx, exp in (entry.get("imported") or {}).items() if tx in imported_ids}
    same: dict[tuple[str, str, float], int] = {}
    for r in expense_rows:
        if str(r.get("id")) in imported_exp:
            continue
        try:
            k = (str(r.get("date")), str(r.get("currency") or "TWD").upper(), round(float(r.get("amount") or 0), 2))
        except (TypeError, ValueError):
            continue
        same[k] = same.get(k, 0) + 1
    out = []
    for item in entry.get("items") or []:
        k = (str(item.get("date")), str(item.get("currency") or "TWD").upper(), round(float(item.get("amount") or 0), 2))
        out.append(
            {
                **item,
                "imported": item.get("id") in imported_ids,
                "blocked": importable(item),
                "possibleDuplicate": item.get("id") not in imported_ids and same.get(k, 0) > 0,
            }
        )
    return out


def import_payloads(items: list[dict[str, Any]], ids: list[str], category: str, source_label: str) -> list[tuple[str, dict[str, Any]]]:
    """選中的列 → `(txId, 消費 payload)`。已匯入、不能匯入的略過（前端也擋，這裡再擋一次）。"""
    wanted = set(ids)
    out: list[tuple[str, dict[str, Any]]] = []
    for item in items:
        if item.get("id") not in wanted or item.get("imported") or importable(item):
            continue
        note = f"{source_label}刷卡匯入"
        if item.get("card"):
            note += f"（…{item['card']}）"
        if item.get("foreignCurrency") and item.get("foreignAmount") is not None:
            note += f"；原幣 {item['foreignCurrency']} {item['foreignAmount']:,.2f}"
        out.append(
            (
                str(item["id"]),
                {
                    "date": item["date"],
                    "title": item.get("merchant") or "刷卡消費",
                    "merchant": item.get("merchant") or "",
                    "category": category or "其他",
                    "currency": item.get("currency") or "TWD",
                    "amount": item["amount"],
                    "note": note,
                },
            )
        )
    return out


def _reset_for_tests(root: Path) -> None:
    global DATA_PATH
    DATA_PATH = root / "card_transactions.json"
