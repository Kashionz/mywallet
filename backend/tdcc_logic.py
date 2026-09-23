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
from typing import Any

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
