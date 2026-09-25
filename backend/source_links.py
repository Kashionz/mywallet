"""現金帳戶與外部來源的綁定表（本機 sidecar）。

「這一列現金對應永豐交割戶」這件事**不放在 cash 列本身**，而是放在
`<data>/source_links.json`。理由：

1. cash 列的欄位清單在十幾個地方逐欄寫死（`normalize_cash`、雲端 CashAccount、
   `_ADDED_COLUMNS`、write_store、agent_store、cloud_migrate…），加一個欄位漏掉
   任一處，agent 每 30 秒 pull 一次就會把它洗掉。sidecar 不上雲，沒有這個問題。
2. `PUT /api/cash/{id}` 是整列 normalize 替換，欄位放在 cash 列上會被手動編輯洗掉。

代價是 cash 被刪時要記得順手 `unlink()`（`routers/cash.py`），刪在遠端的則在
下一次 plan 以 `link-missing` 呈現。

綁定的三個狀態：
- `pending`：apply 已寫入綁定、雲端寫入尚未回應。當機殘留超過 STALE_PENDING 秒才丟。
- `unknown`：雲端寫入回 502／逾時，**不知道有沒有寫進去**。不能回滾（回滾會讓
  已建立的新列變孤兒，下次再「新增一列」就重複計算），等下一次 pull 看到那列
  cash 才轉 active。
- `active`：正常。

另有 `cash_sync_log.jsonl`：每次套用的 before／after。雲端模式下 `data/backups`
只涵蓋約 10 分鐘，這份紀錄才是手動還原的依據。
"""

from __future__ import annotations

import json
import secrets
import threading
import time
from pathlib import Path
from typing import Any

import portfolio

DATA_PATH = portfolio.resolve_data_dir() / "source_links.json"
LOG_PATH = portfolio.resolve_data_dir() / "cash_sync_log.jsonl"
LOG_COMPACT_THRESHOLD = 2000
LOG_KEEP = 1500
STALE_PENDING_SECONDS = 600

_lock = threading.RLock()

STATES = ("pending", "unknown", "active")


def _empty() -> dict[str, Any]:
    return {
        "version": 1,
        "salt": secrets.token_hex(16),
        "cash": {},
        "liabilities": {},
        "sameAccount": [],
        "ignored": [],
        # 集保券商代號 brokerNo → mywallet 券商代碼（使用者確認過的），給庫存對帳用
        "brokerMap": {},
    }


def load() -> dict[str, Any]:
    with _lock:
        if not DATA_PATH.exists():
            return _empty()
        try:
            data = json.loads(DATA_PATH.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            return _empty()
    if not isinstance(data, dict):
        return _empty()
    base = _empty()
    base["salt"] = str(data.get("salt") or base["salt"])
    base["cash"] = {
        str(k): v for k, v in (data.get("cash") or {}).items() if isinstance(v, dict)
    }
    base["liabilities"] = {
        str(k): v for k, v in (data.get("liabilities") or {}).items() if isinstance(v, dict)
    }
    base["sameAccount"] = [x for x in (data.get("sameAccount") or []) if isinstance(x, list)]
    base["ignored"] = [str(x) for x in (data.get("ignored") or [])]
    base["brokerMap"] = {
        str(k): str(v) for k, v in (data.get("brokerMap") or {}).items() if isinstance(v, str)
    }
    return base


def save(data: dict[str, Any]) -> dict[str, Any]:
    with _lock:
        DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
        tmp = DATA_PATH.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(DATA_PATH)
    return data


def salt() -> str:
    with _lock:
        data = load()
        if not DATA_PATH.exists():
            save(data)  # 第一次就把 salt 落地，之後才會穩定
        return data["salt"]


# --------------------------------------------------------------------------
# 綁定
# --------------------------------------------------------------------------


KINDS = ("cash", "liabilities")


def links_for(source: str, kind: str = "cash") -> dict[str, dict[str, Any]]:
    """`rowId → link`，只取這個來源的。`kind`：cash（現金列）或 liabilities（負債列）。"""
    return {cid: ln for cid, ln in load()[kind].items() if ln.get("source") == source}


def bound_elsewhere(source: str, kind: str = "cash") -> set[str]:
    """已綁到**其他來源**的 rowId。一列只能綁一個來源，比對與套用都要排除它們。"""
    return {cid for cid, ln in load()[kind].items() if ln.get("source") != source}


def bind(
    cash_id: str,
    source: str,
    key: str,
    label: str,
    *,
    state: str = "pending",
    kind: str = "cash",
) -> None:
    """一個 key 只能綁一列，一列也只能綁一個 key —— 違反就 raise。"""
    if state not in STATES:
        raise ValueError(f"未知的綁定狀態 {state}")
    if kind not in KINDS:
        raise ValueError(f"未知的綁定種類 {kind}")
    with _lock:
        data = load()
        for other_id, ln in data[kind].items():
            if other_id == cash_id:
                continue
            if ln.get("source") == source and ln.get("key") == key:
                raise ValueError(f"{label} 已綁定到另一個現金帳戶")
        prev = data[kind].get(cash_id) or {}
        if prev and (prev.get("source") != source or prev.get("key") != key):
            raise ValueError("這一列已綁定到別的來源")
        data[kind][cash_id] = {
            "source": source,
            "key": key,
            "label": label,
            "state": state,
            "linkedAt": prev.get("linkedAt") or time.time(),
            "lastSyncedAt": prev.get("lastSyncedAt"),
            "lastAppliedAmount": prev.get("lastAppliedAmount"),
            "lastAppliedAt": prev.get("lastAppliedAt"),
        }
        save(data)


def set_state(cash_ids: list[str], state: str, kind: str = "cash") -> None:
    if state not in STATES:
        raise ValueError(f"未知的綁定狀態 {state}")
    with _lock:
        data = load()
        for cid in cash_ids:
            if cid in data[kind]:
                data[kind][cid]["state"] = state
        save(data)


def activate(applied: dict[str, float], kind: str = "cash") -> None:
    """套用成功：`rowId → 寫入的金額`。"""
    now = time.time()
    with _lock:
        data = load()
        for cid, amount in applied.items():
            ln = data[kind].get(cid)
            if not ln:
                continue
            ln["state"] = "active"
            ln["lastSyncedAt"] = now
            ln["lastAppliedAmount"] = float(amount)
            ln["lastAppliedAt"] = now
        save(data)


CARD_META_FIELDS = ("paymentDueDate", "unpostedAmount", "unpostedAsOf", "statementClosingDate")


def note_card_meta(meta: dict[str, dict[str, Any]], kind: str = "liabilities") -> None:
    """記下銀行回報的卡片資訊（`rowId → {paymentDueDate, unpostedAmount, unpostedAsOf}`）：
    本期繳款截止日給待繳提示用、下期未入帳給畫面看。**不改負債列**，不上雲。
    值是 None 的欄位不覆蓋（這次沒抓到，保留上次的）。"""
    with _lock:
        data = load()
        changed = False
        for rid, fields in meta.items():
            ln = data[kind].get(rid)
            if ln is None:
                continue
            for k in CARD_META_FIELDS:
                v = fields.get(k)
                if v is not None and ln.get(k) != v:
                    ln[k] = v
                    changed = True
        if changed:
            save(data)


def note_due_dates(due: dict[str, str], kind: str = "liabilities") -> None:
    note_card_meta({rid: {"paymentDueDate": day} for rid, day in due.items() if day}, kind)


def due_dates(kind: str = "liabilities") -> dict[str, str]:
    return {rid: str(ln["paymentDueDate"]) for rid, ln in load()[kind].items() if ln.get("paymentDueDate")}


def card_meta(kind: str = "liabilities") -> dict[str, dict[str, Any]]:
    """`rowId → {source, key, paymentDueDate?, unpostedAmount?, unpostedAsOf?}`（有綁定的才有）。"""
    return {
        rid: {"source": ln.get("source"), "key": ln.get("key"), **{k: ln.get(k) for k in CARD_META_FIELDS if ln.get(k) is not None}}
        for rid, ln in load()[kind].items()
    }


def touch_synced(cash_ids: list[str], kind: str = "cash") -> None:
    """比對過、數字一致：只更新時間，不動金額。"""
    now = time.time()
    with _lock:
        data = load()
        for cid in cash_ids:
            if cid in data[kind]:
                data[kind][cid]["lastSyncedAt"] = now
        save(data)


def drop(cash_ids: list[str], kind: str = "cash") -> None:
    """回滾：只有**確定**雲端沒寫入（409／400）才能用。502 要走 set_state('unknown')。"""
    with _lock:
        data = load()
        for cid in cash_ids:
            data[kind].pop(cid, None)
        save(data)


def unlink(cash_id: str, kind: str = "cash") -> bool:
    with _lock:
        data = load()
        if cash_id not in data[kind]:
            return False
        data[kind].pop(cash_id)
        save(data)
        return True


def set_ignored(key: str, ignored: bool) -> None:
    with _lock:
        data = load()
        keys = [k for k in data["ignored"] if k != key]
        if ignored:
            keys.append(key)
        data["ignored"] = keys
        save(data)


def broker_map() -> dict[str, str]:
    return dict(load()["brokerMap"])


def set_broker_map(mapping: dict[str, str]) -> dict[str, str]:
    """整份覆寫（空字串 = 取消對應）。只是對照表，不碰任何資產。"""
    with _lock:
        data = load()
        data["brokerMap"] = {str(k): str(v) for k, v in mapping.items() if str(k)}
        save(data)
        return dict(data["brokerMap"])


def reconcile(existing_cash_ids: set[str], kind: str = "cash") -> dict[str, dict[str, Any]]:
    """對帳未完成的綁定。回傳整份 cash 綁定表。

    - `pending`／`unknown` 而那列 cash 已經存在 → `active`（雲端寫入其實成功了）。
    - `pending` 超過 STALE_PENDING 秒仍不存在 → 當機殘留，丟掉。
    - `unknown` 一律留著等 pull，只能由使用者解除。
    - `active` 但 cash 不在 → 留著，plan 會標 `link-missing`。
    """
    now = time.time()
    with _lock:
        data = load()
        changed = False
        for cid, ln in list(data[kind].items()):
            state = ln.get("state") or "active"
            if state == "active":
                continue
            if cid in existing_cash_ids:
                ln["state"] = "active"
                changed = True
            elif state == "pending" and now - float(ln.get("linkedAt") or 0) > STALE_PENDING_SECONDS:
                data[kind].pop(cid)
                changed = True
        if changed:
            save(data)
        return data[kind]


def summary(kind: str = "cash") -> dict[str, dict[str, Any]]:
    """給 snapshot 掛 `cashLinks`／`liabilityLinks` 用：`rowId → {source, label, state, lastSyncedAt}`。

    不進 `cloud_agent.ENVELOPE_KEYS`，所以不會上雲。
    """
    out: dict[str, dict[str, Any]] = {}
    for cid, ln in load()[kind].items():
        out[cid] = {
            "source": ln.get("source"),
            "key": ln.get("key"),
            "label": ln.get("label"),
            "state": ln.get("state") or "active",
            "lastSyncedAt": ln.get("lastSyncedAt"),
            "lastAppliedAmount": ln.get("lastAppliedAmount"),
        }
    return out


# --------------------------------------------------------------------------
# 稽核紀錄
# --------------------------------------------------------------------------


def append_log(rows: list[dict[str, Any]]) -> None:
    if not rows:
        return
    with _lock:
        LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        try:
            with LOG_PATH.open("a", encoding="utf-8") as fh:
                for row in rows:
                    fh.write(json.dumps(row, ensure_ascii=False) + "\n")
        except OSError:
            return
        _compact_locked()


def read_log() -> list[dict[str, Any]]:
    with _lock:
        if not LOG_PATH.exists():
            return []
        out: list[dict[str, Any]] = []
        for line in LOG_PATH.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(row, dict):
                out.append(row)
        return out


def _compact_locked() -> None:
    rows = read_log()
    if len(rows) <= LOG_COMPACT_THRESHOLD:
        return
    keep = rows[-LOG_KEEP:]
    tmp = LOG_PATH.with_suffix(".jsonl.tmp")
    with tmp.open("w", encoding="utf-8") as fh:
        for row in keep:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
    tmp.replace(LOG_PATH)


def _reset_for_tests(root: Path) -> None:
    """測試用：把兩個檔案指到暫存目錄。"""
    global DATA_PATH, LOG_PATH
    DATA_PATH = root / "source_links.json"
    LOG_PATH = root / "cash_sync_log.jsonl"
