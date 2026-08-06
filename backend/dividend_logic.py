"""已領股息與待領股息：parse / preview / apply / summarize / build_reward。

純函式，無檔案與 DB I/O。本機與雲端共用（容器 COPY）。
只 import 標準庫。

不變條件：
1. 實領 amount > 0，入指定台幣現金帳戶，並加到該檔 stock.dividends。
2. 必須指定現金帳戶（台幣）。
3. 刪除紀錄不還原現金與累計 —— 不在本模組。
4. 待領（DividendReward）只記股票＋金額，不動現金；領取再走 apply。
"""

from __future__ import annotations

import time
from datetime import date
from typing import Any, Callable

NewId = Callable[[str], str]


class DividendError(ValueError):
    """使用者輸入或持倉狀態問題；端點轉 400。"""


def _num(value: Any, default: float = 0.0) -> float:
    try:
        n = float(value)
    except (TypeError, ValueError):
        return default
    return n if n == n and n not in (float("inf"), float("-inf")) else default


def _today() -> str:
    return date.today().isoformat()


def _clean_date(raw: Any) -> str:
    text = str(raw or "").strip()
    if not text:
        return _today()
    try:
        return date.fromisoformat(text).isoformat()
    except ValueError as exc:
        raise DividendError("日期格式要是 YYYY-MM-DD") from exc


def parse(payload: dict[str, Any]) -> dict[str, Any]:
    amount = _num(payload.get("amount"))
    if amount <= 0:
        raise DividendError("實領金額要大於 0")

    cash_id = str(payload.get("cashId") or "").strip()
    if not cash_id:
        raise DividendError("請指定入帳的台幣現金帳戶")

    stock_id = str(payload.get("stockId") or "").strip()
    symbol = str(payload.get("symbol") or "").strip()
    if not stock_id and not symbol:
        raise DividendError("請選擇股票")

    return {
        "date": _clean_date(payload.get("date")),
        "stockId": stock_id,
        "symbol": symbol,
        "cashId": cash_id,
        "amount": amount,
        "note": str(payload.get("note") or "").strip(),
    }


def parse_reward(payload: dict[str, Any]) -> dict[str, Any]:
    """待領：只要股票與金額，不選帳戶、不填日期。"""
    amount = _num(payload.get("amount"))
    if amount <= 0:
        raise DividendError("金額要大於 0")

    stock_id = str(payload.get("stockId") or "").strip()
    symbol = str(payload.get("symbol") or "").strip()
    if not stock_id and not symbol:
        raise DividendError("請選擇股票")

    return {
        "stockId": stock_id,
        "symbol": symbol,
        "amount": amount,
        "note": str(payload.get("note") or "").strip(),
    }


def _find_stock(data: dict[str, Any], stock_id: str, symbol: str) -> dict[str, Any] | None:
    stocks = data.get("stocks") or []
    if stock_id:
        for s in stocks:
            if isinstance(s, dict) and str(s.get("id") or "") == stock_id:
                return s
    if symbol:
        for s in stocks:
            if isinstance(s, dict) and str(s.get("symbol") or "").strip() == symbol:
                return s
    return None


def _find_cash(data: dict[str, Any], cash_id: str) -> dict[str, Any] | None:
    for c in data.get("cash") or []:
        if isinstance(c, dict) and str(c.get("id") or "") == cash_id:
            return c
    return None


def preview_from_data(data: dict[str, Any], payload: dict[str, Any]) -> dict[str, Any]:
    """表單試算，不寫入。"""
    p = parse(payload)
    stock = _find_stock(data, p["stockId"], p["symbol"])
    cash = _find_cash(data, p["cashId"])
    warning = ""
    if stock is None:
        warning = "找不到這檔持股"
    elif cash is None:
        warning = "找不到現金帳戶"
    elif str(cash.get("currency") or "TWD").upper() != "TWD":
        warning = "股息入帳只支援台幣帳戶"
    div_before = _num((stock or {}).get("dividends"))
    cash_before = _num((cash or {}).get("amount"))
    return {
        "date": p["date"],
        "stockId": str((stock or {}).get("id") or p["stockId"]),
        "symbol": str((stock or {}).get("symbol") or p["symbol"]),
        "name": str((stock or {}).get("name") or ""),
        "cashId": p["cashId"],
        "cashInstitution": str((cash or {}).get("institution") or ""),
        "amount": round(p["amount"], 4),
        "dividendsBefore": round(div_before, 4),
        "dividendsAfter": round(div_before + p["amount"], 4),
        "cashBefore": round(cash_before, 4),
        "cashAfter": round(cash_before + p["amount"], 4),
        "warning": warning,
        "note": p["note"],
    }


def apply_to_data(
    data: dict[str, Any],
    payload: dict[str, Any],
    *,
    new_id: NewId,
) -> dict[str, Any]:
    """就地改 stock.dividends 與 cash；回傳完整紀錄列。"""
    p = parse(payload)
    stock = _find_stock(data, p["stockId"], p["symbol"])
    if stock is None:
        raise DividendError("找不到這檔持股")

    cash = _find_cash(data, p["cashId"])
    if cash is None:
        raise DividendError("找不到現金帳戶")
    if str(cash.get("currency") or "TWD").upper() != "TWD":
        raise DividendError("股息入帳只支援台幣帳戶")

    amount = round(p["amount"], 4)
    stock["dividends"] = round(_num(stock.get("dividends")) + amount, 4)
    cash["amount"] = round(_num(cash.get("amount")) + amount, 4)

    return {
        "dividend": {
            "id": new_id("div"),
            "ts": round(time.time()),
            "date": p["date"],
            "stockId": str(stock.get("id") or ""),
            "symbol": str(stock.get("symbol") or ""),
            "name": str(stock.get("name") or stock.get("symbol") or ""),
            "cashId": p["cashId"],
            "cashInstitution": str(cash.get("institution") or ""),
            "amount": amount,
            "note": p["note"],
        }
    }


def summarize(rows: list[dict[str, Any]]) -> dict[str, Any]:
    total = 0.0
    for r in rows or []:
        if isinstance(r, dict):
            total += _num(r.get("amount"))
    return {
        "count": len(rows or []),
        "totalAmount": round(total, 2),
    }


def build_reward_from_data(
    data: dict[str, Any],
    payload: dict[str, Any],
    *,
    new_id: NewId,
) -> dict[str, Any]:
    """驗證持股後組一筆待領列（不改 data）。"""
    p = parse_reward(payload)
    stock = _find_stock(data, p["stockId"], p["symbol"])
    if stock is None:
        raise DividendError("找不到這檔持股")
    return {
        "id": new_id("dvr"),
        "ts": round(time.time()),
        "stockId": str(stock.get("id") or ""),
        "symbol": str(stock.get("symbol") or ""),
        "name": str(stock.get("name") or stock.get("symbol") or ""),
        "amount": round(p["amount"], 4),
        "note": p["note"],
    }


def claim_payload_from_reward(reward: dict[str, Any], cash_id: str) -> dict[str, Any]:
    """待領 → apply 用的 payload：今天、全額、指定台幣帳戶。"""
    return {
        "date": _today(),
        "stockId": str(reward.get("stockId") or ""),
        "symbol": str(reward.get("symbol") or ""),
        "cashId": str(cash_id or "").strip(),
        "amount": _num(reward.get("amount")),
        "note": str(reward.get("note") or "").strip(),
    }
