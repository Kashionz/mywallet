"""玉山回應的解析與遮罩。純函式，無 I/O。完整帳號／卡號只存在這裡。

- 存款總覽 `fms01029`：`twDetails`（台幣）＋ `frDetails`（外幣，一個帳號可能多個幣別）→
  現金帳戶清單（形狀見 cash_sync_logic）。外幣保留小數。
- 信用卡：`fcm01010 initData`（overview：trsam 總額度、useam 可用額度、tamt 本期帳單、
  mimpy 最低、paydt 繳款截止日、intdt 結帳日、bills[]）＋ `fcm01003 processDetail`
  （卡片清單）→ 一張「卡片負債」。玉山的額度與帳單是跨卡合計，所以只有一個 key。
  `balance` 口徑跟中信一樣是**本期剩餘應繳** = max(0, 本期帳單 − 已繳)。
  上游用 `trsam − useam`（總已用額度，含未出帳）當 balance —— 那是另一個口徑，這裡不用，
  只放在 `outstanding` 給畫面參考。
"""

from __future__ import annotations

import hashlib
import hmac
import re
from typing import Any

INSTITUTION = "玉山銀行"


class EsunProtocolError(ValueError):
    """回應形狀跟預期不同。"""


def _s(value: Any) -> str:
    return value if isinstance(value, str) else ("" if value is None else str(value))


def _num(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    text = _s(value).strip().replace(",", "")
    if not text:
        return None
    try:
        return float(text)
    except ValueError:
        return None


def last4(value: str) -> str:
    digits = re.sub(r"\D", "", value or "")
    return digits[-4:] if len(digits) >= 4 else (value or "")[-4:]


def compact_roc_date(value: Any) -> str | None:
    """'0YYYMMDD'（民國）→ 'YYYY-MM-DD'。"""
    m = re.match(r"^0?(\d{3})(\d{2})(\d{2})$", _s(value).strip())
    if not m:
        return None
    y, mo, d = int(m.group(1)) + 1911, int(m.group(2)), int(m.group(3))
    if not (1 <= mo <= 12 and 1 <= d <= 31):
        return None
    return f"{y:04d}-{mo:02d}-{d:02d}"


def bym6_period(value: Any) -> str | None:
    """11505（民國 115 年 5 月）→ '2026-05'。"""
    n = _num(value)
    if n is None or n <= 0:
        return None
    n = int(n)
    y, mo = n // 100 + 1911, n % 100
    if not (1 <= mo <= 12):
        return None
    return f"{y:04d}-{mo:02d}"


def account_key(account: str, currency: str, salt: str) -> str:
    digest = hmac.new(salt.encode("utf-8"), account.encode("utf-8"), hashlib.sha256).hexdigest()[:4]
    return f"esun:{last4(account) or '----'}:{currency}:{digest}"


def deposit_accounts(overview: dict[str, Any], salt: str, as_of: str) -> list[dict[str, Any]]:
    if not isinstance(overview, dict) or ("twDetails" not in overview and "frDetails" not in overview):
        raise EsunProtocolError("存款總覽缺少 twDetails／frDetails")
    out: list[dict[str, Any]] = []
    for row in overview.get("twDetails") or []:
        if not isinstance(row, dict):
            raise EsunProtocolError("twDetails 內容形狀不符")
        account = _s(row.get("account")).strip()
        if not account:
            continue
        balance = _num(row.get("amount"))
        if balance is None:
            raise EsunProtocolError("台幣帳戶缺少 amount")
        currency = _s(row.get("currency")).strip().upper() or "TWD"
        name = _s(row.get("aliasName")).strip() or _s(row.get("name")).strip() or _s(row.get("accountTypeName")).strip() or "臺幣帳戶"
        out.append(
            {
                "key": account_key(account, currency, salt),
                "label": f"{INSTITUTION} {name} …{last4(account)}",
                "bankId": "808",
                "last4": last4(account),
                "accountType": _s(row.get("accountType")),
                "currency": currency,
                "balance": balance,
                "available": None,
                "asOf": as_of,
            }
        )
    for row in overview.get("frDetails") or []:
        if not isinstance(row, dict):
            raise EsunProtocolError("frDetails 內容形狀不符")
        account = _s(row.get("account")).strip()
        if not account:
            continue
        currencies = row.get("currencyList") if isinstance(row.get("currencyList"), list) and row.get("currencyList") else [{"cur": row.get("currency"), "amount": row.get("amount")}]
        primary = _s((currencies[0] or {}).get("cur")).strip().upper() or "USD"
        name = _s(row.get("aliasName")).strip() or _s(row.get("name")).strip() or _s(row.get("accountTypeName")).strip() or "外幣帳戶"
        for entry in currencies:
            if not isinstance(entry, dict):
                raise EsunProtocolError("currencyList 內容形狀不符")
            currency = _s(entry.get("cur")).strip().upper() or primary
            balance = _num(entry.get("amount"))
            if balance is None:
                raise EsunProtocolError("外幣帳戶缺少 amount")
            out.append(
                {
                    "key": account_key(account, currency, salt),
                    "label": f"{INSTITUTION} {name} …{last4(account)}（{currency}）",
                    "bankId": "808",
                    "last4": last4(account),
                    "accountType": _s(row.get("accountType")),
                    "currency": currency,
                    "balance": balance,
                    "available": None,
                    "asOf": as_of,
                }
            )
    return out


def credit_cards(overview: dict[str, Any], detail: dict[str, Any], as_of: str) -> list[dict[str, Any]]:
    """跨卡合計的一張卡片負債。沒有任何卡就回空。"""
    if not isinstance(overview, dict) or not isinstance(detail, dict):
        raise EsunProtocolError("信用卡回應形狀不符")
    cards = [last4(_s(c.get("cardNo"))) for c in (detail.get("creditCardList") or []) if isinstance(c, dict) and _s(c.get("cardNo")).strip()]
    bills = [b for b in (overview.get("bills") or []) if isinstance(b, dict)]
    if not cards and not bills and overview.get("tamt") is None:
        return []
    current = bills[0] if bills else None
    statement = _num(current.get("tamt")) if current else _num(overview.get("tamt"))
    paid = _num(current.get("payam")) if current else None
    remaining: float | None
    if statement is None:
        remaining = None
    else:
        remaining = max(0.0, statement - (paid or 0.0))
    limit = _num(overview.get("trsam"))
    avail = _num(overview.get("useam"))
    period = bym6_period(current.get("bym6")) if current else None
    return [
        {
            "key": "esun:card:TWD",
            "label": f"{INSTITUTION}信用卡",
            "currency": _s((current or {}).get("cucid")).strip().upper() or "TWD",
            "billingPeriod": period,
            "statementAmount": statement,
            "minimumPayment": _num((current or {}).get("mimpy")) if current else _num(overview.get("mimpy")),
            "paidAmount": paid,
            "remainingDue": remaining,
            "paymentDueDate": compact_roc_date(overview.get("paydt")),
            "statementClosingDate": compact_roc_date(overview.get("intdt")),
            "creditLimit": limit,
            "availableCredit": avail,
            # 總已用額度（含未出帳）：上游拿它當餘額，這裡只供參考
            "outstanding": (limit - avail) if limit is not None and avail is not None else None,
            "cards": cards,
            "asOf": as_of,
        }
    ]
