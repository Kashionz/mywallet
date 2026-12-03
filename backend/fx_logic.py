"""換匯／轉帳純邏輯：不碰檔案、不碰 DB。

從帳戶 A 扣 `fromAmount`，撥入帳戶 B `toAmount`。
同幣別 = 轉帳；異幣別 = 換匯。刪除紀錄不還原（與股票交易一致）。
"""

from __future__ import annotations

import time
from datetime import date
from typing import Any, Callable

NewId = Callable[[str], str]


class FxError(ValueError):
    """使用者輸入或帳戶狀態問題。"""


def _num(value: Any, default: float = 0.0) -> float:
    try:
        n = float(value)
    except (TypeError, ValueError):
        return default
    return n if n == n and n not in (float("inf"), float("-inf")) else default


def _clean_date(raw: Any) -> str:
    text = str(raw or "").strip()
    if not text:
        return date.today().isoformat()
    try:
        return date.fromisoformat(text).isoformat()
    except ValueError as exc:
        raise FxError("日期格式要是 YYYY-MM-DD") from exc


def _find_cash(data: dict[str, Any], cash_id: str) -> dict[str, Any] | None:
    for c in data.get("cash") or []:
        if str(c.get("id") or "") == cash_id:
            return c
    return None


def parse(payload: dict[str, Any]) -> dict[str, Any]:
    from_id = str(payload.get("fromCashId") or "").strip()
    to_id = str(payload.get("toCashId") or "").strip()
    if not from_id or not to_id:
        raise FxError("請選擇轉出與轉入帳戶")
    if from_id == to_id:
        raise FxError("轉出與轉入不能是同一帳戶")

    from_amount = _num(payload.get("fromAmount"))
    to_amount = _num(payload.get("toAmount"))
    if from_amount <= 0 or to_amount <= 0:
        raise FxError("轉出／轉入金額都要大於 0")

    return {
        "date": _clean_date(payload.get("date")),
        "fromCashId": from_id,
        "toCashId": to_id,
        "fromAmount": from_amount,
        "toAmount": to_amount,
        "note": str(payload.get("note") or "").strip(),
    }


def preview_from_data(
    data: dict[str, Any],
    payload: dict[str, Any],
    *,
    existing: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """試算，不寫入。編輯既有紀錄時傳入 `existing` 先在複本上反轉舊影響。"""
    import copy

    p = parse(payload)
    working = data
    reverse_warning = ""
    if existing is not None:
        working = copy.deepcopy(data)
        try:
            reverse_transfer(working, existing)
        except FxError as exc:
            reverse_warning = str(exc)

    src = _find_cash(working, p["fromCashId"])
    dst = _find_cash(working, p["toCashId"])
    warning = reverse_warning
    if not warning:
        if src is None:
            warning = "找不到轉出帳戶"
        elif dst is None:
            warning = "找不到轉入帳戶"
        elif _num(src.get("amount")) + 1e-9 < p["fromAmount"]:
            warning = (
                f"轉出帳戶餘額不足（{_num(src.get('amount')):g}，"
                f"需要 {p['fromAmount']:g}）"
            )

    from_ccy = str((src or {}).get("currency") or "TWD").upper()
    to_ccy = str((dst or {}).get("currency") or "TWD").upper()
    # rate = 轉入／轉出（每 1 單位 from 換到多少 to）；顯示層會轉成「1 外幣 = x 台幣」
    rate = p["toAmount"] / p["fromAmount"] if p["fromAmount"] else 0.0
    return {
        "date": p["date"],
        "fromCashId": p["fromCashId"],
        "toCashId": p["toCashId"],
        "fromCurrency": from_ccy,
        "toCurrency": to_ccy,
        "fromAmount": p["fromAmount"],
        "toAmount": p["toAmount"],
        "rate": round(rate, 8),
        "isFx": from_ccy != to_ccy,
        "fromBalance": _num((src or {}).get("amount")),
        "toBalance": _num((dst or {}).get("amount")),
        "warning": warning,
        "note": p["note"],
    }


def apply_to_data(
    data: dict[str, Any],
    payload: dict[str, Any],
    *,
    new_id: NewId,
) -> dict[str, Any]:
    """就地改 cash，回傳完整紀錄列。"""
    p = parse(payload)
    src = _find_cash(data, p["fromCashId"])
    dst = _find_cash(data, p["toCashId"])
    if src is None:
        raise FxError("找不到轉出帳戶")
    if dst is None:
        raise FxError("找不到轉入帳戶")

    from_ccy = str(src.get("currency") or "TWD").strip().upper() or "TWD"
    to_ccy = str(dst.get("currency") or "TWD").strip().upper() or "TWD"
    bal = _num(src.get("amount"))
    if bal + 1e-9 < p["fromAmount"]:
        raise FxError(
            f"轉出帳戶餘額不足：餘額 {bal:g}，要轉出 {p['fromAmount']:g}"
        )

    src["amount"] = round(bal - p["fromAmount"], 4)
    dst["amount"] = round(_num(dst.get("amount")) + p["toAmount"], 4)

    rate = p["toAmount"] / p["fromAmount"] if p["fromAmount"] else 0.0
    row = {
        "id": new_id("fx"),
        "ts": round(time.time()),
        "date": p["date"],
        "fromCashId": p["fromCashId"],
        "toCashId": p["toCashId"],
        "fromInstitution": str(src.get("institution") or ""),
        "toInstitution": str(dst.get("institution") or ""),
        "fromCurrency": from_ccy,
        "toCurrency": to_ccy,
        "fromAmount": round(p["fromAmount"], 4),
        "toAmount": round(p["toAmount"], 4),
        "rate": round(rate, 8),
        "isFx": from_ccy != to_ccy,
        "note": p["note"],
    }
    return {"transfer": row}


def reverse_transfer(data: dict[str, Any], row: dict[str, Any]) -> None:
    """反轉一筆換匯／轉帳（編輯用）。刪除不走這條。"""
    from_id = str(row.get("fromCashId") or "")
    to_id = str(row.get("toCashId") or "")
    from_amount = _num(row.get("fromAmount"))
    to_amount = _num(row.get("toAmount"))
    src = _find_cash(data, from_id)
    dst = _find_cash(data, to_id)
    if src is None or dst is None:
        raise FxError("反轉失敗：當時的現金帳戶已不存在")
    if _num(dst.get("amount")) + 1e-9 < to_amount:
        raise FxError("反轉失敗：轉入帳戶餘額不足以扣回")
    # 反轉：把 to 扣回、from 加回
    dst["amount"] = round(_num(dst.get("amount")) - to_amount, 4)
    src["amount"] = round(_num(src.get("amount")) + from_amount, 4)


def replace_transfer(
    data: dict[str, Any],
    existing: dict[str, Any],
    payload: dict[str, Any],
    *,
    new_id: NewId,
) -> dict[str, Any]:
    reverse_transfer(data, existing)
    outcome = apply_to_data(data, payload, new_id=new_id)
    outcome["transfer"]["id"] = str(existing["id"])
    return outcome
