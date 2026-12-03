"""集保 e 存摺回應的解析與遮罩。純函式，無 I/O。

**完整帳號只存在這個模組裡。** `settlement_accounts()` 吃 TSP006 的原始回應，吐出
只含末四碼與截斷 HMAC 的帳戶清單；上游 all-set-tw 把完整帳號塞進 sourceId 與
raw（違反它自己的文件），這裡不照抄。

外幣保留小數：上游對餘額一律 `Math.trunc`，USD 12.34 會變 12，這裡不照抄。
形狀不符一律 `TdccProtocolError`，不回 0（錯誤頁當成餘額 0 會讓資產憑空少一截）。
"""

from __future__ import annotations

import hashlib
import hmac
from typing import Any, Callable

# 集保交割帳戶常見的金融機構代碼（移植自上游 SETTLEMENT_BANK_NAMES）
BANK_NAMES: dict[str, str] = {
    "004": "台灣銀行",
    "005": "土地銀行",
    "006": "合作金庫銀行",
    "007": "第一銀行",
    "008": "華南銀行",
    "009": "彰化銀行",
    "011": "上海商銀",
    "012": "台北富邦銀行",
    "013": "國泰世華銀行",
    "016": "高雄銀行",
    "017": "兆豐銀行",
    "021": "花旗銀行",
    "048": "王道銀行",
    "050": "台灣企銀",
    "052": "渣打銀行",
    "053": "台中銀行",
    "054": "京城銀行",
    "081": "匯豐銀行",
    "101": "瑞興銀行",
    "102": "華泰銀行",
    "103": "新光銀行",
    "108": "陽信銀行",
    "118": "板信銀行",
    "147": "三信銀行",
    "700": "中華郵政",
    "803": "聯邦銀行",
    "805": "遠東銀行",
    "806": "元大銀行",
    "807": "永豐銀行",
    "808": "玉山銀行",
    "809": "凱基銀行",
    "810": "星展銀行",
    "812": "台新銀行",
    "815": "日盛銀行",
    "816": "安泰銀行",
    "822": "中國信託銀行",
    "823": "將來銀行",
    "824": "連線銀行",
    "826": "樂天銀行",
}


class TdccProtocolError(ValueError):
    """回應形狀跟預期不同：集保改版了，或拿到的是錯誤頁。"""


def bank_name(bank_id: str) -> str:
    return BANK_NAMES.get(bank_id, f"銀行代碼 {bank_id}")


def parse_number(value: Any) -> float:
    """"1,234.56" → 1234.56；空字串／None 視為形狀錯誤。"""
    if isinstance(value, bool):
        raise TdccProtocolError("金額欄位不是數字")
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        s = value.replace(",", "").strip()
        if s:
            try:
                return float(s)
            except ValueError as exc:
                raise TdccProtocolError(f"金額欄位無法解析：{value!r}") from exc
    raise TdccProtocolError("金額欄位缺失")


def parse_optional_number(value: Any) -> float | None:
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    return parse_number(value)


def account_key(bank_id: str, account_no: str, currency: str, salt: str) -> str:
    """穩定、不含完整帳號的 key。HMAC 的目的只是區分同銀行同末四碼同幣別的帳戶。"""
    last4 = account_no[-4:] if account_no else "----"
    digest = hmac.new(salt.encode("utf-8"), account_no.encode("utf-8"), hashlib.sha256).hexdigest()[:4]
    return f"tdcc:{bank_id}:{last4}:{currency}:{digest}"


def settlement_accounts(payload: dict[str, Any], salt: str, as_of: str) -> list[dict[str, Any]]:
    """TSP006 → 遮罩後的帳戶清單（形狀見 cash_sync_logic）。

    `isShow === false` 的帳戶（集保 App 裡被隱藏的）不列。
    """
    infos = payload.get("tspAccountInfos")
    if not isinstance(infos, list):
        raise TdccProtocolError("TSP006 回應缺少 tspAccountInfos")
    out: list[dict[str, Any]] = []
    for info in infos:
        if not isinstance(info, dict):
            raise TdccProtocolError("tspAccountInfos 內容形狀不符")
        bank_id = str(info.get("bankId") or "").strip()
        if not bank_id:
            raise TdccProtocolError("交割帳戶缺少 bankId")
        accounts = info.get("tspAccount")
        if accounts is None:
            continue
        if not isinstance(accounts, list):
            raise TdccProtocolError("tspAccount 不是陣列")
        for acct in accounts:
            if not isinstance(acct, dict):
                raise TdccProtocolError("tspAccount 內容形狀不符")
            if acct.get("isShow") is False:
                continue
            account_no = str(acct.get("accountNo") or "").strip()
            if not account_no:
                raise TdccProtocolError("交割帳戶缺少 accountNo")
            currency = str(acct.get("currency") or "TWD").strip().upper() or "TWD"
            balance = parse_number(acct.get("balanceAmt"))
            last4 = account_no[-4:]
            out.append(
                {
                    "key": account_key(bank_id, account_no, currency, salt),
                    "label": f"{bank_name(bank_id)}交割戶 …{last4}" + ("" if currency == "TWD" else f"（{currency}）"),
                    "bankId": bank_id,
                    "bankName": bank_name(bank_id),
                    "last4": last4,
                    "accountType": str(acct.get("accountType") or ""),
                    "currency": currency,
                    "balance": balance,
                    "available": parse_optional_number(acct.get("availableBalance")),
                    "asOf": as_of,
                }
            )
    return out


def login_needs_otp(result: dict[str, Any]) -> bool:
    """AU001 成功回應裡的旗標：新裝置或信箱未驗證都要走 OTP。"""
    return result.get("isDiffDevice") == "Y" or result.get("isEmailValid") == "N"


def otp_needs_sms(result: dict[str, Any]) -> bool:
    """AU015（email）之後還要簡訊那一段。"""
    return result.get("isMobileValid") == "N"


# --------------------------------------------------------------------------
# TR001：集保庫存（各券商）
# --------------------------------------------------------------------------

# TR001 的 items 是位置陣列（上游只解析了這幾格；其餘欄位意義不明）
IDX_SYMBOL, IDX_NAME, IDX_STOCK_TYPE, IDX_SHARES, IDX_DATE, IDX_CURRENCY, IDX_DATE2 = 0, 1, 6, 7, 18, 19, 21


def _at(item: list[Any], index: int) -> Any:
    return item[index] if len(item) > index else None


def stock_holdings(payload: dict[str, Any]) -> list[dict[str, Any]]:
    """TR001 → 每個券商帳戶 × 代號一列。券商帳號只留末四碼。

    集保的股數是**交割後的存摺數量**（T+2），沒有成本。融資、借券、在途部位會不會
    出現在這裡不明 —— 呼叫端只能拿它做對帳提示，不能拿來改 lot。
    """
    accounts = payload.get("accounts")
    if not isinstance(accounts, list):
        raise TdccProtocolError("TR001 回應缺少 accounts")
    out: list[dict[str, Any]] = []
    for acct in accounts:
        if not isinstance(acct, dict):
            raise TdccProtocolError("accounts 內容形狀不符")
        broker_no = str(acct.get("brokerNo") or "").strip()
        broker_account = str(acct.get("brokerAccount") or acct.get("acctSerNo") or "").strip()
        if not broker_no:
            raise TdccProtocolError("券商帳戶缺少 brokerNo")
        broker_name = str(acct.get("brokerName") or acct.get("broker") or "").strip()
        items = acct.get("items")
        if items is None:
            continue
        if not isinstance(items, list):
            raise TdccProtocolError("items 不是陣列")
        for item in items:
            if not isinstance(item, list):
                raise TdccProtocolError("items 內容不是位置陣列")
            symbol = str(_at(item, IDX_SYMBOL) or "").strip()
            if not symbol:
                continue
            shares_raw = _at(item, IDX_SHARES)
            if shares_raw in (None, ""):
                raise TdccProtocolError(f"集保持股 {symbol} 缺少股數欄位")
            shares = parse_number(shares_raw)
            stock_type = str(_at(item, IDX_STOCK_TYPE) or "")
            sec_type = "etf" if symbol.startswith("00") else ("fund" if stock_type == "12" else "stock")
            out.append(
                {
                    "brokerNo": broker_no,
                    "brokerAccountLast4": broker_account[-4:] if broker_account else "",
                    "brokerName": broker_name,
                    "symbol": symbol,
                    "name": str(_at(item, IDX_NAME) or symbol).strip() or symbol,
                    "securityType": sec_type,
                    "shares": shares,
                    "currency": str(_at(item, IDX_CURRENCY) or "TWD").strip().upper() or "TWD",
                    "asOf": str(_at(item, IDX_DATE2) or _at(item, IDX_DATE) or payload.get("lastServerTime") or "").strip(),
                }
            )
    return out


def guess_broker_code(broker_name: str, aliases: dict[str, str]) -> str:
    """從集保給的券商名稱猜 mywallet 的券商代碼：名稱包含某個別名就用它。猜不到回空字串。"""
    name = (broker_name or "").strip()
    if not name:
        return ""
    # 長的別名先比，「永豐金證券」要贏過「永豐」
    for alias in sorted(aliases, key=len, reverse=True):
        if alias and alias in name:
            return aliases[alias]
    return ""


def reconcile(
    holdings: list[dict[str, Any]],
    stocks: list[dict[str, Any]],
    broker_map: dict[str, str],
    *,
    normalize_broker: Callable[[Any], str],
    recent_symbols: set[str] | frozenset[str] = frozenset(),
    share_tolerance: float = 0.5,
) -> dict[str, Any]:
    """集保庫存 vs 本地 lot，**只比股數、只產報表**。

    `broker_map`：brokerNo → mywallet 券商代碼（使用者確認過的）。沒對應的券商整批標
    `unmapped-broker`。每一列的狀態：
    - match：股數一致
    - diff：股數不同
    - tdcc-only：集保有、本地沒有標這家券商的批次
    - local-only：本地標了這家券商、集保查無
    - untagged：這檔有未標記券商的批次，無法判斷歸屬（跟 sync.py 同一個保護）
    融資、借券、零股與 T+2 在途都可能造成差異，所以 `recentTrade` 只是註記，不判錯。
    """
    # 集保：依 (brokerNo, symbol) 加總（同券商多個帳戶合併）
    tdcc_by: dict[tuple[str, str], dict[str, Any]] = {}
    broker_names: dict[str, str] = {}
    for h in holdings:
        key = (h["brokerNo"], h["symbol"])
        broker_names.setdefault(h["brokerNo"], h.get("brokerName") or "")
        row = tdcc_by.setdefault(
            key, {"shares": 0.0, "name": h.get("name") or h["symbol"], "securityType": h.get("securityType")}
        )
        row["shares"] += float(h.get("shares") or 0)

    # 本地：依 (券商代碼, symbol) 加總；另記每檔有沒有未標記批次
    local_by: dict[tuple[str, str], float] = {}
    untagged_by_symbol: dict[str, float] = {}
    names: dict[str, str] = {}
    for s in stocks:
        symbol = str(s.get("symbol") or "")
        if not symbol:
            continue
        names[symbol] = str(s.get("name") or symbol)
        for lot in s.get("lots") or []:
            code = normalize_broker(lot.get("broker"))
            shares = float(lot.get("shares") or 0)
            if not code:
                untagged_by_symbol[symbol] = untagged_by_symbol.get(symbol, 0.0) + shares
            else:
                local_by[(code, symbol)] = local_by.get((code, symbol), 0.0) + shares

    rows: list[dict[str, Any]] = []
    seen_local: set[tuple[str, str]] = set()
    for (broker_no, symbol), t in sorted(tdcc_by.items()):
        code = broker_map.get(broker_no, "")
        row: dict[str, Any] = {
            "brokerNo": broker_no,
            "brokerName": broker_names.get(broker_no, ""),
            "broker": code,
            "symbol": symbol,
            "name": names.get(symbol) or t["name"],
            "securityType": t["securityType"],
            "tdccShares": t["shares"],
            "localShares": None,
            "untaggedShares": untagged_by_symbol.get(symbol, 0.0),
            "recentTrade": symbol in recent_symbols,
            "status": "unmapped-broker",
        }
        if code:
            local = local_by.get((code, symbol))
            seen_local.add((code, symbol))
            row["localShares"] = local
            if untagged_by_symbol.get(symbol):
                row["status"] = "untagged"
            elif local is None:
                row["status"] = "tdcc-only"
            elif abs(local - t["shares"]) <= share_tolerance:
                row["status"] = "match"
            else:
                row["status"] = "diff"
        rows.append(row)

    mapped_codes = {c for c in broker_map.values() if c}
    for (code, symbol), local in sorted(local_by.items()):
        if code not in mapped_codes or (code, symbol) in seen_local:
            continue
        broker_no = next((n for n, c in broker_map.items() if c == code), "")
        rows.append(
            {
                "brokerNo": broker_no,
                "brokerName": broker_names.get(broker_no, ""),
                "broker": code,
                "symbol": symbol,
                "name": names.get(symbol, symbol),
                "securityType": "etf" if symbol.startswith("00") else "stock",
                "tdccShares": None,
                "localShares": local,
                "untaggedShares": untagged_by_symbol.get(symbol, 0.0),
                "recentTrade": symbol in recent_symbols,
                "status": "untagged" if untagged_by_symbol.get(symbol) else "local-only",
            }
        )

    counts: dict[str, int] = {}
    for r in rows:
        counts[r["status"]] = counts.get(r["status"], 0) + 1
    brokers_out = [
        {"brokerNo": n, "brokerName": broker_names.get(n, ""), "broker": broker_map.get(n, "")}
        for n in sorted({h["brokerNo"] for h in holdings})
    ]
    return {"rows": rows, "counts": counts, "brokers": brokers_out}
