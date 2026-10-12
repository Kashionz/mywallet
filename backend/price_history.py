"""個股迷你走勢圖（sparkline）用的每日收盤價。**本機專屬。**

存在 `price_history.json`（跟 history.py 同一個資料目錄，尊重
`MYWALLET_DATA_DIR`），形狀是 `{"version": 1, "prices": {代碼: {日期: 價格}}}`。

規則：

- **只在有真的價格時記錄**：台股券商報價須有 `connection.activeProvider`；
  證交所／櫃買收盤（`priceSource` 為 `twse`／`tpex`）、美股（`category` 為
  `usStock`，或 `priceSource` 為 `yahoo`）與加密貨幣的公開行情不依賴券商登入。
  每檔都須 `hasLivePrice`。成本價估算寫進來只會畫出一條假平線。
- **每檔每天最多一筆。** 日期優先用報價自己的交易日（`quoteDate`），拿不到才
  用台北的今天 —— 週末開著 App 時報價回的是週五的收盤，記成週六會多出一段
  假平線。
- **台股在台北 09:00 開盤前、標著今天的報價不算數**：那只可能是昨收／參考價（富邦
  盤前回今天的日期、價格退回昨收），記下來的話那天沒開 App 盤中就會永遠留著
  一個假的「今天收盤」。美股不套這條，交易日用報價自己的 `quoteDate`
  （交易所當地日）。
- 同一天每次 snapshot 都覆寫那一筆（最後一次為準），收盤後留下的就是收盤價。
  值沒變就不寫檔。
- 只留約 `KEEP_DAYS` 天，寫檔時順便修剪。
- 檔案不存在或內容壞掉 → 當作空的，下一次寫入整份重寫（顯示用資料）。**讀檔
  本身失敗**（防毒掃描鎖檔之類）→ 這一輪不寫 —— 拿空的去寫會把整份歷史蓋掉。

`series()` 取最近 n 點（舊 → 新），少於 2 點的代碼不給 —— 前端缺值就不畫線，
不要補 0。

**共用模組（portfolio / fees / brokers / *_logic）不得 import 本檔** —— 雲端容器
裡沒有它。雲端要的 sparklines 由 agent 放在 envelope 裡推上去、原樣疊回 snapshot。
"""

from __future__ import annotations

import json
import math
import os
import threading
from collections.abc import Iterable, Mapping
from datetime import date, datetime, time as dt_time, timedelta, timezone
from typing import Any

import portfolio

DATA_PATH = portfolio.resolve_data_dir() / "price_history.json"

# 保留天數（日曆日）。7 點的走勢圖只需要一週多，留長一點是為了 App 幾天沒開、
# 或連假之後回來時仍湊得滿 7 個交易日。
KEEP_DAYS = 40
DEFAULT_POINTS = 7
FORMAT_VERSION = 1

# 台灣沒有日光節約，固定 UTC+8。不用 zoneinfo：Windows 沒有系統時區資料庫，
# 要另裝 tzdata 才找得到 "Asia/Taipei"。
TAIPEI = timezone(timedelta(hours=8), "Asia/Taipei")

# 台股（上市／上櫃）一般盤 09:00 開盤。在這之前標著今天的報價不是今天的成交。
MARKET_OPEN = dt_time(9, 0)

_lock = threading.RLock()

Live = Mapping[str, tuple[date, float]]


def taipei_now() -> datetime:
    return datetime.now(TAIPEI)


def taipei_today() -> date:
    return taipei_now().date()


# ── 解析 ────────────────────────────────────────────────────────────────


def _parse_day(value: Any) -> date | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return date.fromisoformat(value.strip()[:10].replace("/", "-"))
    except ValueError:
        return None


def _price(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    if not math.isfinite(number) or number <= 0:
        return None
    # 幣價可小於 0.0001 USD；四位小數會把合法收盤價寫成 0。
    rounded = round(number, 8)
    return rounded if rounded > 0 else None


def _trading_day(raw: Any, today: date) -> date:
    """報價自己的交易日；拿不到、或比今天還新（時鐘不準）就用今天。"""
    day = _parse_day(raw)
    if day is None or day > today:
        return today
    return day


def live_prices(
    snapshot: Mapping[str, Any], now: datetime | None = None
) -> dict[str, tuple[date, float]]:
    """snapshot 裡真的有即時報價的檔：`{代碼: (交易日, 價格)}`。

    台股券商報價需有 `activeProvider`。證交所／櫃買收盤、美股（`usStock` 或
    `yahoo`）與加密貨幣的公開報價不用。每檔都要 `hasLivePrice`。台北 09:00
    開盤前那條規則只留給台股（見檔頭）。
    """
    conn = snapshot.get("connection") or {}
    now = (now or taipei_now()).astimezone(TAIPEI)
    today = now.date()
    pre_open = now.time() < MARKET_OPEN
    out: dict[str, tuple[date, float]] = {}
    for stock in snapshot.get("stocks") or []:
        if not isinstance(stock, Mapping) or not stock.get("hasLivePrice"):
            continue
        source = str(stock.get("priceSource") or "")
        crypto = stock.get("category") == "crypto"
        us = stock.get("category") == "usStock" or source == "yahoo"
        official = source in {"twse", "tpex"}
        if not us and not crypto and not official and not conn.get("activeProvider"):
            continue
        symbol = str(stock.get("symbol") or "").strip()
        price = _price(stock.get("price"))
        if not symbol or price is None:
            continue
        day = _trading_day(stock.get("quoteDate"), today)
        # 開盤前規則只留給台股。美股的 quoteDate 是交易所當地交易日。
        if not us and not crypto and pre_open and day == today:
            continue
        out[symbol] = (day, price)
    return out


# ── 儲存 ────────────────────────────────────────────────────────────────


def _load_locked() -> dict[str, dict[str, float]] | None:
    """讀檔並逐筆驗證。

    - 檔案不存在、或內容壞掉 → `{}`：這是顯示用資料，下一次寫入會整份重寫。
    - **讀檔本身失敗**（權限、被別的行程鎖住）→ `None`：呼叫端這一輪不要寫。
      當成空的去寫，會用這一輪的幾個點把整份 40 天的歷史蓋掉。
    """
    try:
        text = DATA_PATH.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    except OSError:
        return None
    except ValueError:  # UnicodeDecodeError：內容壞了
        return {}
    try:
        raw = json.loads(text)
    except ValueError:
        return {}
    prices = raw.get("prices") if isinstance(raw, dict) else None
    if not isinstance(prices, dict):
        return {}

    store: dict[str, dict[str, float]] = {}
    for symbol, points in prices.items():
        if not isinstance(points, dict):
            continue
        clean: dict[str, float] = {}
        for key, value in points.items():
            day = _parse_day(key)
            price = _price(value)
            if day is not None and price is not None:
                clean[day.isoformat()] = price
        if clean:
            store[str(symbol)] = clean
    return store


def _save_locked(store: Mapping[str, Mapping[str, float]]) -> bool:
    """先寫暫存檔再 `os.replace` —— 中途失敗時舊檔完整保留。"""
    payload = {
        "version": FORMAT_VERSION,
        "prices": {
            symbol: {day: store[symbol][day] for day in sorted(store[symbol])}
            for symbol in sorted(store)
        },
    }
    tmp = DATA_PATH.with_name(DATA_PATH.name + ".tmp")
    try:
        DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
        with tmp.open("w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, DATA_PATH)
        return True
    except (OSError, TypeError, ValueError):
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        return False


def _prune(store: dict[str, dict[str, float]], cutoff: date) -> bool:
    """丟掉 cutoff 之前的點與因此變空的代碼。有動到回 True。"""
    edge = cutoff.isoformat()
    changed = False
    for symbol in list(store):
        points = store[symbol]
        for key in [k for k in points if k < edge]:
            del points[key]
            changed = True
        if not points:
            del store[symbol]
            changed = True
    return changed


def _record_live(live: Live, today: date) -> int:
    if not live:
        return 0
    cutoff = today - timedelta(days=KEEP_DAYS)
    with _lock:
        store = _load_locked()
        if store is None:
            return 0
        changed = 0
        for symbol, (day, price) in live.items():
            if day < cutoff:
                continue
            points = store.setdefault(symbol, {})
            key = day.isoformat()
            if points.get(key) != price:
                points[key] = price
                changed += 1
        pruned = _prune(store, cutoff)
        if (changed or pruned) and not _save_locked(store):
            return 0
    return changed


def needs_backfill(symbols: Iterable[Any], n: int = DEFAULT_POINTS) -> list[str]:
    """點數不到 n 的代碼（剛開始用、或 App 幾天沒開）。讀檔失敗回空 —— 不確定就不補。"""
    today = taipei_today()
    edge = (today - timedelta(days=KEEP_DAYS)).isoformat()
    with _lock:
        store = _load_locked()
    if store is None:
        return []
    out: list[str] = []
    for raw in symbols:
        symbol = str(raw or "").strip()
        if symbol and symbol not in out and sum(1 for k in (store.get(symbol) or {}) if k >= edge) < n:
            out.append(symbol)
    return out


def backfill(closes: Mapping[str, Iterable[tuple[str, float]]]) -> int:
    """把券商的日 K 收盤寫進去（`{代碼: [(YYYY-MM-DD, 收盤), …]}`）。回傳寫入的點數。

    - **只寫今天以前的日子。** 今天那一點照舊由即時報價記錄（盤中的 K 棒還不是收盤）。
    - 過去的日子**以日 K 收盤為準**，蓋掉即時報價記的那一筆 —— App 在收盤前關掉的
      那天，記到的是盤中價。
    """
    today = taipei_today()
    cutoff = today - timedelta(days=KEEP_DAYS)
    with _lock:
        store = _load_locked()
        if store is None:
            return 0
        changed = 0
        for raw, rows in closes.items():
            symbol = str(raw or "").strip()
            if not symbol:
                continue
            for day_text, value in rows:
                day = _parse_day(day_text)
                price = _price(value)
                if day is None or price is None or not (cutoff <= day < today):
                    continue
                points = store.setdefault(symbol, {})
                if points.get(day.isoformat()) != price:
                    points[day.isoformat()] = price
                    changed += 1
        pruned = _prune(store, cutoff)
        if (changed or pruned) and not _save_locked(store):
            return 0
    return changed


def record(snapshot: Mapping[str, Any]) -> int:
    """把 snapshot 裡的即時價寫進當天那一筆。回傳這次實際變動的代碼數。"""
    now = taipei_now()
    return _record_live(live_prices(snapshot, now), now.date())


# ── 讀取 ────────────────────────────────────────────────────────────────


def series(
    symbols: Iterable[Any],
    n: int = DEFAULT_POINTS,
    live: Live | None = None,
) -> dict[str, list[float]]:
    """`{代碼: [p1..pn]}`，舊 → 新，只給至少 2 點的代碼。

    `live` 是這一輪的即時價（`live_prices()`）。當天存的那一筆跟即時價不同時
    （例如寫檔失敗），以即時價為最後一點；當天還沒有存檔的也補上。
    """
    count = max(2, int(n))
    today = taipei_today()
    cutoff = today - timedelta(days=KEEP_DAYS)
    edge = cutoff.isoformat()

    with _lock:
        store = _load_locked() or {}

    out: dict[str, list[float]] = {}
    for raw in symbols:
        symbol = str(raw or "").strip()
        if not symbol or symbol in out:
            continue
        points = {k: v for k, v in (store.get(symbol) or {}).items() if k >= edge}
        if live and symbol in live:
            day, price = live[symbol]
            if day >= cutoff:
                points[day.isoformat()] = price
        ordered = [points[k] for k in sorted(points)][-count:]
        if len(ordered) >= 2:
            out[symbol] = ordered
    return out


def sparklines(snapshot: Mapping[str, Any], n: int = DEFAULT_POINTS) -> dict[str, list[float]]:
    """runtime.snapshot() 用：記錄這一輪的即時價，回傳持股的走勢點。

    這是純顯示用的資料，**任何失敗都只回空的**，不能讓整份 snapshot 因此 500。
    """
    try:
        now = taipei_now()
        live = live_prices(snapshot, now)
        _record_live(live, now.date())
        symbols = [s.get("symbol") for s in snapshot.get("stocks") or [] if isinstance(s, Mapping)]
        return series(symbols, n, live)
    except Exception as exc:  # noqa: BLE001 — 顯示用資料不能拖垮 snapshot
        print(f"[mywallet] 迷你走勢圖失敗：{exc}")
        return {}
