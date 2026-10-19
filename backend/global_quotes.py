"""美股、英股與加密貨幣的報價（本機專屬，雲端容器沒有這個檔）。

富邦與永豐的行情只有台灣市場（永豐的交易所只有 TSE／OTC／OES／TAIFEX／TIM；
富邦走 Fugle 的台股行情），所以這兩類改抓免費的公開來源，不需要帳號：

- 美股：Yahoo Finance 的 chart API（`/v8/finance/chart/{代碼}`），一檔一個請求。
  即時價用 `range=1d`；7 日走勢的日 K 用 `range=10d`。類股的 `.` 只在請求時
  換成 `-`（`BRK.B` → `BRK-B`），庫存代碼不動。
- 英股：同一個 Yahoo API，代碼加倫敦的 `.L`（`VALU` → `VALU.L`）。倫敦同一檔常有
  USD、GBP、GBp（便士）好幾條交易線，這裡只認 USD 線：Yahoo 回報的 `currency`
  不是 USD 就當作沒報價（英鎊價當美元算，市值會差三成；便士價會差一百倍）。
- 加密貨幣：Binance 的 24 小時行情（`/api/v3/ticker/24hr`），對 USDT 報價，
  這裡當成 USD。穩定幣本身（USDT、USDC…）固定 1。

回傳的形狀跟 `MarketDataHub.quotes()` 一樣（price / change / previousClose /
開高低 / date / source / sourceLabel），鍵是 `portfolio.quote_key()`
（`US:AAPL`、`UK:VALU`、`CRYPTO:BTC`），`compute()` 直接吃。

**抓不到就回 None，不回 0。** compute() 會退回成本價並標 `hasLivePrice: false`，
畫面上看得出來是估算。上一筆成功的報價在 `STALE_SECONDS` 內沿用（網路抖一下
不該讓市值跳回成本價）。

失敗也記進快取時間：離線時每 `CACHE_SECONDS` 才重試一次，snapshot 不會每一輪
都卡在逾時上。
"""

from __future__ import annotations

import math
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Any

import portfolio

YAHOO_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
BINANCE_URL = "https://api.binance.com/api/v3/ticker/24hr"
BINANCE_KLINES_URL = "https://api.binance.com/api/v3/klines"
# Yahoo 沒帶瀏覽器的 User-Agent 會回 429
HEADERS = {"User-Agent": "Mozilla/5.0 (mywallet)"}

TIMEOUT = 5
CACHE_SECONDS = 60
STALE_SECONDS = 30 * 60

STABLECOINS = frozenset({"USDT", "USDC", "FDUSD", "DAI", "TUSD", "USDP"})

TAIPEI = timezone(timedelta(hours=8))

_lock = threading.Lock()
# key → {"at": 上次嘗試的時間, "ok": 上次成功的時間, "quote": 上次成功的報價}
_cache: dict[str, dict[str, Any]] = {}


def _num(value: Any) -> float | None:
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    return n if n == n else None  # NaN → None


def _last(values: Any) -> float | None:
    """indicators 陣列的最後一個有值的元素（盤中最後一根可能是 null）。"""
    if not isinstance(values, list):
        return None
    for v in reversed(values):
        n = _num(v)
        if n is not None:
            return n
    return None


# ── 解析（純函式） ────────────────────────────────────────────────────


def _currency_ok(meta: dict[str, Any], expect: str | None) -> bool:
    """Yahoo 有回報幣別、而且跟持股的計價幣別不同 → 不能用（GBP、GBp 不是 USD）。"""
    actual = str(meta.get("currency") or "").strip()
    return not expect or not actual or actual == expect


def parse_yahoo(
    payload: dict[str, Any], now: float | None = None, expect_currency: str | None = None
) -> dict[str, Any] | None:
    """Yahoo chart API（range=1d）→ 報價 dict。格式不對、幣別對不上回 None。

    `chartPreviousClose` 在 range=1d 時是前一個交易日的收盤。
    """
    try:
        result = payload["chart"]["result"][0]
        meta = result["meta"]
    except (KeyError, IndexError, TypeError):
        return None
    if not isinstance(meta, dict) or not _currency_ok(meta, expect_currency):
        return None

    price = _num(meta.get("regularMarketPrice"))
    if price is None or price <= 0:
        return None
    prev = _num(meta.get("chartPreviousClose"))
    if prev is None:
        prev = _num(meta.get("previousClose"))
    change = round(price - prev, 4) if prev else None
    change_pct = round(change / prev * 100, 2) if prev and change is not None else None

    quote_block: dict[str, Any] = {}
    try:
        quote_block = result["indicators"]["quote"][0] or {}
    except (KeyError, IndexError, TypeError):
        pass

    # 報價日期用交易所當地時間（美東的 9/23 收盤，台北已經是 9/24）
    date = None
    ts = _num(meta.get("regularMarketTime"))
    offset = _num(meta.get("gmtoffset")) or 0
    if ts:
        date = datetime.fromtimestamp(ts + offset, tz=timezone.utc).date().isoformat()

    is_close = None
    regular = (meta.get("currentTradingPeriod") or {}).get("regular") or {}
    start, end = _num(regular.get("start")), _num(regular.get("end"))
    if start and end:
        t = time.time() if now is None else now
        is_close = not (start <= t < end)

    return {
        "price": price,
        "name": str(meta.get("longName") or meta.get("shortName") or "").strip() or None,
        "change": change,
        "changePercent": change_pct,
        "previousClose": prev,
        "openPrice": _last(quote_block.get("open")),
        "highPrice": _num(meta.get("regularMarketDayHigh")) or _last(quote_block.get("high")),
        "lowPrice": _num(meta.get("regularMarketDayLow")) or _last(quote_block.get("low")),
        "isClose": is_close,
        "date": date,
        # ETF／EQUITY：美股手續費分 ETF 與個股（portfolio.quote_is_etf）
        "instrumentType": str(meta.get("instrumentType") or "").strip().upper() or None,
        "source": "yahoo",
        "sourceLabel": "Yahoo Finance",
    }


def yahoo_symbol(symbol: str, market: str = portfolio.MARKET_US) -> str:
    """持股代碼 → Yahoo 代碼。美股類股用連字號（`BRK.B` → `BRK-B`）；
    英股加倫敦的後綴（`VALU` → `VALU.L`）。"""
    sym = str(symbol or "").strip().upper()
    if str(market or "").strip().upper() == portfolio.MARKET_UK:
        sym = sym.removesuffix(".L")
        return f"{sym}.L" if sym else ""
    return sym.replace(".", "-")


def _market_label(market: str) -> str:
    return "英股" if str(market or "").strip().upper() == portfolio.MARKET_UK else "美股"


def _exchange_day(ts: float, offset: float) -> str | None:
    """K 棒時間加交易所時差，得到當地日期。跟 `parse_yahoo` 的報價日同一條算法。"""
    try:
        return datetime.fromtimestamp(ts + offset, tz=timezone.utc).date().isoformat()
    except (OverflowError, OSError, ValueError):
        return None


def parse_yahoo_daily_closes(
    payload: Any, now: float | None = None, expect_currency: str | None = None
) -> list[tuple[str, float]] | None:
    """Yahoo 日 K → `[(交易所當地日, 收盤)]`。形狀不對、幣別對不上回 None。

    收盤用未還原的 `indicators.quote[0].close`。正規盤還沒結束的那一根丟掉：
    盤中價由即時報價記進當天，不能當成收盤寫進歷史。
    """
    try:
        result = payload["chart"]["result"][0]
        meta = result["meta"]
        timestamps = result["timestamp"]
        closes = result["indicators"]["quote"][0]["close"]
    except (KeyError, IndexError, TypeError):
        return None
    if not isinstance(meta, dict) or not isinstance(timestamps, list) or not isinstance(closes, list):
        return None
    if not _currency_ok(meta, expect_currency):
        return None

    offset = _num(meta.get("gmtoffset")) or 0
    open_session_day = None
    regular = (meta.get("currentTradingPeriod") or {}).get("regular") or {}
    start, end = _num(regular.get("start")), _num(regular.get("end"))
    if start is not None and end is not None:
        t = time.time() if now is None else now
        if start <= t < end:
            open_session_day = _exchange_day(start, offset)

    out: list[tuple[str, float]] = []
    for ts_raw, close_raw in zip(timestamps, closes):
        ts = _num(ts_raw)
        close = _num(close_raw)
        if ts is None or close is None or close <= 0:
            continue
        day = _exchange_day(ts, offset)
        if day is None or day == open_session_day:
            continue
        out.append((day, close))
    return out


def parse_binance(row: dict[str, Any]) -> dict[str, Any] | None:
    """Binance 24hr ticker 的一列 → 報價 dict。"""
    if not isinstance(row, dict):
        return None
    price = _num(row.get("lastPrice"))
    if price is None or price <= 0:
        return None
    close_ms = _num(row.get("closeTime"))
    date = (
        datetime.fromtimestamp(close_ms / 1000, tz=TAIPEI).date().isoformat() if close_ms else None
    )
    return {
        "price": price,
        "name": None,
        "change": _num(row.get("priceChange")),
        "changePercent": _num(row.get("priceChangePercent")),
        # 24 小時滾動：「昨收」是 24 小時前的價，跟「今日漲跌」同一個基準
        "previousClose": _num(row.get("openPrice")) or _num(row.get("prevClosePrice")),
        "openPrice": _num(row.get("openPrice")),
        "highPrice": _num(row.get("highPrice")),
        "lowPrice": _num(row.get("lowPrice")),
        # 加密貨幣沒有收盤
        "isClose": False,
        "date": date,
        "source": "binance",
        "sourceLabel": "Binance",
    }


def stablecoin_quote(symbol: str) -> dict[str, Any]:
    return {
        "price": 1.0,
        "name": None,
        "change": 0.0,
        "changePercent": 0.0,
        "previousClose": 1.0,
        "openPrice": 1.0,
        "highPrice": 1.0,
        "lowPrice": 1.0,
        "isClose": False,
        "date": datetime.now(TAIPEI).date().isoformat(),
        "source": "binance",
        "sourceLabel": "穩定幣（固定 1 USD）",
    }


# ── 抓取 ──────────────────────────────────────────────────────────────


def _get(url: str, params: dict[str, Any] | None = None) -> Any:
    import requests

    resp = requests.get(url, params=params, headers=HEADERS, timeout=TIMEOUT)
    resp.raise_for_status()
    return resp.json()


def _fetch_us(symbol: str, market: str = portfolio.MARKET_US) -> dict[str, Any] | None:
    """美股與英股（都走 Yahoo）。英股的幣別不是 USD 就不給價。"""
    sym = yahoo_symbol(symbol, market)
    if not sym:
        return None
    label = _market_label(market)
    try:
        payload = _get(YAHOO_URL.format(symbol=sym), {"range": "1d", "interval": "1d"})
    except Exception as exc:  # 網路、HTTP 錯誤、JSON 壞掉都一樣：這一檔沒報價
        print(f"[mywallet] {label} {symbol} 取價失敗：{exc}")
        return None
    quote = parse_yahoo(payload, expect_currency=portfolio.quote_currency(market))
    if quote is None:
        print(f"[mywallet] {label} {symbol}（{sym}）沒有可用的 USD 報價")
    return quote


def us_daily_closes(
    symbol: str, now: float | None = None, market: str = portfolio.MARKET_US
) -> list[tuple[str, float]] | None:
    """公開 Yahoo 日 K，供美股／英股 7 日走勢回填。查詢失敗、格式或幣別不對回 None，不捏造價格。"""
    sym = yahoo_symbol(symbol, market)
    if not sym:
        return None
    label = _market_label(market)
    try:
        payload = _get(YAHOO_URL.format(symbol=sym), {"range": "10d", "interval": "1d"})
        parsed = parse_yahoo_daily_closes(
            payload,
            now=time.time() if now is None else now,
            expect_currency=portfolio.quote_currency(market),
        )
    except Exception as exc:
        print(f"[mywallet] {label} {symbol} 日 K 取價失敗：{exc}")
        return None
    if parsed is None:
        print(f"[mywallet] {label} {symbol} 日 K 格式或幣別不對")
        return None
    return parsed


def _fetch_crypto(symbols: list[str]) -> dict[str, dict[str, Any] | None]:
    """幣種 → 報價。一次批次查；只要有一個交易對不存在 Binance 就整批 400，
    那時改成逐一查，查不到的那一個回 None。"""
    out: dict[str, dict[str, Any] | None] = {}
    need = []
    for sym in symbols:
        if sym in STABLECOINS:
            out[sym] = stablecoin_quote(sym)
        else:
            need.append(sym)
    if not need:
        return out

    pairs = {f"{sym}USDT": sym for sym in need}

    def one(pair: str) -> dict[str, Any] | None:
        try:
            return parse_binance(_get(BINANCE_URL, {"symbol": pair}))
        except Exception as exc:
            print(f"[mywallet] 加密貨幣 {pairs[pair]} 取價失敗：{exc}")
            return None

    try:
        import json

        rows = _get(BINANCE_URL, {"symbols": json.dumps(list(pairs), separators=(",", ":"))})
        by_pair = {str(r.get("symbol")): r for r in rows if isinstance(r, dict)}
        for pair, sym in pairs.items():
            out[sym] = parse_binance(by_pair.get(pair) or {})
    except Exception:
        for pair, sym in pairs.items():
            out[sym] = one(pair)
    return out


def parse_binance_daily_closes(payload: Any) -> list[tuple[str, float]]:
    """台北時區的日 K 開盤日、收盤價；無效資料略過，由回填層排除今天的未收 K。"""
    if not isinstance(payload, list):
        return []
    closes: list[tuple[str, float]] = []
    for row in payload:
        if not isinstance(row, list) or len(row) < 5:
            continue
        opened = _num(row[0])
        close = _num(row[4])
        if opened is None or opened <= 0 or close is None or not math.isfinite(close) or close <= 0:
            continue
        try:
            day = datetime.fromtimestamp(opened / 1000, tz=TAIPEI).date().isoformat()
        except (OverflowError, OSError, ValueError):
            continue
        closes.append((day, close))
    return closes


def crypto_daily_closes(symbol: str) -> list[tuple[str, float]] | None:
    """公開 Binance 日 K，供持有幣種的 7 日走勢回填；查詢失敗不捏造價格。"""
    sym = symbol.strip().upper()
    if sym in STABLECOINS:
        return []
    try:
        payload = _get(BINANCE_KLINES_URL, {"symbol": f"{sym}USDT", "interval": "1d", "timeZone": "8", "limit": 8})
        return parse_binance_daily_closes(payload)
    except Exception as exc:
        print(f"[mywallet] 加密貨幣 {sym} 日 K 取價失敗：{exc}")
        return None


def quotes(stocks: list[dict[str, Any]]) -> dict[str, dict[str, Any] | None]:
    """portfolio 的 stocks → {quote_key: 報價或 None}，只處理美股、英股與加密貨幣。"""
    wanted: dict[str, tuple[str, str]] = {}
    for s in stocks:
        market = str(s.get("market") or "").strip().upper()
        symbol = str(s.get("symbol") or "").strip().upper()
        if not symbol or portfolio.is_tw_market(market):
            continue
        wanted[portfolio.quote_key(symbol, market)] = (market, symbol)
    if not wanted:
        return {}

    now = time.time()
    with _lock:
        due = [k for k in wanted if now - float((_cache.get(k) or {}).get("at") or 0) >= CACHE_SECONDS]

    if due:
        yahoo = [k for k in due if wanted[k][0] in (portfolio.MARKET_US, portfolio.MARKET_UK)]
        crypto = [wanted[k][1] for k in due if wanted[k][0] == portfolio.MARKET_CRYPTO]
        fetched: dict[str, dict[str, Any] | None] = {}
        with ThreadPoolExecutor(max_workers=4) as pool:
            crypto_job = pool.submit(_fetch_crypto, crypto) if crypto else None
            yahoo_jobs = {k: pool.submit(_fetch_us, wanted[k][1], wanted[k][0]) for k in yahoo}
            for key, job in yahoo_jobs.items():
                fetched[key] = job.result()
            if crypto_job is not None:
                for sym, q in crypto_job.result().items():
                    fetched[portfolio.quote_key(sym, portfolio.MARKET_CRYPTO)] = q

        with _lock:
            for key in due:
                entry = _cache.setdefault(key, {})
                entry["at"] = now
                q = fetched.get(key)
                if q is not None:
                    entry["ok"] = now
                    entry["quote"] = q

    out: dict[str, dict[str, Any] | None] = {}
    with _lock:
        for key in wanted:
            entry = _cache.get(key) or {}
            fresh = entry.get("quote") and now - float(entry.get("ok") or 0) <= STALE_SECONDS
            out[key] = dict(entry["quote"]) if fresh else None
    return out


def instrument_type(symbol: str, market: str) -> str | None:
    """海外股的 Yahoo 類型（ETF／EQUITY），持股視窗試算手續費用。走 `quotes()` 的快取；
    查不到回 None。"""
    key = portfolio.quote_key(symbol, market)
    q = quotes([{"symbol": symbol, "market": market}]).get(key)
    return q.get("instrumentType") if q else None


def clear_cache() -> None:
    with _lock:
        _cache.clear()
