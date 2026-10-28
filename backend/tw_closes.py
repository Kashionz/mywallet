"""台股收盤價（本機專屬，雲端容器沒有這個檔）。

券商即時報價（`MarketDataHub`）沒給出正價格時才用這裡。來源是交易所公布的
**最新一個交易日**整市場收盤，各打一次、不需帳號：

- 上市：證交所網站 `STOCK_DAY_ALL`（CSV），失敗才退到證交所 OpenAPI 的同名端點。
  OpenAPI 版更新很慢，到隔天凌晨還停在前一個交易日，不能當主來源。
- 上櫃：櫃買 `tpex_mainboard_daily_close_quotes`（上市檔都對到就不打）

報告日是台北今天，就是當日收盤；今天還沒收盤、或今天休市，同一份資料就是
最後一個交易日的收盤。盤中券商有即時價時不會進到這裡。

**抓不到就回 None，不回 0。** `compute()` 才退回成本價。上一筆成功的整表在
`STALE_SECONDS` 內沿用，交易所抖一下不該讓市值跳回成本。
"""

from __future__ import annotations

import threading
import time
from datetime import date
from typing import Any

TSE_URL = "https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY_ALL?response=csv"
TSE_OPENAPI_URL = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL"
TPEX_URL = "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes"
HEADERS = {"User-Agent": "Mozilla/5.0 (mywallet)"}

TIMEOUT = 15
# 收盤一天變一次。五分鐘內不重抓整張表；抓失敗時沿用六小時內的成功結果。
CACHE_SECONDS = 300
STALE_SECONDS = 6 * 60 * 60

_lock = threading.Lock()
# market → {"at": 上次嘗試, "ok": 上次成功, "rows": {代碼: 報價}}
_cache: dict[str, dict[str, Any]] = {}


def _num(value: Any, *, signed: bool = False) -> float | None:
    """正數。`signed` 才接受 0 與負數（漲跌）。價格用預設，0 與負數都不是成交價。"""
    if isinstance(value, bool):
        return None
    if isinstance(value, str):
        value = value.strip().replace(",", "")
        if not value:
            return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if number != number:  # NaN
        return None
    if not signed and number <= 0:
        return None
    return number


def roc_date(value: Any) -> str | None:
    """民國年月日 `1151008` → `2026-10-08`。格式不對回 None。"""
    text = str(value or "").strip()
    if len(text) < 7 or not text[:7].isdigit():
        return None
    try:
        return date(int(text[:3]) + 1911, int(text[3:5]), int(text[5:7])).isoformat()
    except ValueError:
        return None


def _quote(row: dict[str, Any], source: str) -> dict[str, Any] | None:
    """一列收盤 → 跟券商報價相同形狀的 dict。沒有正的收盤價回 None。"""
    if source == "twse":
        symbol = str(row.get("Code") or "").strip()
        name = str(row.get("Name") or "").strip()
        close = _num(row.get("ClosingPrice"))
        change = _num(row.get("Change"), signed=True)
        opened = _num(row.get("OpeningPrice"))
        high = _num(row.get("HighestPrice"))
        low = _num(row.get("LowestPrice"))
        label = "證交所收盤價"
    else:
        symbol = str(row.get("SecuritiesCompanyCode") or "").strip()
        name = str(row.get("CompanyName") or "").strip()
        close = _num(row.get("Close"))
        change = _num(row.get("Change"), signed=True)
        opened = _num(row.get("Open"))
        high = _num(row.get("High"))
        low = _num(row.get("Low"))
        label = "櫃買收盤價"
    day = roc_date(row.get("Date"))
    if not symbol or close is None or day is None:
        return None
    previous = round(close - change, 4) if change is not None else None
    if previous is not None and previous <= 0:
        previous = None
    change_pct = None
    if change is not None and previous:
        change_pct = round(change / previous * 100, 2)
    return {
        "symbol": symbol,
        "name": name or None,
        "price": close,
        "previousClose": previous,
        "change": round(change, 4) if change is not None else None,
        "changePercent": change_pct,
        "openPrice": opened,
        "highPrice": high,
        "lowPrice": low,
        "isClose": True,
        "date": day,
        "source": source,
        "sourceLabel": label,
        "updatedAt": time.time(),
    }


def parse_rows(payload: Any, source: str) -> dict[str, dict[str, Any]] | None:
    """整表 JSON。不是非空陣列（錯誤頁、空表）回 None，呼叫端才會沿用上一筆。"""
    if not isinstance(payload, list) or not payload:
        return None
    out: dict[str, dict[str, Any]] = {}
    for row in payload:
        if not isinstance(row, dict):
            continue
        quote = _quote(row, source)
        if quote is not None:
            out[str(quote["symbol"])] = quote
    return out or None


# 證交所網站 CSV 的中文表頭 → OpenAPI 的欄位名，之後共用 `_quote`。
TSE_CSV_FIELDS = {
    "日期": "Date",
    "證券代號": "Code",
    "證券名稱": "Name",
    "開盤價": "OpeningPrice",
    "最高價": "HighestPrice",
    "最低價": "LowestPrice",
    "收盤價": "ClosingPrice",
    "漲跌價差": "Change",
}


def csv_rows(text: Any) -> list[dict[str, str]] | None:
    """證交所網站的 CSV → OpenAPI 形狀的列。表頭對不上（錯誤頁、改版）回 None。"""
    import csv
    import io

    if not isinstance(text, str) or not text.strip():
        return None
    reader = csv.reader(io.StringIO(text.lstrip("\ufeff")))
    header = next(reader, None)
    if not header:
        return None
    names = [TSE_CSV_FIELDS.get(h.strip()) for h in header]
    if not {"Date", "Code", "ClosingPrice"} <= set(names):
        return None
    rows: list[dict[str, str]] = []
    for line in reader:
        if len(line) < len(names):
            continue
        rows.append({name: value for name, value in zip(names, line) if name})
    return rows


def _get(url: str) -> Any:
    import requests

    resp = requests.get(url, headers=HEADERS, timeout=TIMEOUT)
    resp.raise_for_status()
    return resp.json()


def _get_text(url: str) -> str:
    import requests

    resp = requests.get(url, headers=HEADERS, timeout=TIMEOUT)
    resp.raise_for_status()
    return resp.content.decode("utf-8")


def _fetch(market: str) -> dict[str, dict[str, Any]] | None:
    """抓一次整表。上市先抓網站 CSV，壞掉或空的才退到 OpenAPI。"""
    if market == "tpex":
        return parse_rows(_get(TPEX_URL), market)
    try:
        rows = parse_rows(csv_rows(_get_text(TSE_URL)), market)
    except Exception as exc:
        print(f"[mywallet] 證交所網站收盤價取價失敗，改用 OpenAPI：{exc}")
        rows = None
    if rows is not None:
        return rows
    return parse_rows(_get(TSE_OPENAPI_URL), market)


def _load(market: str) -> dict[str, dict[str, Any]]:
    now = time.time()
    with _lock:
        entry = _cache.get(market) or {}
        if now - float(entry.get("at") or 0) < CACHE_SECONDS:
            if now - float(entry.get("ok") or 0) <= STALE_SECONDS:
                return dict(entry.get("rows") or {})
            return {}

    label = "上市" if market == "twse" else "上櫃"
    fetched: dict[str, dict[str, Any]] | None
    try:
        fetched = _fetch(market)
    except Exception as exc:  # 網路、HTTP、JSON 壞掉都一樣：這次沒有新收盤
        print(f"[mywallet] {label}收盤價取價失敗：{exc}")
        fetched = None

    with _lock:
        entry = _cache.setdefault(market, {})
        entry["at"] = now
        if fetched is not None:
            entry["ok"] = now
            entry["rows"] = fetched
        if now - float(entry.get("ok") or 0) <= STALE_SECONDS:
            return dict(entry.get("rows") or {})
        return {}


def quotes(symbols: list[str]) -> dict[str, dict[str, Any] | None]:
    """代碼 → 收盤報價或 None。先上市，對不到的才查上櫃。"""
    wanted: list[str] = []
    for raw in symbols:
        symbol = str(raw or "").strip()
        if symbol and symbol not in wanted:
            wanted.append(symbol)
    out: dict[str, dict[str, Any] | None] = {symbol: None for symbol in wanted}
    if not wanted:
        return out

    listed = _load("twse")
    missing = [symbol for symbol in wanted if symbol not in listed]
    otc = _load("tpex") if missing else {}
    for symbol in wanted:
        quote = listed.get(symbol) or otc.get(symbol)
        if quote is not None:
            out[symbol] = dict(quote)
    return out


def clear_cache() -> None:
    with _lock:
        _cache.clear()
