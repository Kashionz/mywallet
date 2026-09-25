"""信用卡帳單 → 卡片負債（`liabilities[]`，kind=card）的比對與套用。純函式，無 I/O。

跟 `cash_sync_logic` 同一組不變條件：只動綁定列、沒有刪除路徑、id 不換、金額由
套用當下的來源快照決定。

寫進去的是 **`balance` = 本期剩餘應繳**（`remainingDue`），這正是 mywallet 對信用卡
`balance` 的語意（LiabilityModal 標「本期應繳」）；`liability_logic.due_status` 的待繳
判定 `pending = not paid and balance > 0`，所以銀行回報已繳清（0）時提示會自然消失。
只在 `dueDay == 0`（使用者沒設）時才從 `paymentDueDate` 帶入繳款日；
rate／monthlyPayment／termMonths／cashId／dueAckDate／note 一律不碰。

**不產生還款紀錄、不寫 dueAckDate**（「待繳不自動扣款」）。

來源卡片的形狀（由 esun_logic.credit_cards 產生）：
    {"key": "esun:card:TWD", "label": "玉山銀行信用卡", "currency": "TWD",
     "remainingDue": 8000.0, "statementAmount": 10000.0, "minimumPayment": 800.0,
     "paymentDueDate": "2026-08-05", "billingPeriod": "2026-07", ...}
"""

from __future__ import annotations

from typing import Any

AMOUNT_EPS = 0.005


def _num(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _due_day(iso: str | None) -> int:
    if not iso or len(iso) < 10:
        return 0
    try:
        return max(0, min(31, int(iso[8:10])))
    except ValueError:
        return 0


def build_card_plan(
    source: str,
    cards: list[dict[str, Any]],
    liabilities: list[dict[str, Any]],
    links: dict[str, dict[str, Any]],
    *,
    ignored: set[str] | frozenset[str] = frozenset(),
    bound_elsewhere: set[str] | frozenset[str] = frozenset(),
) -> dict[str, Any]:
    """`links`：這個來源的 `liabilityId → link`；`bound_elsewhere`：已綁到其他來源的負債 id。只讀。"""
    by_id = {str(l.get("id")): l for l in liabilities}
    key_to_lia = {str(ln["key"]): lid for lid, ln in links.items() if ln.get("key")}
    items: list[dict[str, Any]] = []
    seen: set[str] = set()

    for card in cards:
        key = str(card.get("key") or "")
        if not key or key in seen:
            continue
        seen.add(key)
        currency = str(card.get("currency") or "TWD").upper()
        due = _num(card.get("remainingDue"))
        item: dict[str, Any] = {
            "key": key,
            "label": str(card.get("label") or key),
            "currency": currency,
            "sourceAmount": due,
            "statementAmount": _num(card.get("statementAmount")),
            "minimumPayment": _num(card.get("minimumPayment")),
            "paymentDueDate": card.get("paymentDueDate"),
            "billingPeriod": card.get("billingPeriod"),
            "unpostedAmount": _num(card.get("unpostedAmount")),
            "statementClosingDate": card.get("statementClosingDate"),
            "liabilityId": None,
            "institution": None,
            "localAmount": None,
            "diff": None,
            "action": "unbound",
            "hint": "",
        }
        lid = key_to_lia.get(key)
        if lid is not None:
            item["liabilityId"] = lid
            row = by_id.get(lid)
            if row is None:
                item["action"] = "link-missing"
                item["hint"] = "綁定的負債已不存在，請解除綁定後重新對應"
                items.append(item)
                continue
            item["institution"] = row.get("institution")
            local = _num(row.get("balance")) or 0.0
            item["localAmount"] = local
            if str(row.get("currency") or "TWD").upper() != currency:
                item["action"] = "currency-mismatch"
                item["hint"] = "綁定的負債幣別與帳單不同，請解除綁定後重新對應"
            elif due is None:
                item["action"] = "source-missing"
                item["hint"] = "銀行沒有回報本期應繳"
            elif abs(local - due) < AMOUNT_EPS:
                item["action"] = "same"
                item["diff"] = 0.0
            else:
                item["action"] = "update"
                item["diff"] = round(due - local, 2)
        else:
            if key in ignored:
                item["action"] = "ignored"
                item["hint"] = "已設為忽略"
            elif due is None:
                item["action"] = "source-missing"
                item["hint"] = "銀行沒有回報本期應繳"
            else:
                item["hint"] = "尚未對應到負債：可綁到既有的信用卡負債或新增一筆"
        items.append(item)

    for key, lid in key_to_lia.items():
        if key in seen:
            continue
        row = by_id.get(lid)
        items.append(
            {
                "key": key,
                "label": str((links.get(lid) or {}).get("label") or key),
                "currency": str((row or {}).get("currency") or "TWD").upper(),
                "sourceAmount": None,
                "statementAmount": None,
                "minimumPayment": None,
                "paymentDueDate": None,
                "billingPeriod": None,
                "liabilityId": lid,
                "institution": (row or {}).get("institution"),
                "localAmount": _num((row or {}).get("balance")),
                "diff": None,
                "action": "source-missing",
                "hint": "銀行這次沒有回報這張卡的帳單。餘額不會被歸零；不再追蹤請解除綁定",
            }
        )

    counts: dict[str, int] = {}
    for it in items:
        counts[it["action"]] = counts.get(it["action"], 0) + 1
    bound = set(links.keys()) | set(bound_elsewhere)
    candidates = {
        it["key"]: [
            {"id": str(l.get("id")), "institution": l.get("institution"), "amount": _num(l.get("balance"))}
            for l in liabilities
            if str(l.get("id")) not in bound
            and str(l.get("kind") or "loan") == "card"
            and str(l.get("currency") or "TWD").upper() == it["currency"]
        ]
        for it in items
        if it["action"] == "unbound"
    }
    return {
        "source": source,
        "items": items,
        "counts": counts,
        "actionable": [it["key"] for it in items if it["action"] == "update"],
        "recommended": [it["key"] for it in items if it["action"] == "update"],
        "candidates": candidates,
    }


def apply_card_plan_to_data(
    data: dict[str, Any],
    source: str,
    cards: list[dict[str, Any]],
    keys: list[str],
    links: dict[str, dict[str, Any]],
    *,
    binds: dict[str, str] | None = None,
    creates: dict[str, dict[str, Any]] | None = None,
    bound_elsewhere: set[str] | frozenset[str] = frozenset(),
) -> dict[str, Any]:
    """把本期應繳寫進 `data['liabilities']`（就地）。任何說不通的組合 raise ValueError。"""
    binds = binds or {}
    creates = creates or {}
    by_key = {str(c.get("key")): c for c in cards if c.get("key")}
    rows: list[dict[str, Any]] = data.setdefault("liabilities", [])
    by_id = {str(r.get("id")): r for r in rows}
    key_to_lia = {str(ln["key"]): lid for lid, ln in links.items() if ln.get("key")}
    bound = set(key_to_lia.values())

    for key, lid in binds.items():
        lid = str(lid)
        if key in key_to_lia and key_to_lia[key] != lid:
            raise ValueError(f"{key} 已綁定到另一筆負債")
        if lid in bound and key_to_lia.get(key) != lid:
            raise ValueError("同一筆負債不能綁到兩張卡")
        if lid in bound_elsewhere:
            raise ValueError("這筆負債已綁定到其他來源，請改選別筆或新增一筆")
        if lid not in by_id:
            raise ValueError("要綁定的負債不存在")
        if str(by_id[lid].get("kind") or "loan") != "card":
            raise ValueError("只能綁到信用卡類型的負債")
        key_to_lia[key] = lid
        bound.add(lid)
    for key in creates:
        if key in key_to_lia:
            raise ValueError(f"{key} 已有對應的負債，不能再新增")

    updated: list[dict[str, Any]] = []
    created: list[dict[str, Any]] = []
    for key in dict.fromkeys(str(k) for k in keys):
        card = by_key.get(key)
        if card is None:
            raise ValueError(f"銀行這次沒有回報 {key}，未套用")
        due = _num(card.get("remainingDue"))
        if due is None:
            raise ValueError(f"{card.get('label') or key} 沒有本期應繳金額，未套用")
        currency = str(card.get("currency") or "TWD").upper()
        if key in creates:
            spec = creates[key] or {}
            new_id = str(spec.get("id") or "").strip()
            if not new_id or new_id in by_id:
                raise ValueError("新負債的 id 無效")
            row = {
                "id": new_id,
                "kind": "card",
                "institution": str(spec.get("institution") or card.get("label") or key).strip(),
                "currency": currency,
                "balance": due,
                "rate": 0.0,
                "monthlyPayment": 0.0,
                "termMonths": 0,
                "dueDay": _due_day(card.get("paymentDueDate")),
                "cashId": "",
                "dueAckDate": "",
                "note": str(spec.get("note") or ""),
            }
            rows.append(row)
            by_id[new_id] = row
            created.append({"liabilityId": new_id, "key": key, "label": card.get("label"), "after": due})
            continue
        lid = key_to_lia.get(key)
        if lid is None:
            raise ValueError(f"{card.get('label') or key} 尚未對應到負債")
        row = by_id.get(lid)
        if row is None:
            raise ValueError(f"{card.get('label') or key} 綁定的負債已不存在")
        if str(row.get("currency") or "TWD").upper() != currency:
            raise ValueError(f"{card.get('label') or key} 的幣別與綁定的負債不同")
        before = _num(row.get("balance")) or 0.0
        row["balance"] = due
        if not int(row.get("dueDay") or 0):
            day = _due_day(card.get("paymentDueDate"))
            if day:
                row["dueDay"] = day
        updated.append({"liabilityId": lid, "key": key, "label": card.get("label"), "before": before, "after": due})

    return {"source": source, "updated": updated, "created": created, "count": len(updated) + len(created)}
