"""負債（貸款／信用卡）與還款的純邏輯：不碰檔案、不碰 DB。

還款從指定現金帳戶扣 `amount`，負債餘額減 `principal = amount - interest`。
利息是純支出，不還本。刪除紀錄不還原（與股票交易、換匯一致）。

**這個檔案會被 COPY 進雲端容器**（`cloud/Dockerfile`），所以只能 import 標準庫。
加了別的 import，`cloud/test_snapshot.py` 的白名單斷言會擋下來。
"""

from __future__ import annotations

import time
from calendar import monthrange
from datetime import date, timedelta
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


def preview_from_data(
    data: dict[str, Any],
    payload: dict[str, Any],
    *,
    existing: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """試算，不寫入。問題回在 `warning` 而不是丟例外 —— 使用者還在打字。
    編輯既有紀錄時傳入 `existing` 先在複本上反轉舊影響，避免已繳清負債無法編輯。
    """
    import copy

    p = parse(payload)
    working = data
    reverse_warning = ""
    if existing is not None:
        working = copy.deepcopy(data)
        try:
            reverse_repayment(working, existing)
        except LiabilityError as exc:
            reverse_warning = str(exc)

    lia = _find_liability(working, p["liabilityId"])
    src = _find_cash(working, p["cashId"]) if p["cashId"] else None

    warning = reverse_warning
    balance = _num((lia or {}).get("balance"))
    cash_amount = _num((src or {}).get("amount"))

    if not warning:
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


# --------------------------------------------------------------------------
# 待繳判定
# --------------------------------------------------------------------------
#
# **純計算，不寫任何資料。** 本機與遠端瀏覽器各自算各自的，結果一致，而且不會
# 有「兩邊都自動扣一次」的重複寫入問題。按下確認之後走的是跟手動記帳完全同一
# 條寫入路徑，沒有第二條分支要維護。


def _clamp_day(year: int, month: int, day: int) -> date:
    """`dueDay=31` 遇到小月就 clamp 到月底。"""
    return date(year, month, min(day, monthrange(year, month)[1]))


def _prev_month(d: date) -> tuple[int, int]:
    return (d.year - 1, 12) if d.month == 1 else (d.year, d.month - 1)


def _next_month(d: date) -> tuple[int, int]:
    return (d.year + 1, 1) if d.month == 12 else (d.year, d.month + 1)


def _prev_due(d: date, day: int) -> date:
    return _clamp_day(*_prev_month(d), day)


def _next_due(d: date, day: int) -> date:
    return _clamp_day(*_next_month(d), day)


def _natural_due(r: date, day: int) -> date:
    """這筆還款自然落在哪一期：`prev(D) < r ≤ D` 的那個繳款日 D。"""
    this = _clamp_day(r.year, r.month, day)
    return this if r <= this else _next_due(r, day)


def _nearest_due(r: date, day: int) -> date:
    """離這筆還款最近的繳款日（等距算後面那一期）。

    只用來決定**從哪一期開始算**：第一筆紀錄是 8/11 的話，它是晚一天的 8/10，
    不是提早一個月的 9/10 —— 從 9/10 開始算，之後每一筆都會被往後推一期
    （9/11 補的 9/10 變成 10/10，10 月那期就不提醒了）。
    """
    after = _natural_due(r, day)
    before = _prev_due(after, day)
    return before if (r - before) < (after - r) else after


def start_due_tracking(item: dict[str, Any], previous: dict[str, Any], today: date) -> dict[str, Any]:
    """首次啟用繳款日從本月追蹤，不把啟用前的舊還款推成漏繳。"""
    result = dict(item)
    day = int(_num(item.get("dueDay")))
    if 1 <= day <= 31 and not _num(previous.get("dueDay")):
        cutoff = _prev_due(_clamp_day(today.year, today.month, day), day).isoformat()
        result["dueAckDate"] = max(str(item.get("dueAckDate") or ""), cutoff)
    return result


def due_status(
    liability: dict[str, Any],
    repayments: list[dict[str, Any]],
    today: date,
) -> dict[str, Any]:
    try:
        day = int(_num(liability.get("dueDay")))
    except (TypeError, ValueError):
        day = 0
    if day < 1 or day > 31:
        return {"tracked": False}

    # 有期別歷史時，本期繳款日 = 最近一個已過（含今天）的繳款日。
    this_month = _clamp_day(today.year, today.month, day)
    if this_month <= today:
        due = this_month
    else:
        py, pm = _prev_month(today)
        due = _clamp_day(py, pm, day)

    lia_id = str(liability.get("id") or "")
    dates: list[date] = []
    for r in repayments or []:
        if str(r.get("liabilityId") or "") != lia_id:
            continue
        try:
            dates.append(date.fromisoformat(str(r.get("date") or "")))
        except ValueError:
            continue  # 壞掉的日期當作沒有，不要讓整個提示崩掉
    dates.sort()
    last = dates[-1] if dates else None

    # 使用者按「忽略本期」寫入的截止日：已在 App 外還清、或不想再被這期吵。
    # 只壓到 ack 的那個 dueDate；下期 due 往前走之後會再亮。
    ack: date | None = None
    ack_raw = str(liability.get("dueAckDate") or "").strip()
    if ack_raw:
        try:
            ack = date.fromisoformat(ack_raw)
        except ValueError:
            ack = None

    # 銀行告訴我們的「本期帳單繳款截止日」（信用卡同步時帶進來，不存在負債列上）：
    # 那一天以前的期別銀行都不再要錢了 —— 沒繳的話會併進本期帳單 —— 所以當成同一條
    # 水位線。不這樣做的話，沒在這裡記還款的上一期會一直掛著「待繳」（9/24 查到
    # 10/12 到期的帳單，畫面卻說 9/12 待繳）。銀行的截止日過了還沒繳，本期照樣待繳。
    bank_raw = str(liability.get("bankDueDate") or "").strip()
    if bank_raw:
        try:
            bank_mark = date.fromisoformat(bank_raw) - timedelta(days=1)
        except ValueError:
            bank_mark = None
        if bank_mark is not None and (ack is None or bank_mark > ack):
            ack = bank_mark

    # 剛設定繳款日、沒有還款或帳單歷史時，從本月開始追蹤；
    # 不能憑空推定上個月漏繳。本月截止日過了仍保留本月，照常顯示逾期。
    if not dates and ack is None:
        due = this_month

    # 還款**分配到期別**，而不是「上一期繳款日之後有沒有紀錄」：
    # - 每一筆還款給它**自然那一期以前、最早還沒繳的那一期** —— 遲繳的補最舊的
    #   那一期，提前繳的就是它自己那一期；
    # - 同一期裡的第二筆（信用卡先繳一部分再繳清）找不到還沒繳的期別，不會往後推。
    # 舊規則（`last > prev_due`）會讓一筆遲繳同時算成遲繳那期與下一期：10/12 補繳
    # 10/10 那期，到了 11/10 還是「已繳」，11 月那期永遠不提醒、也不算逾期。
    # 刻意不比對金額 —— 實付金額本來就常常跟月付金不同（多還、少還、卡費變動），
    # 拿金額當條件只會產生假的未繳提示。
    horizon = due
    for _ in range(60):  # 五年上限，避免髒資料把迴圈拉爆
        horizon = _prev_due(horizon, day)
    start = min(_nearest_due(dates[0], day), due) if dates else due
    start = max(start, horizon)
    # 「忽略本期」是**水位線**：那一期（含）以前都算處理過了，不當成還沒繳的期別。
    # 不這樣做的話，忽略掉的那一期會一直留著等人補 —— 之後每個月準時記的還款都被
    # 拉回去補它，本期永遠顯示待繳（9/08 準時繳了，畫面還說 9/10 待繳）。
    # 只存一個日期（最後一次忽略的那一期），所以用水位線而不是「只蓋那一期」。
    if ack is not None:
        after_ack = _natural_due(ack, day)
        if after_ack <= ack:
            after_ack = _next_due(after_ack, day)
        start = max(start, after_ack)
    end = _next_due(due, day)
    periods: list[date] = []
    cursor = start
    while cursor <= end:
        periods.append(cursor)
        cursor = _next_due(cursor, day)

    covered: set[date] = set()
    for r in dates:
        natural = _natural_due(r, day)
        for p in periods:
            if p > natural:
                break
            if p not in covered:
                covered.add(p)
                break

    paid = due in covered or (ack is not None and ack >= due)

    # 逾期 = 本期之前連續幾期沒有被分配到還款（只數有紀錄以來的期別）
    overdue = 0
    if not paid:
        cursor = _prev_due(due, day)
        while cursor >= start and cursor not in covered and overdue < 60:
            overdue += 1
            cursor = _prev_due(cursor, day)

    # 下一次要繳的那一期：本期起第一個還沒被分配到的期別（本期按了「忽略」算繳了）。
    # 前端的「下次 11/10」「即將發生」直接用它，不再自己猜「是不是提前繳了」。
    next_due = due
    for _ in range(60):
        done = next_due in covered or (next_due == due and ack is not None and ack >= due)
        if not done:
            break
        next_due = _next_due(next_due, day)

    balance = _num(liability.get("balance"))
    if str(liability.get("kind") or "loan") == "card":
        suggested = balance
    else:
        monthly = _num(liability.get("monthlyPayment"))
        # 最後一期的月付金會超過剩餘本金，clamp 才不會每次都撞到「超過餘額」
        suggested = min(monthly, balance) if monthly > 0 else 0.0

    return {
        "tracked": True,
        "dueDate": due.isoformat(),
        "paid": paid,
        # 餘額 0 的卡片不必提醒 —— 天天亮的警告等於沒有警告
        "pending": (not paid) and balance > 0,
        "suggested": round(max(suggested, 0.0), 4),
        "overduePeriods": overdue,
        "lastRepaidDate": last.isoformat() if last else "",
        "nextDueDate": next_due.isoformat(),
    }


def attach_due(
    liabilities: list[dict[str, Any]],
    repayments: list[dict[str, Any]],
    today: date,
) -> list[dict[str, Any]]:
    """回傳每筆掛上 `due` 的**新** list，不改動輸入。

    掛在 snapshot 層而不是 `compute()` 裡，因為 `portfolio.py` 不 import
    `liability_logic`（依賴單向，與 `trades` / `trade_logic` 同一條規則）。
    """
    return [{**l, "due": due_status(l, repayments, today)} for l in liabilities or []]
