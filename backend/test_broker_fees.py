"""各券商手續費：費率表、config.ini 讀寫、持股估算與記帳試算都依券商套費率。"""

from __future__ import annotations

import configparser
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import fees
import portfolio
import settings
import trade_logic

TABLE = fees.table(
    {"twDiscount": 0.6, "twMinFee": 20},
    {
        "fubon": {"twDiscount": 0.28, "twMinFee": 1, "usRate": 0.0025, "usEtfFee": None, "ukRate": 0.002},
        "sinopac": {"twDiscount": 0.2, "twMinFee": 1},
    },
)


def _id(prefix: str) -> str:
    _id.n = getattr(_id, "n", 0) + 1  # type: ignore[attr-defined]
    return f"{prefix}-{_id.n}"  # type: ignore[attr-defined]


class FeeTableTest(unittest.TestCase):
    def test_missing_broker_fields_fall_back_to_that_brokers_preset(self) -> None:
        t = fees.table(None, {"cathay": {"twDiscount": 0.5}})
        self.assertEqual(t["brokers"]["cathay"]["twDiscount"], 0.5)
        self.assertEqual(t["brokers"]["cathay"]["twMinFee"], fees.BROKER_PRESETS["cathay"]["twMinFee"])
        self.assertEqual(t["brokers"]["cathay"]["usEtfFee"], 3.0)

    def test_unknown_broker_falls_back_to_default(self) -> None:
        t = fees.table({"twDiscount": 0.6, "twMinFee": 20}, {"yuanta": {}})
        self.assertEqual(t["brokers"]["yuanta"]["twDiscount"], 0.6)
        self.assertIs(fees.profile_for(t, "kgi"), t["default"])
        self.assertIs(fees.profile_for(t, ""), t["default"])

    def test_values_are_clamped(self) -> None:
        p = fees.profile({"twDiscount": 5, "twMinFee": -3, "usRate": 1, "usEtfFee": "abc"})
        self.assertEqual(p["twDiscount"], 1.0)
        self.assertEqual(p["twMinFee"], 0.0)
        self.assertEqual(p["usRate"], 0.05)
        # 亂填的值退回預設；明確留空才是「ETF 也照費率」
        self.assertEqual(p["usEtfFee"], 3.0)
        self.assertIsNone(fees.profile({"usEtfFee": ""})["usEtfFee"])

    def test_json_round_trip_and_legacy_envelope(self) -> None:
        self.assertEqual(fees.from_json(fees.to_json(TABLE)), TABLE)
        legacy = fees.from_json({"discount": 0.35, "minFee": 20})
        self.assertEqual(legacy["default"]["twDiscount"], 0.35)
        self.assertEqual(legacy["brokers"], {})
        self.assertEqual(fees.to_json(TABLE)["discount"], 0.6)

    def test_us_fee_respects_etf_flat_and_min(self) -> None:
        self.assertEqual(fees.us_trade_fee(1000, True, 0.0008, 3.0), 3.0)
        self.assertAlmostEqual(fees.us_trade_fee(1000, True, 0.0025, None), 2.5)
        self.assertEqual(fees.us_trade_fee(100, False, 0.0025, None, 5.0), 5.0)


class SettingsFeesTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.path = Path(self._tmp.name) / "config.ini"
        self.path.write_text("[fees]\ndiscount = 0.6\nmin_fee = 20\n\n[app]\nport = 8756\n", encoding="utf-8")
        for target, value in (("CONFIG_PATH", self.path), ("resolve_config_path", lambda: self.path)):
            patcher = mock.patch.object(settings, target, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.addCleanup(self._tmp.cleanup)

    def _read(self) -> configparser.ConfigParser:
        cp = configparser.ConfigParser(interpolation=None)
        cp.read(self.path, encoding="utf-8")
        return cp

    def test_unconfigured_brokers_use_presets(self) -> None:
        t = settings.load().fee_table
        self.assertEqual(t["default"]["twDiscount"], 0.6)
        for code in fees.FEE_BROKERS:
            self.assertEqual(t["brokers"][code]["twDiscount"], fees.BROKER_PRESETS[code]["twDiscount"])

    def test_save_writes_sections_and_keeps_others(self) -> None:
        settings.save_fees({"brokers": {"fubon": {"twDiscount": 0.18, "usEtfFee": None, "twDcaFee": None}}})
        cp = self._read()
        self.assertEqual(cp["fees.fubon"]["discount"], "0.18")
        self.assertEqual(cp["fees.fubon"]["tw_dca_fee"], "")
        self.assertEqual(cp["fees.fubon"]["us_dca_rate"], "0.001")
        self.assertEqual(cp["fees.fubon"]["us_etf_fee"], "")
        self.assertEqual(cp["fees"]["discount"], "0.6")
        self.assertEqual(cp["app"]["port"], "8756")
        t = settings.load().fee_table
        self.assertEqual(t["brokers"]["fubon"]["twDiscount"], 0.18)
        self.assertIsNone(t["brokers"]["fubon"]["usEtfFee"])
        self.assertIsNone(t["brokers"]["fubon"]["twDcaFee"])
        # 沒送的券商維持原值
        self.assertEqual(t["brokers"]["cathay"]["twDiscount"], fees.BROKER_PRESETS["cathay"]["twDiscount"])

    def test_unknown_broker_rejected(self) -> None:
        with self.assertRaises(ValueError):
            settings.save_fees({"brokers": {"yuanta": {"twDiscount": 0.5}}})


class ComputeByBrokerTest(unittest.TestCase):
    def _tw(self, lots: list[dict]) -> dict:
        data = {"stocks": [{"id": "s1", "symbol": "2330", "market": "TSE", "lots": lots}], "cash": []}
        quotes = {"2330": {"price": 100.0}}
        return portfolio.compute(data, quotes, {"TWD": 1.0}, TABLE)["stocks"][0]

    def test_tw_sell_estimate_uses_each_lots_broker(self) -> None:
        s = self._tw(
            [
                {"id": "a", "shares": 1000, "cost": 90, "broker": "富邦"},
                {"id": "b", "shares": 1000, "cost": 90, "broker": ""},
            ]
        )
        # 富邦 100,000 × 0.1425% × 0.28 = 39.9；未指定 100,000 × 0.1425% × 0.6 = 85.5
        self.assertAlmostEqual(s["sellFee"], 39.9 + 85.5, places=2)
        self.assertAlmostEqual(s["sellTax"], 600.0, places=2)
        self.assertAlmostEqual(s["netProceeds"], 200000 - 39.9 - 85.5 - 600, places=2)

    def test_min_fee_is_per_broker(self) -> None:
        s = self._tw([{"id": "a", "shares": 10, "cost": 90, "broker": "sinopac"}])
        # 1,000 × 0.1425% × 0.2 = 0.285 → 永豐低收 1 元
        self.assertEqual(s["sellFee"], 1.0)

    def test_us_buy_fee_and_note_follow_broker(self) -> None:
        data = {
            "stocks": [
                {"id": "u1", "symbol": "VOO", "market": "US", "lots": [{"id": "l", "shares": 10, "cost": 100, "broker": "fubon"}]}
            ],
            "cash": [],
        }
        quotes = {portfolio.quote_key("VOO", "US"): {"price": 100.0, "instrumentType": "ETF"}}
        s = portfolio.compute(data, quotes, {"TWD": 1.0, "USD": 30.0}, TABLE)["stocks"][0]
        # 富邦 ETF 也照 0.25%：1,000 × 0.25% = 2.5 美元算進成本
        self.assertAlmostEqual(s["avgCost"], 100.25, places=4)
        self.assertEqual(s["feeNote"], "0.25%")

    def test_preview_holding_uk_by_broker(self) -> None:
        pv = portfolio.preview_holding(
            {"market": "UK", "symbol": "VUSA", "lots": [{"shares": 10, "cost": 100, "broker": "fubon"}]},
            fee_table=TABLE,
        )
        self.assertAlmostEqual(pv["fee"], 2.0, places=2)
        self.assertEqual(pv["feeNote"], "0.2%")

    def test_mixed_brokers_note(self) -> None:
        note = portfolio.fee_note(
            "UK", None, TABLE, [{"shares": 1, "broker": "fubon"}, {"shares": 1, "broker": "cathay"}]
        )
        self.assertEqual(note, "依券商費率")


class TradeByBrokerTest(unittest.TestCase):
    def _data(self) -> dict:
        return {
            "stocks": [
                {
                    "id": "s1",
                    "symbol": "2330",
                    "market": "TSE",
                    "lots": [{"id": "lot-f", "shares": 1000, "cost": 500, "broker": "fubon"}],
                }
            ],
            "cash": [],
        }

    def test_buy_uses_selected_broker(self) -> None:
        body = {"side": "buy", "symbol": "2330", "shares": 1000, "price": 100, "broker": "永豐"}
        pv = trade_logic.preview_from_data(self._data(), body, TABLE)
        self.assertEqual(pv["feeBroker"], "sinopac")
        self.assertAlmostEqual(pv["fee"], 100000 * 0.001425 * 0.2, places=2)

    def test_buy_without_broker_uses_default(self) -> None:
        body = {"side": "buy", "symbol": "2330", "shares": 10, "price": 100}
        pv = trade_logic.preview_from_data(self._data(), body, TABLE)
        self.assertEqual(pv["feeBroker"], "")
        self.assertEqual(pv["fee"], 20.0)

    def test_sell_without_broker_uses_the_lots_broker(self) -> None:
        body = {"side": "sell", "symbol": "2330", "shares": 1000, "price": 600, "lotId": "lot-f"}
        pv = trade_logic.preview_from_data(self._data(), body, TABLE)
        self.assertEqual(pv["feeBroker"], "fubon")
        self.assertAlmostEqual(pv["fee"], round(600000 * 0.001425 * 0.28, 2), places=2)

        data = self._data()
        out = trade_logic.apply_to_data(data, body, TABLE, new_id=_id)
        self.assertAlmostEqual(out["trade"]["fee"], pv["fee"], places=2)

    def test_manual_fee_still_wins(self) -> None:
        body = {"side": "buy", "symbol": "2330", "shares": 1000, "price": 100, "broker": "fubon", "fee": 0}
        self.assertEqual(trade_logic.preview_from_data(self._data(), body, TABLE)["fee"], 0.0)



class DcaFeeTest(unittest.TestCase):
    """定期定額：台股記帳與美股持股批次照券商的定期定額費率。"""

    def _data(self) -> dict:
        return {"stocks": [], "cash": []}

    def test_presets_and_default(self) -> None:
        t = fees.table()
        self.assertIsNone(t["default"]["twDcaFee"])
        b = fees.table(None, {c: {} for c in fees.FEE_BROKERS})["brokers"]
        self.assertEqual(b["cathay"]["usDcaFee"], 0.1)
        self.assertEqual(b["sinopac"]["usDcaFee"], 0.01)
        self.assertIsNone(b["fubon"]["usDcaFee"])
        self.assertEqual(b["fubon"]["usDcaRate"], 0.001)
        for code in fees.FEE_BROKERS:
            self.assertEqual(b[code]["twDcaFee"], 1.0)

    def test_blank_means_regular_rate(self) -> None:
        p = fees.profile({"twDcaFee": "", "usDcaRate": None}, fees.BROKER_PRESETS["fubon"])
        self.assertIsNone(p["twDcaFee"])
        self.assertIsNone(p["usDcaRate"])
        self.assertEqual(fees.tw_dca_fee(100000, p), fees.buy_fee(100000, 0.28, 1.0))

    def test_tw_dca_trade_uses_flat_fee(self) -> None:
        body = {"side": "buy", "symbol": "0050", "shares": 50, "price": 200, "broker": "fubon", "dca": True}
        pv = trade_logic.preview_from_data(self._data(), body, TABLE)
        self.assertTrue(pv["dca"])
        self.assertEqual(pv["fee"], 1.0)
        data = self._data()
        out = trade_logic.apply_to_data(data, body, TABLE, new_id=_id)
        self.assertTrue(out["trade"]["dca"])
        self.assertEqual(out["trade"]["fee"], 1.0)
        self.assertTrue(data["stocks"][0]["lots"][0]["dca"])

    def test_default_broker_dca_falls_back_to_regular(self) -> None:
        body = {"side": "buy", "symbol": "0050", "shares": 50, "price": 200, "dca": True}
        # 未指定券商沒有定期定額費 → 一般費率：10,000 × 0.1425% × 0.6 = 8.55 → 低收 20
        self.assertEqual(trade_logic.preview_from_data(self._data(), body, TABLE)["fee"], 20.0)

    def test_sell_is_never_dca(self) -> None:
        parsed = trade_logic.parse({"side": "sell", "symbol": "0050", "shares": 1, "price": 1, "dca": True})
        self.assertFalse(parsed["dca"])

    def test_us_dca_lot_cost_and_note(self) -> None:
        lots = [{"id": "l", "shares": 10, "cost": 100, "broker": "fubon", "dca": True}]
        data = {"stocks": [{"id": "u1", "symbol": "VOO", "market": "US", "lots": lots}], "cash": []}
        quotes = {portfolio.quote_key("VOO", "US"): {"price": 100.0, "instrumentType": "ETF"}}
        s = portfolio.compute(data, quotes, {"TWD": 1.0, "USD": 30.0}, TABLE)["stocks"][0]
        # 富邦定期定額 0.1%：1,000 × 0.1% = 1 美元
        self.assertAlmostEqual(s["avgCost"], 100.1, places=4)
        self.assertEqual(s["feeNote"], "定期定額 0.1%")
        pv = portfolio.preview_holding(
            {"market": "US", "symbol": "VOO", "lots": [{"shares": 10, "cost": 100, "broker": "sinopac", "dca": True}]},
            fee_table=TABLE,
        )
        self.assertAlmostEqual(pv["fee"], 0.01, places=4)
        self.assertEqual(pv["feeNote"], "定期定額每筆 US$0.01")

    def test_dca_and_regular_lots_note(self) -> None:
        note = portfolio.fee_note(
            "US", True, TABLE, [{"shares": 1, "broker": "fubon"}, {"shares": 1, "broker": "fubon", "dca": True}]
        )
        self.assertEqual(note, "依券商費率")

    def test_normalize_stock_keeps_dca(self) -> None:
        s = portfolio.normalize_stock({"symbol": "VOO", "market": "US", "lots": [{"shares": 1, "cost": 1, "dca": 1}]})
        self.assertIs(s["lots"][0]["dca"], True)


if __name__ == "__main__":
    unittest.main()
