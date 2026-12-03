"""外幣匯率（目前用於日圓）。

線上來源：https://tw.rter.info/capi.php （回傳各幣別對美元匯率）
抓不到時回退 config.ini 的備援匯率。
"""

from __future__ import annotations

import threading
import time
from typing import Any

RATE_URL = "https://tw.rter.info/capi.php"

_lock = threading.Lock()
_cache: dict[str, Any] = {"at": 0.0, "rates": {}, "source": "fallback"}
# 抓不到線上匯率退回備援值時，不要把備援值鎖滿 30 分鐘；網路恢復後 30 秒內重試
FALLBACK_CACHE_SECONDS = 30


def clear_cache() -> None:
    with _lock:
        _cache.update({"at": 0.0, "rates": {}, "source": "fallback"})


def _fetch_online() -> dict[str, float]:
    import requests

    resp = requests.get(RATE_URL, timeout=8)
    resp.raise_for_status()
    data = resp.json()

    usd_twd = float(data["USDTWD"]["Exrate"])
    rates = {"TWD": 1.0, "USD": usd_twd}

    for code in ("JPY", "EUR", "CNY", "HKD", "GBP", "AUD"):
        key = f"USD{code}"
        if key in data:
            per_usd = float(data[key]["Exrate"])
            if per_usd:
                rates[code] = usd_twd / per_usd
    return rates


def get_rates(fallback_jpy: float, fallback_usd: float, cache_minutes: int = 30) -> dict[str, Any]:
    """回傳 {'rates': {幣別: 對台幣匯率}, 'source': 'online'|'fallback', 'updatedAt': ts}"""
    now = time.time()
    with _lock:
        ttl = cache_minutes * 60 if _cache["source"] == "online" else FALLBACK_CACHE_SECONDS
        if _cache["rates"] and now - _cache["at"] < ttl:
            return {
                "rates": dict(_cache["rates"]),
                "source": _cache["source"],
                "updatedAt": _cache["at"],
            }

    try:
        rates = _fetch_online()
        source = "online"
    except Exception:
        rates = {"TWD": 1.0, "JPY": fallback_jpy, "USD": fallback_usd}
        source = "fallback"

    rates.setdefault("TWD", 1.0)
    rates.setdefault("JPY", fallback_jpy)
    rates.setdefault("USD", fallback_usd)

    with _lock:
        _cache.update({"at": now, "rates": rates, "source": source})

    return {"rates": dict(rates), "source": source, "updatedAt": now}
