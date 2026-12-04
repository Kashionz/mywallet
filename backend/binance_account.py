"""幣安現貨帳戶唯讀查詢；憑證只在本機使用。"""

from __future__ import annotations

import hashlib
import hmac
import math
import time
from typing import Any
from urllib.parse import urlencode

import requests

ACCOUNT_URL = "https://api.binance.com/api/v3/account"


class BinanceAccountError(Exception):
    """帳戶查詢失敗；不可把失敗當成空倉。"""


def parse_balances(payload: Any) -> list[dict[str, Any]]:
    if not isinstance(payload, dict) or not isinstance(payload.get("balances"), list):
        raise BinanceAccountError("幣安帳戶回應格式不正確，持倉未變更")
    positions = []
    for row in payload["balances"]:
        if not isinstance(row, dict):
            raise BinanceAccountError("幣安餘額格式不正確，持倉未變更")
        symbol = str(row.get("asset") or "").strip().upper()
        try:
            shares = float(row["free"]) + float(row["locked"])
        except (KeyError, TypeError, ValueError) as exc:
            raise BinanceAccountError("幣安餘額格式不正確，持倉未變更") from exc
        if not symbol or not math.isfinite(shares) or shares < 0:
            raise BinanceAccountError("幣安餘額格式不正確，持倉未變更")
        if shares > 0:
            positions.append({"symbol": symbol, "shares": shares})
    return positions


def positions(api_key: str, secret_key: str) -> list[dict[str, Any]]:
    if not api_key or not secret_key:
        raise BinanceAccountError("請先設定幣安唯讀 API Key 與 Secret Key")
    query = urlencode({"recvWindow": 5000, "timestamp": int(time.time() * 1000)})
    signature = hmac.new(secret_key.encode(), query.encode(), hashlib.sha256).hexdigest()
    try:
        response = requests.get(
            f"{ACCOUNT_URL}?{query}&signature={signature}",
            headers={"X-MBX-APIKEY": api_key},
            timeout=8,
            allow_redirects=False,
        )
        response.raise_for_status()
        if response.status_code != 200:
            raise BinanceAccountError("幣安帳戶回應狀態不正確，持倉未變更")
        return parse_balances(response.json())
    except (requests.RequestException, ValueError) as exc:
        # 不輸出 URL、header、回應內容；URL 含簽章，錯誤內容可能含敏感資訊。
        raise BinanceAccountError(_describe(exc)) from exc


def _describe(exc: Exception) -> str:
    """查詢失敗的原因，翻成一句看得懂的話（只看狀態碼與幣安的數字錯誤碼，不碰內容）。"""
    if isinstance(exc, requests.HTTPError) and exc.response is not None:
        status = exc.response.status_code
        code = None
        try:
            code = (exc.response.json() or {}).get("code")
        except ValueError:
            pass
        if code == -1021:
            return "這台電腦的時間跟幣安差太多，請校正系統時間後再試"
        if status in (401, 403) or code in (-2014, -2015, -1022):
            return "幣安拒絕了這組 API Key，請確認金鑰、讀取權限與 IP 白名單"
        if status in (418, 429):
            return "幣安暫時限制查詢次數，請稍後再試"
        if status >= 500:
            return "幣安暫時無法回應，請稍後再試"
        return f"幣安回應錯誤（{status}），請稍後再試"
    if isinstance(exc, requests.Timeout):
        return "連線幣安逾時，請稍後再試"
    if isinstance(exc, requests.ConnectionError):
        return "連不上幣安，請確認網路"
    if isinstance(exc, ValueError):
        return "幣安回應的格式不正確，請稍後再試"
    return "幣安帳戶查詢失敗，請稍後再試"
