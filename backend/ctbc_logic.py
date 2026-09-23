"""中信回應的解析與遮罩。純函式，無 I/O。

活存總覽 → 現金帳戶（形狀見 cash_sync_logic）；信用卡帳單 → 卡片負債
（形狀見 card_sync_logic）。**完整帳號／卡號只存在這個模組裡**，輸出只有末四碼。

信用卡「餘額」的口徑固定為**本期剩餘應繳**：`currPmtAmt`，沒有就
`max(0, billAmt − pmtAmt + adjust)`。上游各家銀行口徑不一（總已用額度 vs 本期應繳），
mywallet 的 `Liability.balance`（信用卡）語意是「本期應繳」，只用這個。
"""

from __future__ import annotations

import hashlib
import hmac
import re
from typing import Any

INSTITUTION = "中國信託"


class CtbcProtocolError(ValueError):
    """回應形狀跟預期不同。"""


def _s(value: Any) -> str:
    return value if isinstance(value, str) else ("" if value is None else str(value))


def _rec(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _arr(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []


def number(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    text = _s(value).strip().replace(",", "").replace("$", "").replace(" ", "")
    m = re.match(r"^\((.*)\)$", text)
    if m:
        text = "-" + m.group(1)
    if not re.match(r"^[+-]?\d+(?:\.\d+)?$", text):
        return None
    return float(text)


def last4(value: str) -> str:
    m = re.search(r"(\d{4})\D*$", value or "")
    return m.group(1) if m else ""


def currency_code(value: Any) -> str:
    code = _s(value).strip().upper()
    if not code or code in ("000", "NTD"):
        return "TWD"
    return {"840": "USD", "392": "JPY", "978": "EUR"}.get(code, code if re.match(r"^[A-Z]{3}$", code) else "TWD")


def normalize_date(value: Any) -> str | None:
    """'2026/08/05' / '20260805' / 民國 '1150805' → 'YYYY-MM-DD'。"""
    text = _s(value).strip().split("T")[0].split(" ")[0].replace(".", "/")
    m = re.match(r"^(\d{3,4})[/-](\d{1,2})[/-](\d{1,2})$", text) or re.match(r"^(\d{3,4})(\d{2})(\d{2})$", text)
    if not m:
        return None
    y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if y < 1911:
        y += 1911
    if not (1 <= mo <= 12 and 1 <= d <= 31):
        return None
    return f"{y:04d}-{mo:02d}-{d:02d}"


def billing_period(key: str) -> str | None:
    m = re.match(r"^(\d{3,4})[/-](\d{1,2})$", key) or re.match(r"^(\d{3,4})(\d{2})$", key)
    if not m:
        return None
    y, mo = int(m.group(1)), int(m.group(2))
    if y < 1911:
        y += 1911
    if not (1 <= mo <= 12) or not (2000 <= y <= 2200):
        return None
    return f"{y:04d}-{mo:02d}"


def account_key(account_id: str, salt: str) -> str:
    digest = hmac.new(salt.encode("utf-8"), account_id.encode("utf-8"), hashlib.sha256).hexdigest()[:4]
    return f"ctbc:{last4(account_id) or '----'}:TWD:{digest}"


# --------------------------------------------------------------------------
# 活存
# --------------------------------------------------------------------------


def deposit_accounts(payload: dict[str, Any], salt: str, as_of: str) -> list[dict[str, Any]]:
    """`/twrbm-deposit/qu001/010` → 現金帳戶清單。上游只解析台幣活存，外幣戶不在這裡。"""
    rs = _rec(payload.get("rsData"))
    twd = _rec(rs.get("twdAcctSummaryResponse"))
    demand = _rec(twd.get("demDepBalSummaryResponse"))
    info = demand.get("infoList")
    if info is None:
        raise CtbcProtocolError("活存總覽缺少 infoList")
    if not isinstance(info, list):
        raise CtbcProtocolError("infoList 不是陣列")
    out: list[dict[str, Any]] = []
    for row in info:
        if not isinstance(row, dict):
            raise CtbcProtocolError("infoList 內容形狀不符")
        account_id = _s(row.get("accountId")).strip()
        balance = number(row.get("balance"))
        if not account_id:
            raise CtbcProtocolError("活存帳戶缺少 accountId")
        if balance is None:
            raise CtbcProtocolError("活存帳戶缺少 balance")
        nick = _s(row.get("accountNickName")).strip()
        kind = _s(row.get("acctType")).strip()
        tail = last4(account_id)
        out.append(
            {
                "key": account_key(account_id, salt),
                "label": f"{INSTITUTION} {nick or kind or '活存'} …{tail}",
                "bankId": "822",
                "last4": tail,
                "accountType": kind,
                "currency": "TWD",
                "balance": balance,
                "available": number(row.get("availableBalance")),
                "asOf": as_of,
            }
        )
    return out


# --------------------------------------------------------------------------
# 信用卡
# --------------------------------------------------------------------------


def credit_cards(payload: dict[str, Any], as_of: str) -> list[dict[str, Any]]:
    """`/twrbm-card/qu002/010` → 每個幣別一張「卡片負債」（最新一期帳單）。

    中信的額度是跨卡共用、帳單以幣別分組，所以 key 是 `ctbc:card:{currency}`，不是每張卡。
    """
    rs = _rec(payload.get("rsData"))
    bill_data = rs.get("billData")
    if bill_data is None:
        raise CtbcProtocolError("信用卡帳單缺少 billData")
    if not isinstance(bill_data, dict):
        raise CtbcProtocolError("billData 形狀不符")
    cards = [last4(_s(c.get("cardNoSuffixFour") or c.get("cardNo"))) for c in _arr(rs.get("cardDataList")) if isinstance(c, dict)]
    cards = [c for c in cards if c]
    names = {currency_code(c.get("curCode")): _s(c.get("curName")) for c in _arr(rs.get("curDataList")) if isinstance(c, dict)}

    out: list[dict[str, Any]] = []
    for cur_key, periods in bill_data.items():
        currency = currency_code(cur_key)
        if not isinstance(periods, dict):
            continue
        newest: tuple[str, dict[str, Any]] | None = None
        for period_key, group in periods.items():
            if not isinstance(group, dict):
                continue
            summary = group.get("summary") if isinstance(group.get("summary"), dict) else group
            period = billing_period(str(period_key)) or (normalize_date(summary.get("billDt")) or "")[:7] or (normalize_date(summary.get("pmtExpDt")) or "")[:7]
            if not period:
                continue
            if newest is None or period > newest[0]:
                newest = (period, summary)
        if newest is None:
            continue
        period, summary = newest
        current = number(summary.get("currPmtAmt"))
        statement = number(summary.get("billAmt"))
        paid = number(summary.get("pmtAmt"))
        adjust = number(summary.get("adjust"))
        if current is not None:
            remaining: float | None = max(0.0, current)
        elif statement is not None:
            remaining = max(0.0, statement - (paid or 0.0) + (adjust or 0.0))
        else:
            remaining = None
        out.append(
            {
                "key": f"ctbc:card:{currency}",
                "label": f"{INSTITUTION}信用卡" + ("" if currency == "TWD" else f"（{currency}）"),
                "currency": currency,
                "currencyName": names.get(currency, ""),
                "billingPeriod": period,
                "statementAmount": statement,
                "minimumPayment": number(summary.get("minPmtAmt")),
                "paidAmount": paid,
                "remainingDue": remaining,
                "paymentDueDate": normalize_date(summary.get("pmtExpDt")),
                "statementClosingDate": normalize_date(summary.get("billDt")),
                "cards": cards,
                "asOf": as_of,
            }
        )
    return out
