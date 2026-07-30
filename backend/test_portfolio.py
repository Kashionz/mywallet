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


class TestSellCosts(unittest.TestCase):
    def test_stock_vs_etf_tax(self) -> None:
        import fees

        # 一般股票證交稅 0.3%
        c = fees.sell_costs(1_000_000, "3231", discount=0.6, min_fee=20)
        self.assertAlmostEqual(c["tax"], 3000.0, places=2)
        self.assertAlmostEqual(c["fee"], 1_000_000 * 0.001425 * 0.6, places=2)
        self.assertAlmostEqual(c["net"], 1_000_000 - c["fee"] - 3000.0, places=2)

        # ETF（00 開頭）證交稅 0.1%
        e = fees.sell_costs(1_000_000, "009816", discount=0.6, min_fee=20)
        self.assertAlmostEqual(e["tax"], 1000.0, places=2)
        self.assertGreater(e["net"], c["net"])

    def test_min_fee_applies(self) -> None:
        import fees

        # 小額成交時手續費以最低收費計
        c = fees.sell_costs(1000, "2330", discount=0.6, min_fee=20)
        self.assertEqual(c["fee"], 20.0)

    def test_zero_amount(self) -> None:
        import fees

        self.assertEqual(fees.sell_costs(0, "2330")["net"], 0.0)
        self.assertEqual(fees.buy_fee(0), 0.0)

    def test_snapshot_carries_net_figures(self) -> None:
        quotes = {"3231": {"price": 150.0, "source": "fubon", "sourceLabel": "富邦"}}
        out = portfolio.compute(SAMPLE, quotes, {"TWD": 1.0, "JPY": 0.2}, 0.6, 20)
        s = out["stocks"][0]

        # 市值 750,000 → 手續費 641.25、證交稅 2,250
        self.assertAlmostEqual(s["sellFee"], 641.25, places=2)
        self.assertAlmostEqual(s["sellTax"], 2250.0, places=2)
        self.assertAlmostEqual(s["netProceeds"], 750000 - 641.25 - 2250, places=2)
        # 淨損益一定比毛損益小
        self.assertLess(s["netUnrealized"], s["unrealized"])
        self.assertFalse(s["isEtf"])
        self.assertAlmostEqual(
            out["totals"]["sellCosts"], s["sellFee"] + s["sellTax"], places=2
        )


class TestRebalance(unittest.TestCase):
    def _snapshot(self, targets: dict[str, Any] | None, price: float = 150.0):
        data = dict(SAMPLE)
        if targets is not None:
            data["targets"] = targets
        quotes = {"3231": {"price": price}}
        return portfolio.compute(data, quotes, {"TWD": 1.0, "JPY": 0.2})

    def test_disabled_when_no_targets(self) -> None:
        r = self._snapshot(None)["rebalance"]
        self.assertFalse(r["enabled"])
        self.assertEqual(r["rows"], [])

    def test_disabled_when_all_zero(self) -> None:
        self.assertFalse(self._snapshot({"stock": 0, "cash": 0})["rebalance"]["enabled"])

    def test_suggests_reducing_overweight_stock(self) -> None:
        # 台股 750,000、現金 204,574 → 總 954,574，台股佔 78.6%
        r = self._snapshot({"stock": 60, "cash": 40})["rebalance"]
        self.assertTrue(r["enabled"])
        self.assertFalse(r["balanced"])

        stock = next(x for x in r["rows"] if x["key"] == "stock")
        cash = next(x for x in r["rows"] if x["key"] == "cash")

        self.assertEqual(stock["action"], "reduce")
        self.assertEqual(cash["action"], "add")
        # 賣出金額與買入金額必然相等
        self.assertAlmostEqual(stock["amount"], cash["amount"], places=2)
        # 調整後台股市值應正好等於目標
        self.assertAlmostEqual(
            stock["current"] - stock["amount"], stock["targetValue"], places=2
        )

    def test_normalizes_targets_that_do_not_sum_to_100(self) -> None:
        r = self._snapshot({"stock": 70, "cash": 0})["rebalance"]
        self.assertAlmostEqual(r["targets"]["stock"], 100.0, places=2)
        self.assertAlmostEqual(r["targets"]["cash"], 0.0, places=2)

    def test_within_band_counts_as_balanced(self) -> None:
        out = self._snapshot({"stock": 50, "cash": 50})
        total = out["totals"]["total"]
        stock_pct = out["totals"]["stockMarketValue"] / total * 100
        # 用實際比例當目標，偏離為 0，應判定為已平衡
        r = self._snapshot({"stock": stock_pct, "cash": 100 - stock_pct})["rebalance"]
        self.assertTrue(r["balanced"])
        self.assertTrue(all(x["action"] == "hold" for x in r["rows"]))

    def test_target_percentages_are_clamped(self) -> None:
        t = portfolio.normalize_targets({"stock": 150, "cash": -20})
        self.assertEqual(t, {"stock": 100.0, "cash": 0.0})
        t2 = portfolio.normalize_targets({"stock": "abc", "cash": None})
        self.assertEqual(t2, {"stock": 0.0, "cash": 0.0})


class TestHistory(unittest.TestCase):
    """用臨時檔案測，不動到真正的 history.jsonl。"""

    def setUp(self) -> None:
        import tempfile
        from pathlib import Path

        import history

        self.tmp = tempfile.TemporaryDirectory()
        self.original = history.DATA_PATH
        history.DATA_PATH = Path(self.tmp.name) / "history.jsonl"
        self.history = history

    def tearDown(self) -> None:
        self.history.DATA_PATH = self.original
        self.tmp.cleanup()

    def _snap(self, total: float, active: str | None = "fubon") -> dict[str, Any]:
        return {
            "connection": {"activeProvider": active},
            "totals": {
                "total": total,
                "stockMarketValue": total * 0.7,
                "stockCostValue": total * 0.6,
                "cashTwd": total * 0.3,
                "unrealized": total * 0.1,
                "netUnrealized": total * 0.09,
                "dividends": 1000,
            },
        }

    def test_skips_when_no_live_provider(self) -> None:
        self.history.record(self._snap(1_000_000, active=None))
        self.assertEqual(self.history.load()["count"], 0)

    def test_skips_when_total_is_zero(self) -> None:
        self.history.record(self._snap(0))
        self.assertEqual(self.history.load()["count"], 0)

    def test_same_day_keeps_last_value(self) -> None:
        self.history.record(self._snap(1_000_000))
        self.history.record(self._snap(1_100_000))
        self.history.record(self._snap(1_050_000))

        out = self.history.load()
        self.assertEqual(out["count"], 1, "同一天只該留一筆")
        self.assertAlmostEqual(out["points"][0]["total"], 1_050_000.0, places=2)

    def test_multiple_days_and_change(self) -> None:
        import json

        # 手動塞三天的資料
        rows = [
            {"date": "2026-07-01", "total": 1_000_000},
            {"date": "2026-07-02", "total": 1_050_000},
            {"date": "2026-07-03", "total": 1_200_000},
        ]
        self.history.DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
        with self.history.DATA_PATH.open("w", encoding="utf-8") as fh:
            for r in rows:
                fh.write(json.dumps(r) + "\n")

        out = self.history.load()
        self.assertEqual(out["count"], 3)
        self.assertEqual(out["firstDate"], "2026-07-01")
        self.assertEqual(out["lastDate"], "2026-07-03")
        self.assertAlmostEqual(out["change"], 200_000.0, places=2)
        self.assertAlmostEqual(out["changePct"], 20.0, places=2)
        # 排序必須是遞增的
        self.assertEqual([p["date"] for p in out["points"]], sorted(r["date"] for r in rows))

    def test_survives_corrupt_lines(self) -> None:
        self.history.DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
        self.history.DATA_PATH.write_text(
            '{"date":"2026-07-01","total":100}\n'
            "這行不是 JSON\n"
            "\n"
            '{"no_date":true}\n'
            '{"date":"2026-07-02","total":200}\n',
            encoding="utf-8",
        )
        out = self.history.load()
        self.assertEqual(out["count"], 2)

    def test_days_filter(self) -> None:
        import json
        from datetime import date, timedelta

        today = date.today()
        rows = [
            {"date": (today - timedelta(days=100)).isoformat(), "total": 100},
            {"date": (today - timedelta(days=5)).isoformat(), "total": 200},
            {"date": today.isoformat(), "total": 300},
        ]
        self.history.DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
        with self.history.DATA_PATH.open("w", encoding="utf-8") as fh:
            for r in rows:
                fh.write(json.dumps(r) + "\n")

        self.assertEqual(self.history.load(days=30)["count"], 2)
        self.assertEqual(self.history.load()["count"], 3)

    def test_empty_history(self) -> None:
        out = self.history.load()
        self.assertEqual(out["count"], 0)
        self.assertIsNone(out["change"])
        self.assertIsNone(out["firstDate"])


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


class TestAutoRelogin(unittest.TestCase):
    def _hub(self, provider: str, f: FakeClient, s: FakeClient) -> MarketDataHub:
        hub = make_hub(provider, f, s)
        return hub

    def test_relogins_when_not_logged_in(self) -> None:
        f = FakeClient("fubon", "富邦", False, {"3231": 150.0})
        s = FakeClient("sinopac", "永豐金", False, {})
        hub = self._hub("auto", f, s)

        calls = {"n": 0}

        def login_fubon() -> tuple[bool, str]:
            calls["n"] += 1
            f._logged_in = True
            return True, "ok"

        hub.set_login_handlers(fubon=login_fubon)

        out = hub.quotes(["3231"])
        self.assertEqual(calls["n"], 1)
        self.assertEqual(out["3231"]["source"], "fubon")

    def test_relogin_cooldown_blocks_second_attempt(self) -> None:
        f = FakeClient("fubon", "富邦", False, {})
        s = FakeClient("sinopac", "永豐金", False, {})
        hub = self._hub("fubon", f, s)

        calls = {"n": 0}
        hub.set_login_handlers(fubon=lambda: (calls.__setitem__("n", calls["n"] + 1), (False, "fail"))[1])

        hub.quotes(["3231"])
        hub.quotes(["3231"])
        self.assertEqual(calls["n"], 1, "冷卻期內不該重複嘗試")

    def test_relogins_when_session_is_dead(self) -> None:
        """帳號顯示已登入但一檔都取不到 → 視為連線已死，重登再試。"""
        f = FakeClient("fubon", "富邦", True, {})  # 登入中但沒有任何報價
        s = FakeClient("sinopac", "永豐金", False, {})
        hub = self._hub("fubon", f, s)

        def revive() -> tuple[bool, str]:
            f._prices["3231"] = 150.0
            return True, "ok"

        hub.set_login_handlers(fubon=revive)

        out = hub.quotes(["3231"])
        self.assertEqual(out["3231"]["price"], 150.0)
        self.assertEqual(f.calls, 2, "應該重試一次")
        self.assertEqual(hub.status()["relogins"]["fubon"], 1)

    def test_auto_mode_logs_in_fallback_on_demand(self) -> None:
        """auto 模式下富邦掛掉時，原本沒登入的永豐應該被按需喚醒。"""
        f = FakeClient("fubon", "富邦", False, {})
        s = FakeClient("sinopac", "永豐金", False, {"3231": 158.5})
        hub = self._hub("auto", f, s)

        hub.set_login_handlers(
            fubon=lambda: (False, "憑證過期"),
            sinopac=lambda: (setattr(s, "_logged_in", True), (True, "ok"))[1],
        )

        out = hub.quotes(["3231"])
        self.assertEqual(out["3231"]["source"], "sinopac")

    def test_fetch_exception_does_not_crash(self) -> None:
        class Exploding(FakeClient):
            def quotes(self, symbols: list[str]) -> dict[str, Any]:
                raise RuntimeError("連線中斷")

        f = Exploding("fubon", "富邦", True, {})
        s = FakeClient("sinopac", "永豐金", True, {"3231": 158.5})
        hub = self._hub("auto", f, s)

        out = hub.quotes(["3231"])
        self.assertEqual(out["3231"]["source"], "sinopac")


class TestBackup(unittest.TestCase):
    def setUp(self) -> None:
        import tempfile
        from pathlib import Path

        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.orig_data = portfolio.DATA_PATH
        self.orig_backup = portfolio.BACKUP_DIR
        portfolio.DATA_PATH = root / "portfolio.json"
        portfolio.BACKUP_DIR = root / "backups"

    def tearDown(self) -> None:
        portfolio.DATA_PATH = self.orig_data
        portfolio.BACKUP_DIR = self.orig_backup
        self.tmp.cleanup()

    def test_backup_created_on_overwrite(self) -> None:
        portfolio.save({"version": 1, "stocks": [], "cash": [], "targets": {}})
        # 第一次寫入時原檔不存在，所以不會有備份
        self.assertEqual(len(list(portfolio.BACKUP_DIR.glob("*.json"))), 0)

        portfolio.save({"version": 1, "stocks": [{"id": "a"}], "cash": [], "targets": {}})
        self.assertEqual(len(list(portfolio.BACKUP_DIR.glob("*.json"))), 1)

    def test_keeps_only_latest_n(self) -> None:
        portfolio.BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        for i in range(30):
            (portfolio.BACKUP_DIR / f"portfolio-2026010{i // 10}-0000{i % 10}.json").write_text("{}")
        portfolio.DATA_PATH.write_text("{}", encoding="utf-8")

        portfolio.save({"version": 1, "stocks": [], "cash": [], "targets": {}})
        left = list(portfolio.BACKUP_DIR.glob("portfolio-*.json"))
        self.assertLessEqual(len(left), portfolio.KEEP_BACKUPS)


class TestSync(unittest.TestCase):
    def setUp(self) -> None:
        import tempfile
        from pathlib import Path

        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.orig_data = portfolio.DATA_PATH
        self.orig_backup = portfolio.BACKUP_DIR
        portfolio.DATA_PATH = root / "portfolio.json"
        portfolio.BACKUP_DIR = root / "backups"

        portfolio.save(
            {
                "version": 1,
                "targets": {"stock": 0, "cash": 0},
                "cash": [],
                "stocks": [
                    {
                        "id": "s1",
                        "symbol": "3231",
                        "name": "緯創",
                        "market": "TSE",
                        "dividends": 26913,
                        "lots": [
                            {"shares": 2000, "cost": 145.5},
                            {"shares": 3000, "cost": 145.0},
                        ],
                    },
                    {
                        "id": "s2",
                        "symbol": "009816",
                        "name": "凱基台灣TOP50",
                        "market": "TSE",
                        "dividends": 0,
                        "lots": [{"shares": 7000, "cost": 13.63}],
                    },
                ],
            }
        )

    def tearDown(self) -> None:
        portfolio.DATA_PATH = self.orig_data
        portfolio.BACKUP_DIR = self.orig_backup
        self.tmp.cleanup()

    def test_plan_classifies_each_symbol(self) -> None:
        import sync

        # 3231 股數相同、均價相同 → same
        # 2330 券商有、本地沒有 → add
        # 009816 沒出現在券商 → local-only
        positions = [
            {"symbol": "3231", "shares": 5000, "avgCost": 145.2},
            {"symbol": "2330", "name": "台積電", "shares": 1000, "avgCost": 900.0},
        ]
        plan = sync.build_plan(positions, "sinopac")
        by = {i["symbol"]: i for i in plan["items"]}

        self.assertEqual(by["3231"]["action"], "same")
        self.assertEqual(by["2330"]["action"], "add")
        self.assertEqual(by["009816"]["action"], "local-only")
        self.assertEqual(sorted(plan["actionable"]), ["2330"])

    def test_plan_flags_cost_difference(self) -> None:
        import sync

        positions = [{"symbol": "3231", "shares": 5000, "avgCost": 150.0}]
        plan = sync.build_plan(positions, "fubon")
        item = next(i for i in plan["items"] if i["symbol"] == "3231")
        self.assertEqual(item["action"], "update")
        self.assertAlmostEqual(item["local"]["avgCost"], 145.2, places=2)
        self.assertAlmostEqual(item["broker"]["avgCost"], 150.0, places=2)

    def test_shrinking_position_is_flagged_and_not_recommended(self) -> None:
        """券商股數比本地少時要標記出來，且不能出現在預設勾選清單裡。"""
        import sync

        positions = [
            # 本地 3231 有 5000 股，券商只有 2000 → 分散在多家券商的典型情況
            {"symbol": "3231", "shares": 2000, "avgCost": 140.21},
            # 這檔券商比較多，屬於安全的更新
            {"symbol": "009816", "shares": 8000, "avgCost": 13.0},
            {"symbol": "3010", "name": "華立", "shares": 1, "avgCost": 130.0},
        ]
        plan = sync.build_plan(positions, "sinopac")
        by = {i["symbol"]: i for i in plan["items"]}

        self.assertTrue(by["3231"]["shrinks"])
        self.assertEqual(by["3231"]["sharesDelta"], -3000)
        self.assertFalse(by["009816"]["shrinks"])
        self.assertTrue(plan["hasShrinking"])

        # 可同步清單包含全部三檔，但預設勾選要排除會縮水的那檔
        self.assertEqual(sorted(plan["actionable"]), ["009816", "3010", "3231"])
        self.assertEqual(sorted(plan["recommended"]), ["009816", "3010"])
        self.assertNotIn("3231", plan["recommended"])

    def test_no_shrinking_flag_when_all_safe(self) -> None:
        import sync

        plan = sync.build_plan([{"symbol": "3231", "shares": 5000, "avgCost": 145.2}], "fubon")
        self.assertFalse(plan["hasShrinking"])

    def test_apply_only_touches_selected(self) -> None:
        import sync

        positions = [
            {"symbol": "3231", "shares": 6000, "avgCost": 150.0},
            {"symbol": "2330", "name": "台積電", "shares": 1000, "avgCost": 900.0},
        ]
        out = sync.apply_plan(positions, ["2330"])
        self.assertEqual(out["applied"], ["2330"])

        data = portfolio.load()
        by = {s["symbol"]: s for s in data["stocks"]}
        # 新增進來了
        self.assertIn("2330", by)
        self.assertAlmostEqual(by["2330"]["lots"][0]["cost"], 900.0, places=2)
        # 沒被選的 3231 保持原樣（兩筆 lots）
        self.assertEqual(len(by["3231"]["lots"]), 2)

    def test_apply_collapses_lots_but_keeps_weighted_average(self) -> None:
        import sync

        positions = [{"symbol": "3231", "shares": 5000, "avgCost": 145.2}]
        sync.apply_plan(positions, ["3231"])

        s = next(x for x in portfolio.load()["stocks"] if x["symbol"] == "3231")
        self.assertEqual(len(s["lots"]), 1, "分批會被收合成單一平均成本部位")
        self.assertAlmostEqual(s["lots"][0]["shares"], 5000, places=2)
        self.assertAlmostEqual(s["lots"][0]["cost"], 145.2, places=4)
        # 股利不該被動到（沒開 importDividends）
        self.assertAlmostEqual(s["dividends"], 26913, places=2)

    def test_apply_can_import_dividends(self) -> None:
        import sync

        positions = [{"symbol": "3231", "shares": 5000, "avgCost": 145.2, "dividends": 30000}]
        sync.apply_plan(positions, ["3231"], import_dividends=True)
        s = next(x for x in portfolio.load()["stocks"] if x["symbol"] == "3231")
        self.assertAlmostEqual(s["dividends"], 30000, places=2)

    def test_apply_ignores_unknown_symbols(self) -> None:
        import sync

        before = len(portfolio.load()["stocks"])
        out = sync.apply_plan([], ["9999"])
        self.assertEqual(out["count"], 0)
        self.assertEqual(len(portfolio.load()["stocks"]), before)

    def test_empty_broker_positions_marks_everything_local_only(self) -> None:
        import sync

        plan = sync.build_plan([], "fubon")
        self.assertEqual(plan["actionable"], [])
        self.assertTrue(all(i["action"] == "local-only" for i in plan["items"]))
        self.assertEqual(plan["counts"].get("local-only"), 2)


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
