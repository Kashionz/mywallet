"""負債（貸款／信用卡）與還款的純邏輯：不碰檔案、不碰 DB。

還款從指定現金帳戶扣 `amount`，負債餘額減 `principal = amount - interest`。
利息是純支出，不還本。刪除紀錄不還原（與股票交易、換匯一致）。

**這個檔案會被 COPY 進雲端容器**（`cloud/Dockerfile`），所以只能 import 標準庫。
加了別的 import，`cloud/test_snapshot.py` 的白名單斷言會擋下來。
"""

from __future__ import annotations

import time
from calendar import monthrange
from datetime import date
from typing import Any, Callable

NewId = Callable[[str], str]

KINDS = ("card", "loan")


class LiabilityError(ValueError):
    """使用者輸入或負債／帳戶狀態問題。"""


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
        raise LiabilityError("日期格式要是 YYYY-MM-DD") from exc


def _find_cash(data: dict[str, Any], cash_id: str) -> dict[str, Any] | None:
    for c in data.get("cash") or []:
        if str(c.get("id") or "") == cash_id:
            return c
    return None


def _find_liability(data: dict[str, Any], liability_id: str) -> dict[str, Any] | None:
    for l in data.get("liabilities") or []:
        if str(l.get("id") or "") == liability_id:
            return l
    return None


def _ccy(row: dict[str, Any] | None) -> str:
    return str((row or {}).get("currency") or "TWD").strip().upper() or "TWD"


# --------------------------------------------------------------------------
# 還款
# --------------------------------------------------------------------------


def parse(payload: dict[str, Any]) -> dict[str, Any]:
    liability_id = str(payload.get("liabilityId") or "").strip()
    if not liability_id:
        raise LiabilityError("請選擇要還款的負債")

    amount = _num(payload.get("amount"))
    if amount <= 0:
        raise LiabilityError("實付金額要大於 0")

    interest = _num(payload.get("interest"))
    if interest < 0:
        raise LiabilityError("利息不可為負數")
    if interest > amount + 1e-9:
        raise LiabilityError("利息不可大於實付金額")

    return {
        "date": _clean_date(payload.get("date")),
        "liabilityId": liability_id,
        "cashId": str(payload.get("cashId") or "").strip(),
        "amount": amount,
        "interest": interest,
        "principal": round(amount - interest, 4),
        "note": str(payload.get("note") or "").strip(),
    }


def check_cash_link(data: dict[str, Any], liability: dict[str, Any]) -> None:
    """負債的預設扣款帳戶幣別必須與負債幣別相同。**設定當下就擋**，
    不要等到按下確認扣款才失敗。"""
    cash_id = str(liability.get("cashId") or "").strip()
    if not cash_id:
        return
    src = _find_cash(data, cash_id)
    if src is None:
        raise LiabilityError("找不到指定的扣款帳戶")
    if _ccy(liability) != _ccy(src):
        raise LiabilityError(f"扣款帳戶是 {_ccy(src)}，負債是 {_ccy(liability)}，幣別要一致")


def preview_from_data(data: dict[str, Any], payload: dict[str, Any]) -> dict[str, Any]:
    """試算，不寫入。問題回在 `warning` 而不是丟例外 —— 使用者還在打字。"""
    p = parse(payload)
    lia = _find_liability(data, p["liabilityId"])
    src = _find_cash(data, p["cashId"]) if p["cashId"] else None

    warning = ""
    balance = _num((lia or {}).get("balance"))
    cash_amount = _num((src or {}).get("amount"))

    if lia is None:
        warning = "找不到這筆負債"
    elif p["cashId"] and src is None:
        warning = "找不到扣款帳戶"
    elif src is not None and _ccy(lia) != _ccy(src):
        warning = f"幣別不符：扣款帳戶是 {_ccy(src)}，負債是 {_ccy(lia)}"
    elif src is not None and cash_amount + 1e-9 < p["amount"]:
        warning = f"扣款帳戶餘額不足（{cash_amount:g}，需要 {p['amount']:g}）"
    elif p["principal"] > balance + 1e-9:
        warning = f"減本金 {p['principal']:g} 超過負債餘額 {balance:g}"

    return {
        "date": p["date"],
        "liabilityId": p["liabilityId"],
        "liabilityName": str((lia or {}).get("institution") or ""),
        "cashId": p["cashId"],
        "cashInstitution": str((src or {}).get("institution") or ""),
        "currency": _ccy(lia),
        "amount": p["amount"],
        "interest": p["interest"],
        "principal": p["principal"],
        "balanceBefore": round(balance, 4),
        "balanceAfter": round(balance - p["principal"], 4),
        "cashBefore": round(cash_amount, 4),
        "cashAfter": round(cash_amount - p["amount"], 4) if src is not None else 0.0,
        "warning": warning,
        "note": p["note"],
    }


def apply_to_data(
    data: dict[str, Any],
    payload: dict[str, Any],
    *,
    new_id: NewId,
) -> dict[str, Any]:
    """就地改 `cash` 與 `liabilities`，回傳完整紀錄列。

    現金與負債在同一次呼叫裡改完 —— 呼叫端只要把整份 data 寫回去（本機的
    `portfolio.mutate()`／雲端的同一個 transaction），就不會有扣了現金卻沒
    減負債的中間狀態。
    """
    p = parse(payload)
    lia = _find_liability(data, p["liabilityId"])
    if lia is None:
        raise LiabilityError("找不到這筆負債")

    balance = _num(lia.get("balance"))
    if p["principal"] > balance + 1e-9:
        raise LiabilityError(
            f"減本金 {p['principal']:g} 超過負債餘額 {balance:g}，請調整金額或利息"
        )

    src: dict[str, Any] | None = None
    if p["cashId"]:
        src = _find_cash(data, p["cashId"])
        if src is None:
            raise LiabilityError("找不到扣款帳戶")
        if _ccy(lia) != _ccy(src):
            raise LiabilityError(f"扣款帳戶是 {_ccy(src)}，負債是 {_ccy(lia)}，幣別要一致")
        bal = _num(src.get("amount"))
        if bal + 1e-9 < p["amount"]:
            raise LiabilityError(f"扣款帳戶餘額不足：餘額 {bal:g}，要扣 {p['amount']:g}")
        src["amount"] = round(bal - p["amount"], 4)

    lia["balance"] = round(balance - p["principal"], 4)

    row = {
        "id": new_id("rep"),
        "ts": round(time.time()),
        "date": p["date"],
        "liabilityId": p["liabilityId"],
        # 名稱是**記錄當下**的快照：負債或帳戶刪掉之後，這筆紀錄還讀得懂
        "liabilityName": str(lia.get("institution") or ""),
        "cashId": p["cashId"],
        "cashInstitution": str((src or {}).get("institution") or ""),
        "currency": _ccy(lia),
        "amount": round(p["amount"], 4),
        "interest": round(p["interest"], 4),
        "principal": round(p["principal"], 4),
        "note": p["note"],
    }
    return {"repayment": row}


def reverse_repayment(data: dict[str, Any], row: dict[str, Any]) -> None:
    """反轉一筆還款（**編輯用**）。刪除不走這條 —— 刪除不還原。"""
    lia = _find_liability(data, str(row.get("liabilityId") or ""))
    if lia is None:
        raise LiabilityError("反轉失敗：當時的負債已不存在")

    cash_id = str(row.get("cashId") or "")
    src = _find_cash(data, cash_id) if cash_id else None
    if cash_id and src is None:
        raise LiabilityError("反轉失敗：當時的扣款帳戶已不存在")

    lia["balance"] = round(_num(lia.get("balance")) + _num(row.get("principal")), 4)
    if src is not None:
        src["amount"] = round(_num(src.get("amount")) + _num(row.get("amount")), 4)


def replace_repayment(
    data: dict[str, Any],
    existing: dict[str, Any],
    payload: dict[str, Any],
    *,
    new_id: NewId,
) -> dict[str, Any]:
    reverse_repayment(data, existing)
    outcome = apply_to_data(data, payload, new_id=new_id)
    outcome["repayment"]["id"] = str(existing["id"])
    return outcome
