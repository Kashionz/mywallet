"""玉山新版網銀（/esb/）回應的解析與遮罩。純函式，無 I/O。完整帳號／卡號只存在這裡。

2026-09 起舊版行動網銀（indexMobile.jsp、fms01029、fcm01010）已關閉，端點都被轉到
新版網銀。新版的資料來源（見 esun_portal）：

- 存款：`mib-ctw-portal/ctw01/ctw01002/home/preQueryTWTransactionDetail`／`preQueryFR…`
  的 `resultBody`，每個帳號一份。台幣餘額在 `twCurrInfo.realBalance`；外幣是
  `currInfoList[]`（一個帳號多個幣別，各一列現金，小數保留）。
- 信用卡：網銀的卡片總覽（`ccmB1001/home/getCardOverview`，盡力而為）＋ 信用卡網站
  （iesc）的帳單摘要（`creditBill/getSummaryResult`）→ 一張跨卡合計的「卡片負債」。

**`balance` 缺值一律報錯，不當 0**。上游在這裡用 `?? 0` —— 查不到的帳戶會變成餘額 0
寫進現金，資產憑空少一截，而且看起來像真的。

**本期剩餘應繳是估計**：新版沒有「已繳金額」欄位，只有「本期已繳清」的旗標。
已繳清 → 0，否則 → 整期帳單金額。部分繳款看不出來（UI 會講）。
"""

from __future__ import annotations

import hashlib
import hmac
import re
from datetime import date as date_cls
from typing import Any

INSTITUTION = "玉山銀行"


class EsunProtocolError(ValueError):
    """回應形狀跟預期不同。"""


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
    return digits[-4:] if len(digits) >= 4 else (value or "")[-4:]


def account_key(account: str, currency: str, salt: str) -> str:
    """跟舊版同一個算法：同一個帳號、同一個幣別，改接新版後 key 不變，綁定不必重做。"""
    digest = hmac.new(salt.encode("utf-8"), account.encode("utf-8"), hashlib.sha256).hexdigest()[:4]
    return f"esun:{last4(account) or '----'}:{currency}:{digest}"


def portal_date(value: Any) -> str | None:
    """'YYYY-MM-DD'／'YYYY/MM/DD'／'YYYYMMDD'／民國 '0YYYMMDD'／'YYYMMDD' → 'YYYY-MM-DD'。

    信用卡網站的帳單摘要實際回的是 'YYYYMMDD'（2026-09 實測），不是上游寫的格式。"""
    text = _s(value).strip()
    m = re.match(r"^(\d{4})[-/](\d{1,2})[-/](\d{1,2})", text) or re.match(r"^((?:19|20)\d{2})(\d{2})(\d{2})$", text)
    if m:
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    else:
        m = re.match(r"^0?(\d{3})(\d{2})(\d{2})$", text)
        if not m:
            return None
        y, mo, d = int(m.group(1)) + 1911, int(m.group(2)), int(m.group(3))
    if not (1 <= mo <= 12 and 1 <= d <= 31):
        return None
    return f"{y:04d}-{mo:02d}-{d:02d}"


def bill_period(value: Any) -> str | None:
    """'YYYYMM' 或民國 'YYYMM' → 'YYYY-MM'。"""
    text = re.sub(r"\D", "", _s(value))
    if len(text) == 6:
        y, mo = int(text[:4]), int(text[4:])
    elif len(text) == 5:
        y, mo = int(text[:3]) + 1911, int(text[3:])
    else:
        return None
    return f"{y:04d}-{mo:02d}" if 1 <= mo <= 12 else None


def _account_name(body: dict[str, Any], account: str, fallback: str) -> str:
    for row in (body.get("twAccountList") or []) + (body.get("frAccountList") or []):
        if isinstance(row, dict) and _s(row.get("accountNo")).strip() == account:
            alias = _s(row.get("accountAlias")).strip()
            if alias:
                return alias
    return _s(body.get("accountAlias")).strip() or fallback


def deposit_accounts(tw_bodies: list[dict[str, Any]], fr_bodies: list[dict[str, Any]], salt: str, as_of: str) -> list[dict[str, Any]]:
    """每個 body 是一個帳號的 preQuery `resultBody`（`demandDeptAcc` 是那個帳號）。"""
    out: list[dict[str, Any]] = []
    seen: set[str] = set()

    def add(account: str, currency: str, balance: float, label: str) -> None:
        key = account_key(account, currency, salt)
        if key in seen:
            return
        seen.add(key)
        out.append(
            {
                "key": key,
                "label": label,
                "bankId": "808",
                "last4": last4(account),
                "accountType": "",
                "currency": currency,
                "balance": balance,
                # 新版只有一個餘額欄位，看不出是帳面還是可用
                "available": None,
                "asOf": as_of,
            }
        )

    for body in tw_bodies:
        body = _rec(body)
        account = _s(body.get("demandDeptAcc")).strip()
        if not account:
            raise EsunProtocolError("台幣存款缺少帳號（demandDeptAcc）")
        balance = _num(_rec(body.get("twCurrInfo")).get("realBalance"))
        if balance is None:
            raise EsunProtocolError("台幣帳戶缺少餘額（twCurrInfo.realBalance）")
        name = _account_name(body, account, "臺幣帳戶")
        add(account, "TWD", balance, f"{INSTITUTION} {name} …{last4(account)}")

    for body in fr_bodies:
        body = _rec(body)
        account = _s(body.get("demandDeptAcc")).strip()
        if not account:
            raise EsunProtocolError("外幣存款缺少帳號（demandDeptAcc）")
        rows = body.get("currInfoList")
        if not isinstance(rows, list):
            raise EsunProtocolError("外幣帳戶缺少幣別清單（currInfoList）")
        name = _account_name(body, account, "外幣帳戶")
        # 空清單 = 這個外幣帳戶目前沒有任何幣別的餘額。上游會拿台幣總額硬湊一列，這裡不湊
        for row in rows:
            row = _rec(row)
            currency = _s(row.get("currency")).strip().upper()
            if not currency:
                raise EsunProtocolError("外幣餘額缺少幣別")
            balance = _num(row.get("totalAmount"))
            if balance is None:
                raise EsunProtocolError(f"外幣帳戶 {currency} 缺少餘額（totalAmount）")
            add(account, currency, balance, f"{INSTITUTION} {name} …{last4(account)}（{currency}）")
    return out


def _paid_flag(value: Any) -> bool:
    return value is True or _s(value).strip().upper() in ("Y", "TRUE")


def overview_unposted_problem(overview: dict[str, Any] | None, overview_error: str | None) -> str | None:
    """總覽為什麼沒有下期未入帳。有數字回 None。原因裡只有錯誤碼與**欄位名稱**，沒有任何值。"""
    if overview is None:
        return f"卡片總覽沒有回應（{overview_error or '未知原因'}）"
    ov = _rec(overview)
    nxt = [_rec(r) for r in (ov.get("nextStatement") or []) if isinstance(r, dict)]
    if not nxt:
        return "卡片總覽裡沒有下期帳單（nextStatement）；有的欄位：" + "、".join(sorted(ov.keys())[:20])
    row = next((r for r in nxt if _s(r.get("currency")).upper() == "TWD"), nxt[0])
    if _num(row.get("unpostedAmount")) is None:
        return "下期帳單裡沒有未入帳金額（unpostedAmount）；有的欄位：" + "、".join(sorted(row.keys())[:20])
    return None


def shape(value: Any, depth: int = 0) -> Any:
    """除錯用的形狀：dict 留鍵名、list 留第一個元素的形狀、字串只留格式（數字→9、字母→a）。
    **不含任何值**：金額、日期、卡號都只剩「長什麼樣子」。"""
    if depth > 6:
        return "…"
    if isinstance(value, dict):
        return {str(k): shape(v, depth + 1) for k, v in list(value.items())[:40]}
    if isinstance(value, list):
        return [shape(value[0], depth + 1), f"×{len(value)}"] if value else []
    if isinstance(value, bool) or value is None:
        return type(value).__name__
    if isinstance(value, (int, float)):
        return "num"
    text = re.sub(r"[0-9]", "9", str(value))
    text = re.sub(r"[A-Za-z]", "a", text)
    return "".join(ch if ord(ch) < 128 else "字" for ch in text)[:24]


def credit_cards(
    overview: dict[str, Any] | None,
    bill: dict[str, Any] | None,
    period: str | None,
    card_nos: list[str],
    as_of: str,
) -> list[dict[str, Any]]:
    """跨卡合計的一張卡片負債。

    - `overview`：網銀卡片總覽的 `resultBody`（盡力而為，可能 None）。
    - `bill`：信用卡網站帳單摘要的 `body.billInfo`（沒有帳單期別時 None）。
    - `period`：最近一期帳單的期別（`getLastBillYearMonth`）。
    兩邊都沒有任何帳單資料 → 回空（沒有信用卡，或還沒有帳單）。
    """
    ov = _rec(overview)
    bi = _rec(bill)
    current = [_rec(r) for r in (ov.get("currentStatement") or []) if isinstance(r, dict)]
    cur = next((r for r in current if _s(r.get("currency")).upper() == "TWD"), current[0] if current else {})
    totals = [_rec(r) for r in (bi.get("billTotalInfoList") or []) if isinstance(r, dict)]
    mins = [_rec(r) for r in (bi.get("minimumPaymentInfoList") or []) if isinstance(r, dict)]

    statement = _num(cur.get("totalAmountDue"))
    if statement is None and totals:
        statement = _num(totals[0].get("billTotalAmount"))
    if statement is None and not bi and not cur:
        return []
    minimum = _num(cur.get("minimumAmountDue"))
    if minimum is None and mins:
        minimum = _num(mins[0].get("minimumPaymentAmount"))
    paid_off = _paid_flag(bi.get("isBillPaidShow"))
    remaining: float | None
    if statement is None:
        remaining = None
    else:
        remaining = 0.0 if paid_off else max(0.0, statement)
    nxt = [_rec(r) for r in (ov.get("nextStatement") or []) if isinstance(r, dict)]
    unposted = _num(next((r for r in nxt if _s(r.get("currency")).upper() == "TWD"), nxt[0] if nxt else {}).get("unpostedAmount"))
    currency = (_s(cur.get("currency")) or (_s(totals[0].get("billTotalCurrency")) if totals else "")).strip().upper() or "TWD"
    return [
        {
            "key": "esun:card:TWD",
            "label": f"{INSTITUTION}信用卡",
            "currency": currency if len(currency) == 3 else "TWD",
            "billingPeriod": bill_period(period),
            "statementAmount": statement,
            "minimumPayment": minimum,
            # 新版沒有已繳金額：只知道繳清了沒
            "paidAmount": None,
            "paidOff": paid_off,
            "remainingDue": remaining,
            "remainingDueEstimated": True,
            "paymentDueDate": portal_date(ov.get("currentStatementPaymentDueDate")) or portal_date(bi.get("paymentDueDate")),
            # 用這一期的結帳日（上游拿「下一期」的結帳日優先，兩期混在一起）
            "statementClosingDate": portal_date(bi.get("billDate")),
            "creditLimit": None,
            "availableCredit": None,
            # 本期帳單 ＋ 下期未入帳：總已用的參考值，不是 balance 的口徑
            "outstanding": (statement or 0.0) + unposted if statement is not None and unposted is not None else None,
            # 下期未入帳：網銀卡片總覽自己算好的數字（總覽沒抓到是 None，不當 0）
            "unpostedAmount": unposted,
            "cards": sorted({last4(c) for c in card_nos if last4(c)}),
            "asOf": as_of,
        }
    ]


# --------------------------------------------------------------------------
# 刷卡明細
# --------------------------------------------------------------------------


def _year(value: Any, fallback: int) -> int:
    text = _s(value).strip()
    if re.fullmatch(r"\d{3}", text):
        return int(text) + 1911
    if re.fullmatch(r"\d{4}", text):
        return int(text)
    return fallback


def _month_day(detail: dict[str, Any]) -> tuple[int, int] | None:
    m = re.match(r"^\s*(\d{1,2})/(\d{1,2})", _s(detail.get("transTime")))
    if not m:
        digits = re.sub(r"\D", "", _s(detail.get("transMonthDay")))
        m = re.fullmatch(r"(\d{2})(\d{2})", digits)
    if not m:
        return None
    mo, d = int(m.group(1)), int(m.group(2))
    return (mo, d) if 1 <= mo <= 12 and 1 <= d <= 31 else None


def _posting(detail: dict[str, Any], year: int, txn_month: int) -> str | None:
    digits = re.sub(r"\D", "", _s(detail.get("postingMonthDay")))
    if len(digits) != 4:
        return None
    mo, d = int(digits[:2]), int(digits[2:])
    if not (1 <= mo <= 12 and 1 <= d <= 31):
        return None
    # 12/30 刷、1/2 入帳：入帳在隔年
    return f"{year + (1 if mo < txn_month else 0):04d}-{mo:02d}-{d:02d}"


# 授權到入帳最多幾天（實測 0～7 天；留一點餘裕）
POSTING_WINDOW_DAYS = 10


def _iso_to_date(value: str) -> date_cls | None:
    try:
        return date_cls.fromisoformat(value)
    except (TypeError, ValueError):
        return None


def _key(r: dict[str, Any]) -> tuple[Any, ...]:
    return (r["date"], r["time"], r["merchant"], r["amount"], r["currency"], r["card"])


def _undouble(group: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], bool]:
    """一個分組裡**每一種**列都出現偶數次 → 整份被串接了兩遍，每種留一半。回傳 (列, 有沒有減半)。

    2026-09 實測：未入帳刷卡明細的 9 月分組 26 列＝13 列 ×2（350 元 4 列＝實際 2 筆）。減半後
    合計剛好等於玉山 App 的「下期未入帳」；改成「一樣的只留一筆」會把真的刷兩次的吃掉。
    只要有一種是奇數次，就不是串接兩遍，原樣保留。"""
    counts: dict[tuple[Any, ...], int] = {}
    for r in group:
        counts[_key(r)] = counts.get(_key(r), 0) + 1
    if len(group) < 2 or any(n % 2 for n in counts.values()):
        return group, False
    kept: dict[tuple[Any, ...], int] = {}
    out = []
    for r in group:
        k = _key(r)
        if kept.get(k, 0) < counts[k] // 2:
            kept[k] = kept.get(k, 0) + 1
            out.append(r)
    return out, True


def _merge_repeated_groups(rows: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """未入帳刷卡明細的重複：分組內整份串接兩遍的先減半（`_undouble`），不同分組之間一模一樣
    的列再只算一次。同一個分組裡的一般重複保留 —— 同一天同一家刷兩次同樣的金額是真的兩筆。
    回傳 (列, 每個分組的摘要)；摘要只有筆數與旗標，給除錯用。"""
    groups: dict[int, list[dict[str, Any]]] = {}
    for r in rows:
        groups.setdefault(r["_group"], []).append(r)
    summary: list[dict[str, Any]] = []
    cleaned: list[dict[str, Any]] = []
    for g in sorted(groups):
        kept, halved = _undouble(groups[g])
        summary.append({"group": g, "rows": len(groups[g]), "kept": len(kept), "halved": halved})
        cleaned.extend(kept)
    per_group: dict[tuple[Any, ...], dict[int, list[dict[str, Any]]]] = {}
    order: list[tuple[Any, ...]] = []
    for r in cleaned:
        k = _key(r)
        if k not in per_group:
            per_group[k] = {}
            order.append(k)
        per_group[k].setdefault(r["_group"], []).append(r)
    out: list[dict[str, Any]] = []
    for k in order:
        out.extend(max(per_group[k].values(), key=len))
    return out, summary


def unbilled_structure(body: dict[str, Any] | None) -> list[dict[str, Any]]:
    """除錯用：未入帳刷卡明細每個分組的結構，**不含任何值**。

    每一種列（同日期、同商店、同金額、同卡）給一個代號 `k0`、`k1`…（照第一次出現的順序），
    分組列出它的年月與每一列的代號和消費月份。看得出同一份列有沒有被串接兩遍、分期款落在
    哪一組 —— 去重規則要照這個改，不能用猜的。"""
    codes: dict[tuple[Any, ...], str] = {}
    out: list[dict[str, Any]] = []
    for month in _rec(body).get("transList") or []:
        month = _rec(month)
        rows: list[str] = []
        months: list[int | None] = []
        for detail in month.get("transDetailList") or []:
            detail = _rec(detail)
            md = _month_day(detail)
            amount = _num(detail.get("paymentAmount"))
            if amount is None:
                amount = _num(detail.get("transAmount"))
            key = (md, amount, _s(detail.get("merchantName")).strip(), last4(_s(detail.get("cardNo"))))
            codes.setdefault(key, f"k{len(codes)}")
            rows.append(codes[key])
            months.append(md[0] if md else None)
        out.append({"year": _s(month.get("year")), "month": _s(month.get("month")), "rows": rows, "rowMonths": months})
    return out


def card_transactions(
    history: list[dict[str, Any]] | None,
    realtime: dict[str, Any] | None,
    today: str,
    unbilled: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """近一年明細（`creditLastYear/getFilterResult` 各頁的 body）＋ 未入帳 → 一份清單，新到舊。

    未入帳有兩個來源，`unbilled` 優先：
    - `unbilled`：信用卡網站的「未入帳刷卡明細」（`creditUnposted/getDetailResult`）。玉山自己
      整理好的清單，玉山 App 的「下期未入帳」就是它的合計 —— 直接用，不配對。
    - `realtime`：「即時消費紀錄」（`realTime/getDetailResult`）。那是**刷卡授權**，已入帳的也會
      列，要自己跟明細配對掉（下面的規則），會有誤差。`unbilled` 拿不到時才用。

    - `amount` 正數＝消費、負數＝退款／回饋（`positiveTrans: false`）。
    - 日期：分組的年月是**帳單月**，消費月份比它大就是前一年（1 月帳單裡的 12/30）；
      推出來的日期晚於今天也往前一年（年底查到的未入帳沒有年份）。
    - 未入帳那筆已經出現在明細裡（同金額、入帳日在授權日後 10 天內，一對一）就不重複列。
    - 金額讀不到的列略過，不當 0。
    """
    ty, tm, td = (int(x) for x in today.split("-"))
    out: list[dict[str, Any]] = []

    def rows(body: dict[str, Any] | None, unposted: bool) -> list[dict[str, Any]]:
        got: list[dict[str, Any]] = []
        for group_no, month in enumerate(_rec(body).get("transList") or []):
            month = _rec(month)
            group_year = _year(month.get("year"), ty)
            group_month = int(_num(month.get("month")) or 0)
            for detail in month.get("transDetailList") or []:
                detail = _rec(detail)
                md = _month_day(detail)
                raw = _num(detail.get("paymentAmount"))
                if raw is None:
                    raw = _num(detail.get("transAmount"))
                if raw is None:
                    raw = _num(detail.get("amount"))
                if md is None or raw is None:
                    continue
                mo, d = md
                year = group_year - 1 if group_month and mo > group_month else group_year
                if (year, mo, d) > (ty, tm, td):
                    year -= 1
                # 有 positiveTrans 旗標的（近一年明細、即時紀錄）以旗標為準；未入帳刷卡明細沒有這個
                # 旗標、退款直接是負數 —— 取絕對值的話退款會變成消費
                flag = detail.get("positiveTrans")
                amount = -abs(raw) if flag is False else abs(raw) if flag is True else raw
                currency = (_s(detail.get("paymentCurrency")) or _s(detail.get("currency")) or "TWD").strip().upper()
                foreign_ccy = _s(detail.get("transCurrency")).strip().upper()
                foreign_amt = _num(detail.get("transAmount"))
                clock = re.search(r"(\d{1,2}:\d{2})(?::\d{2})?", _s(detail.get("transTime")))
                status_name = _s(detail.get("statusName")).strip()
                is_unposted = unposted or status_name == "未入帳" or (not status_name and _s(detail.get("status")) == "N")
                got.append(
                    {
                        "_group": group_no,
                        "date": f"{year:04d}-{mo:02d}-{d:02d}",
                        "time": clock.group(1) if clock else None,
                        "postingDate": None if is_unposted else _posting(detail, year, mo),
                        "merchant": _s(detail.get("merchantName")).strip() or "玉山信用卡交易",
                        "amount": amount,
                        "currency": currency if len(currency) == 3 else "TWD",
                        "foreignAmount": abs(foreign_amt) if foreign_ccy and foreign_ccy != currency and foreign_amt is not None else None,
                        "foreignCurrency": foreign_ccy if foreign_ccy and foreign_ccy != currency else None,
                        "card": last4(_s(detail.get("cardNo"))) or None,
                        "status": "unposted" if is_unposted else "posted",
                    }
                )
        return got

    posted: list[dict[str, Any]] = []
    for page in history or []:
        posted.extend(rows(page, False))
    # 即時紀錄是「刷卡授權」：日期是授權日、名稱常是支付通道（LINEPAY*…）；明細是入帳後的
    # 樣子：日期是入帳日（實測晚 0～7 天）、名稱換成特店。所以配對只比金額，入帳日要落在
    # 授權日當天到 POSTING_WINDOW_DAYS 天內，而且一對一：同額刷兩次、只入帳一筆時，另一筆仍列出來。
    # 只比同一天的話（舊規則），9/11 授權、9/17 入帳的 5,190 會同時出現在兩邊，未入帳多算一大截。
    unmatched = list(range(len(posted)))
    fresh = []
    if unbilled is not None:
        fresh, _ = _merge_repeated_groups(rows(unbilled, True))
        realtime = None
        # 近一年明細也會列還沒入帳的消費（statusName「未入帳」）—— 跟未入帳刷卡明細是同一批。
        # 未入帳以後者為準（它才有分期款），前者的未入帳列不再列，否則每筆算兩次
        # （2026-09 實測：9 月 13 筆在兩邊各一份，下期未入帳多算 12,116）
        posted = [r for r in posted if r["status"] == "posted"]
        unmatched = list(range(len(posted)))
    for r in sorted(rows(realtime, True), key=lambda x: x["date"]):
        auth = _iso_to_date(r["date"])
        hit = None
        for n, k in enumerate(unmatched):
            p = posted[k]
            if abs(p["amount"] - r["amount"]) < 0.005:
                gap = (_iso_to_date(p["date"]) - auth).days if auth else None
                if gap is not None and 0 <= gap <= POSTING_WINDOW_DAYS:
                    hit = n
                    break
        if hit is not None:
            unmatched.pop(hit)
            continue
        fresh.append(r)
    out = posted + fresh
    for r in out:
        r.pop("_group", None)
    # 同一天同商店同金額刷兩次是真的兩筆：id 帶上出現的序號
    counts: dict[str, int] = {}
    for r in out:
        base = f"{r['status']}|{r['date']}|{r['time']}|{r['merchant']}|{r['amount']}|{r['card']}"
        n = counts.get(base, 0)
        counts[base] = n + 1
        r["id"] = "tx-" + hashlib.sha256(f"{base}|{n}".encode("utf-8")).hexdigest()[:12]
    out.sort(key=lambda r: (r["date"], r["time"] or ""), reverse=True)
    return out
