"""國泰世華網銀的解析與遮罩。純函式，無 I/O。完整帳號只存在這裡。

資料來源（見 `cathay_portal`，移植自 all-set-tw 的國泰連接器，MIT）：

- 存款：臺幣存款總覽頁 `B0101_DepInq` 的畫面。每個帳號是一顆文字為帳號的按鈕，往上找到
  含 `$` 的那一列，第一個 `$` 金額是餘額、第二個是可用餘額。**只有台幣**（上游也是）。
- 信用卡：帳單總覽頁 `C0101_BillOverview` 的畫面文字（末四碼、額度、繳款截止日、應繳金額、
  「無需繳費」）＋ 帳單 API `C_BILL_Q_HistoryBillList`（各期結帳日與金額）＋
  `C_BILL_Q_RecentBillDetail`（各期已出帳明細）。國泰的額度是各卡共用，合成一張卡片負債。

**讀不到一律報錯，不當 0**。上游在這裡用 `parseInt(...) || 0`：畫面改版時餘額與應繳會
安靜地變成 0 寫進去，看起來像真的。
"""

from __future__ import annotations

import hashlib
import hmac
import re
from typing import Any

INSTITUTION = "國泰世華"
CARD_KEY = "cathay:card:TWD"


class CathayProtocolError(ValueError):
    """畫面或回應的形狀跟預期不同。"""


def _s(value: Any) -> str:
    return value if isinstance(value, str) else ("" if value is None else str(value))


def _rec(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _num(value: Any) -> float | None:
    """數字或含千分位／幣別符號的字串 → float。空、非數字 → None（不是 0）。"""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    text = re.sub(r"[^0-9.\-]", "", _s(value))
    if not text or text in ("-", ".", "-."):
        return None
    try:
        return float(text)
    except ValueError:
        return None


def last4(value: str) -> str:
    digits = re.sub(r"\D", "", value or "")
    return digits[-4:] if len(digits) >= 4 else ""


def account_key(account: str, currency: str, salt: str) -> str:
    digest = hmac.new(salt.encode("utf-8"), account.encode("utf-8"), hashlib.sha256).hexdigest()[:4]
    return f"cathay:{last4(account) or '----'}:{currency}:{digest}"


def iso_date(value: Any) -> str | None:
    """'YYYY/MM/DD'、'YYYY-MM-DD'、'YYYY-MM-DDTHH:MM…'、'YYYYMMDD' → 'YYYY-MM-DD'。"""
    text = _s(value).strip()
    m = re.match(r"^(\d{4})[-/]?(\d{2})[-/]?(\d{2})", text)
    if not m:
        return None
    y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if not (1 <= mo <= 12 and 1 <= d <= 31):
        return None
    return f"{y:04d}-{mo:02d}-{d:02d}"


# --------------------------------------------------------------------------
# 存款
# --------------------------------------------------------------------------


def deposit_accounts(rows: list[dict[str, Any]], salt: str, as_of: str) -> list[dict[str, Any]]:
    """`rows`：存款總覽頁擷取的 `{acctNo, typeName, amounts: ["$12,345", "$12,000"]}`。"""
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in rows:
        row = _rec(row)
        account = re.sub(r"\D", "", _s(row.get("acctNo")))
        if len(account) < 10:
            raise CathayProtocolError("存款總覽的帳號格式不對")
        amounts = [a for a in (row.get("amounts") or []) if _num(a) is not None]
        if not amounts:
            raise CathayProtocolError(f"帳號 …{last4(account)} 讀不到餘額")
        key = account_key(account, "TWD", salt)
        if key in seen:
            continue
        seen.add(key)
        name = re.sub(r"[●\s]+", " ", _s(row.get("typeName"))).strip() or "臺幣帳戶"
        out.append(
            {
                "key": key,
                "label": f"{INSTITUTION} {name} …{last4(account)}",
                "bankId": "013",
                "last4": last4(account),
                "accountType": "",
                "currency": "TWD",
                "balance": _num(amounts[0]),
                "available": _num(amounts[1]) if len(amounts) > 1 else None,
                "asOf": as_of,
            }
        )
    return out


# --------------------------------------------------------------------------
# 信用卡
# --------------------------------------------------------------------------


def parse_overview(text: str) -> dict[str, Any]:
    """帳單總覽頁的 `document.body.innerText` → 摘要。只抓得到的欄位才有值，缺的是 None。"""
    text = text or ""
    cards = sorted(set(re.findall(r"卡片末四碼[：:]\s*(\d{4})", text)))
    no_payment = "無需繳費" in text
    unpaid = None
    if not no_payment:
        m = re.search(r"(?:本期)?(?:應繳|未繳)(?:總)?(?:金額|餘額)?[\s\S]{0,20}?(?:TWD|NT\$|\$)?\s*([\d,]+)", text)
        unpaid = _num(m.group(1)) if m else None
    due = re.search(r"繳款截止日[\s\S]{0,10}?(\d{4}[/-]\d{2}[/-]\d{2})", text)
    limit = re.search(r"永久信用額度\s*(?:TWD\s*)?([\d,]+)", text)
    avail = re.search(r"剩餘可用額度[\s\S]{0,20}?(?:TWD\s*)?([\d,]+)", text)
    return {
        "cards": cards,
        "noPaymentNeeded": no_payment,
        "unpaid": unpaid,
        "paymentDueDate": iso_date(due.group(1)) if due else None,
        "creditLimit": _num(limit.group(1)) if limit else None,
        "availableCredit": _num(avail.group(1)) if avail else None,
    }


def credit_cards(overview: dict[str, Any], bills: list[dict[str, Any]] | None, as_of: str) -> list[dict[str, Any]]:
    """合成一張卡片負債。總覽頁沒有任何卡 → 空（沒有國泰信用卡）。

    `balance` 口徑是**本期剩餘應繳**：「無需繳費」→ 0；否則用總覽頁的應繳金額。總覽頁讀不到
    應繳時退回最新一期帳單金額並標 `remainingDueEstimated`；兩邊都沒有就報錯（不當 0）。
    """
    ov = _rec(overview)
    if not ov.get("cards"):
        return []
    latest = _rec((bills or [None])[0]) if bills else {}
    statement = _num(latest.get("twdAmount")) if latest else None
    estimated = False
    if ov.get("noPaymentNeeded"):
        remaining: float | None = 0.0
    elif ov.get("unpaid") is not None:
        remaining = float(ov["unpaid"])
    elif statement is not None:
        remaining, estimated = max(0.0, statement), True
    else:
        raise CathayProtocolError("信用卡總覽讀不到本期應繳金額")
    closing = iso_date(latest.get("billDate")) if latest else None
    return [
        {
            "key": CARD_KEY,
            "label": f"{INSTITUTION}信用卡",
            "currency": "TWD",
            "billingPeriod": closing[:7] if closing else None,
            "statementAmount": statement,
            "minimumPayment": None,
            "paidAmount": None,
            "paidOff": bool(ov.get("noPaymentNeeded")),
            "remainingDue": remaining,
            "remainingDueEstimated": estimated,
            "paymentDueDate": ov.get("paymentDueDate"),
            "statementClosingDate": closing,
            "creditLimit": ov.get("creditLimit"),
            "availableCredit": ov.get("availableCredit"),
            "outstanding": None,
            # 國泰沒有未入帳消費的資料來源
            "unpostedAmount": None,
            "cards": list(ov.get("cards") or []),
            "asOf": as_of,
        }
    ]


def card_transactions(months: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    """各期帳單明細（`{billDate, sections: twdBillDetailInfo[]}`）→ 已出帳的刷卡清單，新到舊。

    - 每區 `{detailType, tradeData: [{consumeDate, transDesc, amount, currency}]}`；
      `LastBillAmount`（上期結轉）不是交易，略過。
    - `amount` 正數＝消費、負數＝退款／繳款（國泰的正負跟這裡的慣例相同）。
    - 國泰沒有未入帳（即時）消費的端點：這裡全部都是 `posted`。
    """
    out: list[dict[str, Any]] = []
    for month in months or []:
        month = _rec(month)
        bill_date = iso_date(month.get("billDate"))
        for section in month.get("sections") or []:
            section = _rec(section)
            if _s(section.get("detailType")) == "LastBillAmount":
                continue
            for trade in section.get("tradeData") or []:
                trade = _rec(trade)
                amount = _num(trade.get("amount"))
                if not amount:
                    continue
                raw_date = _s(trade.get("consumeDate"))
                date = iso_date(raw_date) or bill_date
                if not date:
                    continue
                clock = re.search(r"[T ](\d{2}:\d{2})", raw_date)
                currency = _s(trade.get("currency")).strip().upper() or "TWD"
                out.append(
                    {
                        "date": date,
                        "time": clock.group(1) if clock else None,
                        "postingDate": None,
                        "merchant": _s(trade.get("transDesc")).strip() or "國泰信用卡消費",
                        "amount": amount,
                        "currency": currency if len(currency) == 3 else "TWD",
                        "foreignAmount": None,
                        "foreignCurrency": None,
                        "card": last4(_s(trade.get("cardNo"))) or None,
                        "status": "posted",
                        "statementDate": bill_date,
                    }
                )
    counts: dict[str, int] = {}
    for r in out:
        base = f"{r['statementDate']}|{r['date']}|{r['merchant']}|{r['amount']}"
        n = counts.get(base, 0)
        counts[base] = n + 1
        r["id"] = "tx-" + hashlib.sha256(f"cathay|{base}|{n}".encode("utf-8")).hexdigest()[:12]
    out.sort(key=lambda r: (r["date"], r["time"] or ""), reverse=True)
    return out
