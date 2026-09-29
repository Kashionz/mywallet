"""美股／加密貨幣報價的單元測試（不連網）：python -m unittest test_global_quotes -v"""

from __future__ import annotations

import json
import unittest
from datetime import datetime, timezone
from typing import Any
from unittest import mock

import global_quotes


def yahoo_payload(price: float = 707.6, prev: float = 712.78) -> dict[str, Any]:
    return {
        "chart": {
            "result": [
                {
                    "meta": {
                        "currency": "USD",
                        "symbol": "VOO",
                        "regularMarketTime": 1790193600,  # 2026-09-23 20:00 UTC
                        "gmtoffset": -14400,
                        "regularMarketPrice": price,
                        "regularMarketDayHigh": 712.37,
                        "regularMarketDayLow": 706.363,
                        "longName": "Vanguard S&P 500 ETF",
                        "shortName": "Vanguard S&P 500",
                        "chartPreviousClose": prev,
                        "currentTradingPeriod": {"regular": {"start": 1790256600, "end": 1790280000}},
                    },
                    "indicators": {"quote": [{"open": [710.1, None], "high": [712.37], "low": [706.363]}]},
                }
            ]
        }
    }


def binance_row(pair: str = "BTCUSDT", price: str = "83718.0") -> dict[str, Any]:
    return {
        "symbol": pair,
        "priceChange": "-2352.09",
        "priceChangePercent": "-2.733",
        "prevClosePrice": "86070.10",
        "lastPrice": price,
        "openPrice": "86070.09",
        "highPrice": "86077.48",
        "lowPrice": "83500.01",
        "closeTime": 1790239547001,
    }


class TestParse(unittest.TestCase):
    def test_binance_daily_closes_uses_taipei_day_and_skips_bad_rows(self) -> None:
        open_time = int(datetime(2026, 9, 20, 16, tzinfo=timezone.utc).timestamp() * 1000)
        payload = [[open_time, "1", "2", "0.5", "82940.12345678"],
                   [open_time + 86_400_000, "1", "2", "0.5", "bad"], ["bad", "1", "2", "0.5", "1"]]
        self.assertEqual(global_quotes.parse_binance_daily_closes(payload), [("2026-09-21", 82940.12345678)])

    def test_binance_daily_closes_requests_public_klines(self) -> None:
        open_time = int(datetime(2026, 9, 20, 16, tzinfo=timezone.utc).timestamp() * 1000)
        with mock.patch.object(global_quotes, "_get", return_value=[[open_time, "1", "2", "0.5", "82940"]]) as get:
            self.assertEqual(global_quotes.crypto_daily_closes("BTC"), [("2026-09-21", 82940.0)])
        get.assert_called_once_with(global_quotes.BINANCE_KLINES_URL, {"symbol": "BTCUSDT", "interval": "1d", "timeZone": "8", "limit": 8})

    def test_yahoo(self) -> None:
        q = global_quotes.parse_yahoo(yahoo_payload(), now=1790200000)
        assert q is not None
        self.assertEqual(q["price"], 707.6)
        self.assertEqual(q["previousClose"], 712.78)
        self.assertAlmostEqual(q["change"], -5.18, places=4)
        self.assertAlmostEqual(q["changePercent"], -0.73, places=2)
        self.assertEqual(q["name"], "Vanguard S&P 500 ETF")
        self.assertEqual(q["openPrice"], 710.1)
        self.assertEqual(q["highPrice"], 712.37)
        # 美東當地日期，不是台北
        self.assertEqual(q["date"], "2026-09-23")
        self.assertTrue(q["isClose"])
        self.assertEqual((q["source"], q["sourceLabel"]), ("yahoo", "Yahoo Finance"))

    def test_yahoo_open_session(self) -> None:
        q = global_quotes.parse_yahoo(yahoo_payload(), now=1790260000)
        assert q is not None
        self.assertFalse(q["isClose"])

    def test_yahoo_bad_payloads(self) -> None:
        self.assertIsNone(global_quotes.parse_yahoo({}))
        self.assertIsNone(global_quotes.parse_yahoo({"chart": {"result": None, "error": {"code": "Not Found"}}}))
        self.assertIsNone(global_quotes.parse_yahoo(yahoo_payload(price=0)))

    def test_binance(self) -> None:
        q = global_quotes.parse_binance(binance_row())
        assert q is not None
        self.assertEqual(q["price"], 83718.0)
        self.assertEqual(q["change"], -2352.09)
        self.assertEqual(q["changePercent"], -2.733)
        # 24 小時滾動的基準
        self.assertEqual(q["previousClose"], 86070.09)
        self.assertFalse(q["isClose"])
        self.assertEqual(q["date"], "2026-09-24")  # closeTime 換成台北日期
        self.assertIsNone(global_quotes.parse_binance({"lastPrice": "abc"}))


class TestQuotes(unittest.TestCase):
    STOCKS = [
        {"symbol": "2330", "market": "TSE"},
        {"symbol": "VOO", "market": "US"},
        {"symbol": "btc", "market": "CRYPTO"},
        {"symbol": "USDT", "market": "CRYPTO"},
    ]

    def setUp(self) -> None:
        global_quotes.clear_cache()
        self.calls: list[tuple[str, dict[str, Any] | None]] = []

    def fake_get(self, fail: set[str] | None = None):
        fail = fail or set()

        def get(url: str, params: dict[str, Any] | None = None) -> Any:
            self.calls.append((url, params))
            if "yahoo" in url:
                if "yahoo" in fail:
                    raise OSError("offline")
                return yahoo_payload()
            if params and "symbols" in params:
                if "batch" in fail:
                    raise OSError("400 Invalid symbol")
                return [binance_row(p) for p in json.loads(params["symbols"])]
            if "single" in fail:
                raise OSError("400")
            return binance_row(params["symbol"])  # type: ignore[index]

        return get

    def test_keys_and_sources(self) -> None:
        with mock.patch.object(global_quotes, "_get", self.fake_get()):
            out = global_quotes.quotes(self.STOCKS)
        # 台股不處理（那是券商行情的事）
        self.assertEqual(set(out), {"US:VOO", "CRYPTO:BTC", "CRYPTO:USDT"})
        self.assertEqual(out["US:VOO"]["source"], "yahoo")  # type: ignore[index]
        self.assertEqual(out["CRYPTO:BTC"]["source"], "binance")  # type: ignore[index]
        self.assertEqual(out["CRYPTO:USDT"]["price"], 1.0)  # type: ignore[index]
        # 穩定幣不查；BTC 一次批次
        binance = [p for u, p in self.calls if "binance" in u]
        self.assertEqual(binance, [{"symbols": '["BTCUSDT"]'}])

    def test_no_foreign_holdings_no_requests(self) -> None:
        with mock.patch.object(global_quotes, "_get", self.fake_get()):
            self.assertEqual(global_quotes.quotes([{"symbol": "2330", "market": "TSE"}]), {})
        self.assertEqual(self.calls, [])

    def test_batch_failure_falls_back_to_single(self) -> None:
        with mock.patch.object(global_quotes, "_get", self.fake_get({"batch"})):
            out = global_quotes.quotes(self.STOCKS)
        self.assertEqual(out["CRYPTO:BTC"]["price"], 83718.0)  # type: ignore[index]

    def test_failure_is_none_not_zero(self) -> None:
        with mock.patch.object(global_quotes, "_get", self.fake_get({"yahoo", "batch", "single"})):
            out = global_quotes.quotes(self.STOCKS)
        self.assertIsNone(out["US:VOO"])
        self.assertIsNone(out["CRYPTO:BTC"])

    def test_cache_and_stale_fallback(self) -> None:
        with mock.patch.object(global_quotes, "time") as t:
            t.time.return_value = 1000.0
            with mock.patch.object(global_quotes, "_get", self.fake_get()):
                global_quotes.quotes(self.STOCKS)
            n = len(self.calls)

            # 快取時間內不再打
            t.time.return_value = 1000.0 + global_quotes.CACHE_SECONDS - 1
            with mock.patch.object(global_quotes, "_get", self.fake_get()):
                global_quotes.quotes(self.STOCKS)
            self.assertEqual(len(self.calls), n)

            # 過期後抓失敗：沿用上一筆
            t.time.return_value = 1000.0 + global_quotes.CACHE_SECONDS + 1
            with mock.patch.object(global_quotes, "_get", self.fake_get({"yahoo"})):
                out = global_quotes.quotes(self.STOCKS)
            self.assertEqual(out["US:VOO"]["price"], 707.6)  # type: ignore[index]

            # 失敗超過 STALE_SECONDS：不再沿用
            t.time.return_value = 1000.0 + global_quotes.STALE_SECONDS + global_quotes.CACHE_SECONDS + 2
            with mock.patch.object(global_quotes, "_get", self.fake_get({"yahoo"})):
                out = global_quotes.quotes(self.STOCKS)
            self.assertIsNone(out["US:VOO"])


if __name__ == "__main__":
    unittest.main()
