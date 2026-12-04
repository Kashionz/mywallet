"""現金餘額同步的純函式：比對（plan）與套用（apply）。無檔案與 DB I/O。

跟 `sync.py` 對券商庫存做的事同一個形狀，不變條件也相同：

1. **只動綁定到該來源的列。** 沒綁定的 cash 一列都不碰，連 note 都不改。
2. **沒有刪除路徑。** 來源查不到的帳戶（`source-missing`）只能解除綁定，絕不歸零。
3. **cash id 不換。** liability／trade／fx／dividend／repayment 都用 cashId 指向現金列，
   換掉 id 這些連結全部斷掉。新列的 id 由呼叫端事先產好、原樣帶進來。
4. **金額由套用當下重查，不採用前端送回的數字。** payload 只搬意圖（哪些 key、
   綁到哪列、要不要新增）。

跟券商同步不同的一點：銀行給的是**絕對餘額**，而交易／換匯／股息／還款四本
流水帳是用**增減量**改 cash.amount。剛記了一筆交割 T+2 的交易，銀行那邊還沒
反映，這時套用會把它蓋掉、等交割後再補記又扣一次。所以近期有流水帳異動的列
標 `recentLedger`，**不進 recommended**，由使用者自己決定。

來源帳戶的形狀（由 runtime.cash_source_accounts 產生）：
    {"key": "sinopac:settlement:TWD", "label": "永豐證券交割戶",
     "currency": "TWD", "balance": 123456.0, "available": None, "asOf": "2026-…"}
"""

from __future__ import annotations

from typing import Any

# 沒有匯率時 portfolio.compute 會用 1.0 換算（原幣直接當台幣），所以 plan 要先擋。
# fx 備援模式只有這幾種幣別有可信的匯率。
FALLBACK_TRUSTED = frozenset({"TWD", "USD", "JPY"})

ACTIONS = (
    "update",
    "same",
    "unbound",
    "ignored",
    "link-missing",
    "source-missing",
    "currency-mismatch",
    "no-rate",
)

AMOUNT_EPS = 0.005


def _num(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    return None


def _has_rate(currency: str, rates: dict[str, Any], fx_source: str) -> bool:
    if currency == "TWD":
        return True
    if fx_source == "fallback" and currency not in FALLBACK_TRUSTED:
        return False
    return _num(rates.get(currency)) not in (None, 0.0)


def build_cash_plan(
    source: str,
    accounts: list[dict[str, Any]],
    cash: list[dict[str, Any]],
    links: dict[str, dict[str, Any]],
    *,
    ignored: set[str] | frozenset[str] = frozenset(),
    rates: dict[str, Any] | None = None,
    fx_source: str = "online",
    recent_ledger: set[str] | frozenset[str] = frozenset(),
    bound_elsewhere: set[str] | frozenset[str] = frozenset(),
) -> dict[str, Any]:
    """比對來源帳戶與本地現金。只讀，不改任何東西。

    `links` 是**這個來源**的 `cashId → link`（呼叫端先用 source 篩過）；
    `bound_elsewhere` 是已綁到**其他來源**的 cashId —— 一列只能綁一個來源，不能當候選。
    """
    rates = rates or {}
    cash_by_id = {str(c.get("id")): c for c in cash}
    key_to_cash: dict[str, str] = {}
    for cid, ln in links.items():
        if ln.get("key"):
            key_to_cash[str(ln["key"])] = cid

    items: list[dict[str, Any]] = []
    seen_keys: set[str] = set()

    for acct in accounts:
        key = str(acct.get("key") or "")
        if not key or key in seen_keys:
            continue
        seen_keys.add(key)
        currency = str(acct.get("currency") or "TWD").upper()
        balance = _num(acct.get("balance"))
        item: dict[str, Any] = {
            "key": key,
            "label": str(acct.get("label") or key),
            "currency": currency,
            "sourceAmount": balance,
            "available": _num(acct.get("available")),
            "asOf": acct.get("asOf"),
            "cashId": None,
            "institution": None,
            "localAmount": None,
            "diff": None,
            "localDrift": None,
            "recentLedger": False,
            "action": "unbound",
            "hint": "",
        }

        cid = key_to_cash.get(key)
        if cid is not None:
            item["cashId"] = cid
            row = cash_by_id.get(cid)
            if row is None:
                item["action"] = "link-missing"
                item["hint"] = "綁定的現金帳戶已不存在，請解除綁定後重新對應"
                items.append(item)
                continue
            item["institution"] = row.get("institution")
            local = _num(row.get("amount")) or 0.0
            item["localAmount"] = local
            item["recentLedger"] = cid in recent_ledger
            last = _num((links.get(cid) or {}).get("lastAppliedAmount"))
            if last is not None:
                item["localDrift"] = round(local - last, 2)
            if str(row.get("currency") or "TWD").upper() != currency:
                item["action"] = "currency-mismatch"
                item["hint"] = "綁定的現金帳戶幣別與來源不同，請解除綁定後重新對應"
            elif balance is None:
                item["action"] = "source-missing"
                item["hint"] = "來源沒有回報餘額"
            elif not _has_rate(currency, rates, fx_source):
                item["action"] = "no-rate"
                item["hint"] = f"目前沒有 {currency} 的匯率，套用會讓總資產算錯"
            elif abs(local - balance) < AMOUNT_EPS:
                item["action"] = "same"
                item["diff"] = 0.0
            else:
                item["action"] = "update"
                item["diff"] = round(balance - local, 2)
                if item["recentLedger"]:
                    item["hint"] = "近兩個營業日有連動這個帳戶的記帳，可能尚未反映在銀行端（交割 T+2）"
        else:
            if key in ignored:
                item["action"] = "ignored"
                item["hint"] = "已設為忽略"
            elif balance is None:
                item["action"] = "source-missing"
                item["hint"] = "來源沒有回報餘額"
            elif not _has_rate(currency, rates, fx_source):
                item["action"] = "no-rate"
                item["hint"] = f"目前沒有 {currency} 的匯率"
            else:
                item["hint"] = "尚未綁定現金帳戶：可綁到既有帳戶或建立新帳戶"
        items.append(item)

    # 本地綁了、來源這次沒回報的
    for key, cid in key_to_cash.items():
        if key in seen_keys:
            continue
        ln = links.get(cid) or {}
        row = cash_by_id.get(cid)
        items.append(
            {
                "key": key,
                "label": str(ln.get("label") or key),
                "currency": str((row or {}).get("currency") or "TWD").upper(),
                "sourceAmount": None,
                "available": None,
                "asOf": None,
                "cashId": cid,
                "institution": (row or {}).get("institution"),
                "localAmount": _num((row or {}).get("amount")),
                "diff": None,
                "localDrift": None,
                "recentLedger": False,
                "action": "source-missing",
                "hint": "來源這次查不到這個帳戶（可能已結清）。餘額不會被歸零；不再追蹤請解除綁定",
            }
        )

    counts: dict[str, int] = {}
    for it in items:
        counts[it["action"]] = counts.get(it["action"], 0) + 1

    recommended = [it["key"] for it in items if it["action"] == "update" and not it["recentLedger"]]
    actionable = [it["key"] for it in items if it["action"] == "update"]
    # 可綁定的候選：同幣別、還沒被綁到任何來源的 cash 列
    bound_ids = set(links.keys()) | set(bound_elsewhere)
    candidates: dict[str, list[dict[str, Any]]] = {}
    for it in items:
        if it["action"] != "unbound":
            continue
        candidates[it["key"]] = [
            {"id": str(c.get("id")), "institution": c.get("institution"), "amount": _num(c.get("amount"))}
            for c in cash
            if str(c.get("id")) not in bound_ids
            and str(c.get("currency") or "TWD").upper() == it["currency"]
        ]

    return {
        "ok": True,
        "source": source,
        "items": items,
        "counts": counts,
        "actionable": actionable,
        "recommended": recommended,
        "candidates": candidates,
    }


def apply_cash_plan_to_data(
    data: dict[str, Any],
    source: str,
    accounts: list[dict[str, Any]],
    keys: list[str],
    links: dict[str, dict[str, Any]],
    *,
    binds: dict[str, str] | None = None,
    creates: dict[str, dict[str, Any]] | None = None,
    rates: dict[str, Any] | None = None,
    fx_source: str = "online",
    bound_elsewhere: set[str] | frozenset[str] = frozenset(),
) -> dict[str, Any]:
    """把來源餘額寫進 `data['cash']`（就地修改）。

    - `keys`：要套用的來源 key。
    - `binds`：`key → cashId`，這次要新綁到既有列的。
    - `creates`：`key → {"id": 事先產好的 id, "institution": 名稱, "note": …}`，
      這次要新增一列的。
    - `links`：這個來源已有的綁定 `cashId → link`。
    - `bound_elsewhere`：已綁到其他來源的 cashId，不能再綁。

    任何說不通的組合一律 raise ValueError，不猜。回傳 outcome 給呼叫端寫綁定與稽核。
    """
    binds = binds or {}
    creates = creates or {}
    rates = rates or {}
    acct_by_key = {str(a.get("key")): a for a in accounts if a.get("key")}
    cash_list: list[dict[str, Any]] = data.setdefault("cash", [])
    cash_by_id = {str(c.get("id")): c for c in cash_list}

    # 目前的 key → cashId（含既有綁定與這次的新綁定）
    key_to_cash: dict[str, str] = {}
    for cid, ln in links.items():
        if ln.get("key"):
            key_to_cash[str(ln["key"])] = cid
    bound_cash = set(key_to_cash.values())

    for key, cid in binds.items():
        cid = str(cid)
        if key in key_to_cash and key_to_cash[key] != cid:
            raise ValueError(f"{key} 已綁定到另一個現金帳戶")
        if cid in bound_cash and key_to_cash.get(key) != cid:
            raise ValueError("同一個現金帳戶不能綁到兩個來源帳戶")
        if cid in bound_elsewhere:
            raise ValueError("這個現金帳戶已綁定到其他來源，請改選別的帳戶或建立新帳戶")
        if cid not in cash_by_id:
            raise ValueError("要綁定的現金帳戶不存在")
        key_to_cash[key] = cid
        bound_cash.add(cid)

    for key in creates:
        if key in key_to_cash:
            raise ValueError(f"{key} 已有對應的現金帳戶，不能再建立新帳戶")

    updated: list[dict[str, Any]] = []
    created: list[dict[str, Any]] = []
    seen: set[str] = set()

    for key in keys:
        key = str(key)
        if key in seen:
            continue
        seen.add(key)
        acct = acct_by_key.get(key)
        if acct is None:
            raise ValueError(f"來源這次查不到 {key}，未套用")
        balance = _num(acct.get("balance"))
        if balance is None:
            raise ValueError(f"{acct.get('label') or key} 沒有回報餘額，未套用")
        currency = str(acct.get("currency") or "TWD").upper()
        if not _has_rate(currency, rates, fx_source):
            raise ValueError(f"目前沒有 {currency} 的匯率，未套用 {acct.get('label') or key}")

        if key in creates:
            spec = creates[key] or {}
            new_id = str(spec.get("id") or "").strip()
            if not new_id or new_id in cash_by_id:
                raise ValueError("新列的 id 無效")
            institution = str(spec.get("institution") or acct.get("label") or key).strip()
            if not institution:
                raise ValueError("帳戶名稱不可空白")
            row = {
                "id": new_id,
                "institution": institution,
                "currency": currency,
                "amount": balance,
                "note": str(spec.get("note") or ""),
            }
            cash_list.append(row)
            cash_by_id[new_id] = row
            created.append({"cashId": new_id, "key": key, "label": acct.get("label"), "after": balance})
            continue

        cid = key_to_cash.get(key)
        if cid is None:
            raise ValueError(f"{acct.get('label') or key} 尚未對應到現金帳戶")
        row = cash_by_id.get(cid)
        if row is None:
            raise ValueError(f"{acct.get('label') or key} 綁定的現金帳戶已不存在")
        if str(row.get("currency") or "TWD").upper() != currency:
            raise ValueError(f"{acct.get('label') or key} 的幣別與綁定的現金帳戶不同")
        before = _num(row.get("amount")) or 0.0
        row["amount"] = balance
        updated.append(
            {"cashId": cid, "key": key, "label": acct.get("label"), "before": before, "after": balance}
        )

    return {
        "source": source,
        "updated": updated,
        "created": created,
        "count": len(updated) + len(created),
    }


def only_targets_changed(
    before_cash: list[dict[str, Any]],
    after_cash: list[dict[str, Any]],
    touched_ids: set[str],
    created_ids: set[str],
) -> bool:
    """寫進雲端之前最後一道：除了目標列的 amount 與新增列，其他一個位元組都不能變。"""
    before_by_id = {str(c.get("id")): c for c in before_cash}
    after_by_id = {str(c.get("id")): c for c in after_cash}
    if set(before_by_id) - set(after_by_id):
        return False  # 少了列
    if set(after_by_id) - set(before_by_id) != created_ids:
        return False
    for cid, b in before_by_id.items():
        a = after_by_id[cid]
        if cid in touched_ids:
            if {k: v for k, v in a.items() if k != "amount"} != {k: v for k, v in b.items() if k != "amount"}:
                return False
        elif a != b:
            return False
    return True
