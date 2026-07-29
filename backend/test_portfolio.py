"""計算與行情調度的單元測試：python -m unittest test_portfolio -v"""

from __future__ import annotations

import unittest
from typing import Any

import portfolio
import settings
from fubon_client import FubonClient
from market_data import MarketDataHub
from sinopac_client import SinopacClient


SAMPLE = {
    "stocks": [
        {
            "id": "s1",
            "symbol": "3231",
            "name": "緯創",
            "dividends": 26913,
            "lots": [
                {"shares": 2000, "cost": 145.5},
                {"shares": 1000, "cost": 144},
                {"shares": 1000, "cost": 143},
                {"shares": 1000, "cost": 148},
            ],
        }
    ],
    "cash": [
        {"id": "c1", "institution": "國泰", "currency": "TWD", "amount": 184564},
        {"id": "c2", "institution": "國泰", "currency": "JPY", "amount": 100050},
    ],
}


class TestCompute(unittest.TestCase):
    def test_cost_and_pl(self) -> None:
        quotes = {
            "3231": {
                "price": 150.0,
                "change": 2.0,
                "changePercent": 1.35,
                "name": "緯創",
                "source": "fubon",
                "sourceLabel": "富邦",
            }
        }
        out = portfolio.compute(SAMPLE, quotes, {"TWD": 1.0, "JPY": 0.2})
        s = out["stocks"][0]

        # 2*145.5 + 144 + 143 + 148 = 726 元/股基準 → 總成本 726,000
        self.assertEqual(s["shares"], 5000)
        self.assertAlmostEqual(s["costValue"], 726000.0, places=2)
        self.assertAlmostEqual(s["avgCost"], 145.2, places=4)
        self.assertAlmostEqual(s["marketValue"], 750000.0, places=2)
        self.assertAlmostEqual(s["unrealized"], 24000.0, places=2)
        self.assertAlmostEqual(s["totalPl"], 50913.0, places=2)
        self.assertAlmostEqual(s["dayPl"], 10000.0, places=2)
        self.assertEqual(s["sheets"], 5.0)
        self.assertTrue(s["hasLivePrice"])
        self.assertEqual(s["priceSource"], "fubon")
        self.assertEqual(s["priceSourceLabel"], "富邦")

    def test_price_source_sinopac(self) -> None:
        quotes = {"3231": {"price": 150.0, "source": "sinopac", "sourceLabel": "永豐金"}}
        out = portfolio.compute(SAMPLE, quotes, {"TWD": 1.0, "JPY": 0.2})
        self.assertEqual(out["stocks"][0]["priceSource"], "sinopac")
        self.assertEqual(out["stocks"][0]["priceSourceLabel"], "永豐金")

    def test_cash_fx(self) -> None:
        out = portfolio.compute(SAMPLE, {"3231": None}, {"TWD": 1.0, "JPY": 0.2})
        jpy = next(c for c in out["cash"] if c["currency"] == "JPY")
        self.assertAlmostEqual(jpy["twdValue"], 20010.0, places=2)
        self.assertAlmostEqual(out["totals"]["cashTwd"], 204574.0, places=2)

    def test_fallback_to_cost_without_quote(self) -> None:
        out = portfolio.compute(SAMPLE, {"3231": None}, {"TWD": 1.0, "JPY": 0.2})
        s = out["stocks"][0]
        self.assertFalse(s["hasLivePrice"])
        self.assertEqual(s["priceSource"], "cost")
        self.assertAlmostEqual(s["unrealized"], 0.0, places=2)

    def test_allocation_sums_to_100(self) -> None:
        quotes = {"3231": {"price": 150.0}}
        out = portfolio.compute(SAMPLE, quotes, {"TWD": 1.0, "JPY": 0.2})
        total_pct = sum(a["percent"] for a in out["allocation"])
        self.assertAlmostEqual(total_pct, 100.0, delta=0.05)
        self.assertAlmostEqual(out["totals"]["total"], 750000 + 184564 + 20010, places=2)

    def test_holding_allocation_splits_cash_by_account(self) -> None:
        """『個別』模式的現金要一個帳戶一塊，且 key 不可重複。"""
        sample = {
            "stocks": [],
            "cash": [
                {"id": "c1", "institution": "中信", "currency": "TWD", "amount": 22038},
                {"id": "c2", "institution": "國泰", "currency": "TWD", "amount": 184564},
                {"id": "c3", "institution": "國泰", "currency": "JPY", "amount": 100050},
            ],
        }
        out = portfolio.compute(sample, {}, {"TWD": 1.0, "JPY": 0.2})
        slices = out["holdingAllocation"]

        labels = [s["label"] for s in slices]
        self.assertIn("中信 TWD", labels)
        self.assertIn("國泰 TWD", labels)
        self.assertIn("國泰 JPY", labels)

        keys = [s["key"] for s in slices]
        self.assertEqual(len(keys), len(set(keys)), "圓環切片的 key 不可重複")

        cathay = next(s for s in slices if s["label"] == "國泰 JPY")
        self.assertAlmostEqual(cathay["value"], 20010.0, places=2)
        self.assertAlmostEqual(sum(s["percent"] for s in slices), 100.0, delta=0.05)

    def test_empty_portfolio(self) -> None:
        out = portfolio.compute({"stocks": [], "cash": []}, {}, {"TWD": 1.0})
        self.assertEqual(out["totals"]["total"], 0)
        self.assertEqual(out["totals"]["unrealizedPct"], 0.0)


class TestQuoteParsing(unittest.TestCase):
    def test_fubon_parse(self) -> None:
        raw = {
            "symbol": "2330",
            "name": "台積電",
            "lastPrice": 804,
            "previousClose": 788,
            "changePercent": 2.03,
            "isClose": True,
            "date": "2024-04-17",
        }
        q = FubonClient._parse_quote(raw)
        assert q is not None
        self.assertEqual(q["price"], 804)
        self.assertAlmostEqual(q["change"], 16)

    def test_fubon_rejects_garbage(self) -> None:
        self.assertIsNone(FubonClient._parse_quote(None))
        self.assertIsNone(FubonClient._parse_quote({"message": "Not Found"}))
        self.assertIsNone(FubonClient._parse_quote({"symbol": "9999"}))

    def test_sinopac_parse(self) -> None:
        class Snap:
            code = "2330"
            close = 2240.0
            open = 2225.0
            high = 2260.0
            low = 2215.0
            change_price = -25.0
            change_rate = -1.1
            ts = 1779114600000000000

        class Contract:
            name = "台積電"

        q = SinopacClient._parse_snapshot(Snap(), Contract())
        assert q is not None
        self.assertEqual(q["price"], 2240.0)
        self.assertEqual(q["name"], "台積電")
        self.assertAlmostEqual(q["previousClose"], 2265.0)
        self.assertAlmostEqual(q["changePercent"], -1.1)

    def test_sinopac_rejects_garbage(self) -> None:
        self.assertIsNone(SinopacClient._parse_snapshot(None))

        class Empty:
            code = "9999"

        self.assertIsNone(SinopacClient._parse_snapshot(Empty()))


class FakeClient:
    """測試用的假券商用戶端。"""

    def __init__(self, name: str, label: str, logged_in: bool, prices: dict[str, float]):
        self.name = name
        self.label = label
        self._logged_in = logged_in
        self._prices = prices
        self.calls = 0

    def status(self) -> dict[str, Any]:
        return {
            "provider": self.name,
            "label": self.label,
            "sdk_installed": True,
            "logged_in": self._logged_in,
            "message": "ok" if self._logged_in else "未登入",
            "accounts": [],
        }

    def quotes(self, symbols: list[str]) -> dict[str, Any]:
        self.calls += 1
        return {
            s: ({"price": self._prices[s]} if s in self._prices else None) for s in symbols
        }

    def clear_cache(self) -> None:
        pass

    def logout(self) -> None:
        self._logged_in = False


def make_hub(provider: str, fubon: FakeClient, sinopac: FakeClient) -> MarketDataHub:
    cfg = settings.load()
    cfg.provider = provider
    return MarketDataHub(cfg, fubon=fubon, sinopac=sinopac)


class TestMarketDataHub(unittest.TestCase):
    def test_auto_prefers_fubon(self) -> None:
        f = FakeClient("fubon", "富邦", True, {"3231": 150.0})
        s = FakeClient("sinopac", "永豐金", True, {"3231": 999.0})
        hub = make_hub("auto", f, s)

        out = hub.quotes(["3231"])
        self.assertEqual(out["3231"]["price"], 150.0)
        self.assertEqual(out["3231"]["source"], "fubon")
        self.assertEqual(s.calls, 0)  # 富邦有價就不會去打永豐
        self.assertEqual(hub.status()["activeProvider"], "fubon")

    def test_auto_falls_back_when_fubon_offline(self) -> None:
        f = FakeClient("fubon", "富邦", False, {})
        s = FakeClient("sinopac", "永豐金", True, {"3231": 158.5})
        hub = make_hub("auto", f, s)

        out = hub.quotes(["3231"])
        self.assertEqual(out["3231"]["source"], "sinopac")
        self.assertEqual(f.calls, 0)  # 沒登入就不會發請求
        self.assertEqual(hub.status()["activeProvider"], "sinopac")

    def test_auto_falls_back_per_symbol(self) -> None:
        """富邦有連線但缺某一檔時，缺的那檔改由永豐補。"""
        f = FakeClient("fubon", "富邦", True, {"3231": 150.0})
        s = FakeClient("sinopac", "永豐金", True, {"009816": 14.2})
        hub = make_hub("auto", f, s)

        out = hub.quotes(["3231", "009816"])
        self.assertEqual(out["3231"]["source"], "fubon")
        self.assertEqual(out["009816"]["source"], "sinopac")
        self.assertAlmostEqual(out["009816"]["price"], 14.2)

    def test_locked_to_sinopac(self) -> None:
        f = FakeClient("fubon", "富邦", True, {"3231": 150.0})
        s = FakeClient("sinopac", "永豐金", True, {"3231": 158.5})
        hub = make_hub("sinopac", f, s)

        out = hub.quotes(["3231"])
        self.assertEqual(out["3231"]["source"], "sinopac")
        self.assertEqual(f.calls, 0)

    def test_locked_to_fubon_does_not_fall_back(self) -> None:
        f = FakeClient("fubon", "富邦", False, {})
        s = FakeClient("sinopac", "永豐金", True, {"3231": 158.5})
        hub = make_hub("fubon", f, s)

        out = hub.quotes(["3231"])
        self.assertIsNone(out["3231"])
        self.assertEqual(s.calls, 0)
        self.assertIsNone(hub.status()["activeProvider"])

    def test_no_provider_available(self) -> None:
        f = FakeClient("fubon", "富邦", False, {})
        s = FakeClient("sinopac", "永豐金", False, {})
        hub = make_hub("auto", f, s)
        self.assertIsNone(hub.quotes(["3231"])["3231"])
        self.assertFalse(hub.status()["logged_in"])


class TestSinopacRateGuard(unittest.TestCase):
    def test_cache_seconds_floor(self) -> None:
        c = SinopacClient(cache_seconds=3)
        self.assertGreaterEqual(c.cache_seconds, 15)
        c.cache_seconds = 5
        self.assertGreaterEqual(c.cache_seconds, 15)
        c.cache_seconds = 60
        self.assertEqual(c.cache_seconds, 60)


if __name__ == "__main__":
    unittest.main()
