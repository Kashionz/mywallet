"""計算與行情調度的單元測試：python -m unittest test_portfolio -v"""

from __future__ import annotations

import unittest
from typing import Any

import fees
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
    def test_day_profit_uses_cost_only_for_today_buys_still_held(self) -> None:
        data = {"stocks": [{"id": "s", "symbol": "X", "lots": [
            {"id": "old", "shares": 100, "cost": 80},
            {"id": "today", "shares": 20, "cost": 112},
        ]}]}
        buys = [{"stockId": "s", "lotId": "today", "side": "buy", "shares": 50, "price": 112}]
        out = portfolio.compute(data, {"X": {"price": 110, "previousClose": 100}}, {"TWD": 1}, day_trades=buys)
        self.assertEqual(out["stocks"][0]["dayPl"], 100 * 10 + 20 * -2)
        self.assertEqual(out["stocks"][0]["unrealized"], 100 * 30 + 20 * -2)
        self.assertEqual(out["totals"]["dayPl"], 960)
        self.assertAlmostEqual(out["totals"]["dayPlPct"], round(960 / 12240 * 100, 2))
        # 隔日不再提供今日買進紀錄，全部按昨收。
        tomorrow = portfolio.compute(data, {"X": {"price": 110, "previousClose": 100}}, {"TWD": 1})
        self.assertEqual(tomorrow["stocks"][0]["dayPl"], 1200)

    def test_today_buys_weighted_cost_fx_and_missing_quote(self) -> None:
        data = {"stocks": [{"id": "s", "symbol": "X", "market": "US", "lots": [
            {"id": "l", "shares": 3, "cost": 100},
        ]}]}
        buys = [
            {"stockId": "s", "lotId": "l", "side": "buy", "shares": 1, "price": 90},
            {"stockId": "s", "lotId": "l", "side": "buy", "shares": 2, "price": 105},
            {"stockId": "other", "lotId": "l", "side": "buy", "shares": 3, "price": 1},
        ]
        out = portfolio.compute(data, {"US:X": {"price": 110}}, {"USD": 32}, day_trades=buys)
        self.assertEqual(out["stocks"][0]["dayPl"], 960)
        out = portfolio.compute(data, {}, {"USD": 32}, day_trades=buys)
        self.assertIsNone(out["stocks"][0]["dayPl"])
        # 有原有部位卻沒有昨收／漲跌價，不能回看似完整的部分損益。
        data["stocks"][0]["lots"].append({"id": "old", "shares": 1, "cost": 100})
        out = portfolio.compute(data, {"US:X": {"price": 110}}, {"USD": 32}, day_trades=buys)
        self.assertIsNone(out["stocks"][0]["dayPl"])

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


class TestSplit(unittest.TestCase):
    def _stock(self) -> dict[str, Any]:
        return {
            "id": "s",
            "symbol": "SNDK",
            "market": "US",
            "sortOrder": 4,
            "lots": [
                {"id": "a", "shares": 2, "cost": 1345, "broker": "cathay"},
                {"id": "b", "shares": 3, "cost": 1000, "broker": ""},
            ],
        }

    def test_forward_split_multiplies_shares_and_keeps_total_cost(self) -> None:
        s = self._stock()
        portfolio.split_stock(s, 1, 8)
        a, b = s["lots"]
        self.assertEqual((a["shares"], a["cost"]), (16, 168.125))
        # 未標記券商的 lot 一樣要調：拆股不分券商
        self.assertEqual((b["shares"], b["cost"]), (24, 125))
        self.assertEqual(a["broker"], "cathay")
        self.assertEqual(s["sortOrder"], 4)

    def test_reverse_split(self) -> None:
        s = self._stock()
        portfolio.split_stock(s, 10, 1)
        self.assertEqual(s["lots"][0]["shares"], 0.2)
        self.assertEqual(s["lots"][0]["cost"], 13450)

    def test_rounds_to_cloud_column_precision(self) -> None:
        s = {"lots": [{"shares": 1000, "cost": 100}]}
        portfolio.split_stock(s, 3, 1)
        self.assertEqual(s["lots"][0]["shares"], 333.33333333)
        self.assertEqual(s["lots"][0]["cost"], 300)

    def test_parse_ratio(self) -> None:
        self.assertEqual(portfolio.parse_split_ratio({"ratioFrom": "1", "ratioTo": 8}), (1, 8))
        for bad in (
            {},
            {"ratioFrom": 1},
            {"ratioFrom": "x", "ratioTo": 2},
            {"ratioFrom": 0, "ratioTo": 2},
            {"ratioFrom": -1, "ratioTo": 2},
            {"ratioFrom": 2, "ratioTo": 2},
            {"ratioFrom": "inf", "ratioTo": 2},
        ):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                portfolio.parse_split_ratio(bad)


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
        out = portfolio.compute(
            SAMPLE, quotes, {"TWD": 1.0, "JPY": 0.2}, fees.table({"twDiscount": 0.6, "twMinFee": 20})
        )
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
        self.assertEqual(t, {"stock": 100.0, "usStock": 0.0, "crypto": 0.0, "cash": 0.0})
        t2 = portfolio.normalize_targets({"stock": "abc", "cash": None})
        self.assertEqual(t2, {"stock": 0.0, "usStock": 0.0, "crypto": 0.0, "cash": 0.0})


# 設計稿（design_handoff README 畫面 6；已移除，見 `git show 7b71ef0:design_handoff_workbench_refactor/README.md`）的七檔持股：代號、名稱、股數、成本、現價
DESIGN_STOCKS = [
    ("2330", "台積電", 500, 540_000, 1180.0),
    ("2603", "長榮", 1000, 236_000, 205.0),
    ("0050", "元大台灣50", 800, 150_400, 198.0),
    ("2882", "國泰金", 2000, 130_000, 68.5),
    ("2454", "聯發科", 100, 142_000, 1310.0),
    ("2412", "中華電", 1000, 124_000, 128.0),
    ("3008", "大立光", 20, 50_000, 2310.0),
]


class TestRebalanceHoldings(unittest.TestCase):
    """rebalance.holdings：台股那一列的買賣金額按市值攤成逐檔股數。

    設計稿的數字：台股 1,395,600、現金 500,000、總資產 1,895,600，目標 70/30
    → 台股超配 +3.62pp，減碼 68,680。
    """

    def _compute(
        self,
        targets: dict[str, Any] | None,
        stocks: list[tuple] = DESIGN_STOCKS,
        cash: float = 500_000,
        quotes: dict[str, dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        data: dict[str, Any] = {
            "stocks": [
                {
                    "id": f"stk-{sym}",
                    "symbol": sym,
                    "name": name,
                    "lots": [{"shares": shares, "cost": cost / shares if shares else 0}],
                }
                for sym, name, shares, cost, _ in stocks
            ],
            "cash": [{"id": "c1", "institution": "銀行", "currency": "TWD", "amount": cash}],
        }
        if targets is not None:
            data["targets"] = targets
        if quotes is None:
            quotes = {sym: {"price": price} for sym, _, _, _, price in stocks}
        return portfolio.compute(data, quotes, {"TWD": 1.0})

    def test_reduce_splits_the_stock_amount_by_market_value(self) -> None:
        out = self._compute({"stock": 70, "cash": 30})
        r = out["rebalance"]
        stock = next(x for x in r["rows"] if x["key"] == "stock")
        self.assertEqual(stock["action"], "reduce")
        self.assertEqual(stock["amount"], 68_680.0)

        self.assertTrue(all(h["category"] == "stock" and h["currency"] == "TWD" for h in r["holdings"]))
        self.assertEqual(
            [{k: v for k, v in h.items() if k not in ("category", "currency")} for h in r["holdings"]],
            [
                {"stockId": "stk-2330", "symbol": "2330", "name": "台積電", "action": "reduce",
                 "shares": 24, "price": 1180.0, "amount": 28_320.0, "hasLivePrice": True},
                {"stockId": "stk-2603", "symbol": "2603", "name": "長榮", "action": "reduce",
                 "shares": 49, "price": 205.0, "amount": 10_045.0, "hasLivePrice": True},
                {"stockId": "stk-0050", "symbol": "0050", "name": "元大台灣50", "action": "reduce",
                 "shares": 39, "price": 198.0, "amount": 7_722.0, "hasLivePrice": True},
                {"stockId": "stk-2882", "symbol": "2882", "name": "國泰金", "action": "reduce",
                 "shares": 98, "price": 68.5, "amount": 6_713.0, "hasLivePrice": True},
                {"stockId": "stk-2412", "symbol": "2412", "name": "中華電", "action": "reduce",
                 "shares": 49, "price": 128.0, "amount": 6_272.0, "hasLivePrice": True},
                {"stockId": "stk-2454", "symbol": "2454", "name": "聯發科", "action": "reduce",
                 "shares": 4, "price": 1310.0, "amount": 5_240.0, "hasLivePrice": True},
            ],
        )
        # 無條件捨去 → 合計不超過類別金額
        self.assertLessEqual(sum(h["amount"] for h in r["holdings"]), stock["amount"])

    def test_add_uses_the_same_proportions(self) -> None:
        # 目標 90/10 → 台股低配，要加碼
        r = self._compute({"stock": 90, "cash": 10})["rebalance"]
        stock = next(x for x in r["rows"] if x["key"] == "stock")
        self.assertEqual(stock["action"], "add")
        self.assertTrue(r["holdings"])
        self.assertTrue(all(h["action"] == "add" for h in r["holdings"]))
        mv = {sym: shares * price for sym, _, shares, _, price in DESIGN_STOCKS}
        total_mv = sum(mv.values())
        for h in r["holdings"]:
            allocated = stock["amount"] * mv[h["symbol"]] / total_mv
            self.assertEqual(h["shares"], int(allocated // h["price"]), h["symbol"])
            self.assertLessEqual(h["amount"], allocated + 1e-6, h["symbol"])
        self.assertLessEqual(sum(h["amount"] for h in r["holdings"]), stock["amount"])

    def test_balanced_has_no_holdings(self) -> None:
        out = self._compute({"stock": 70, "cash": 30})
        pct = out["totals"]["stockMarketValue"] / out["totals"]["total"] * 100
        r = self._compute({"stock": pct, "cash": 100 - pct})["rebalance"]
        self.assertTrue(r["balanced"])
        self.assertEqual(r["holdings"], [])

    def test_within_band_counts_as_hold(self) -> None:
        # 73.62% vs 目標 73%：偏離 0.62pp < 1pp 的門檻
        r = self._compute({"stock": 73, "cash": 27})["rebalance"]
        self.assertTrue(all(x["action"] == "hold" for x in r["rows"]))
        self.assertEqual(r["holdings"], [])

    def test_disabled_has_empty_holdings(self) -> None:
        for targets in (None, {"stock": 0, "cash": 0}):
            r = self._compute(targets)["rebalance"]
            self.assertFalse(r["enabled"])
            self.assertEqual(r["holdings"], [])
        # 總資產 0 也是停用
        r = self._compute({"stock": 70, "cash": 30}, stocks=[], cash=0)["rebalance"]
        self.assertFalse(r["enabled"])
        self.assertEqual(r["holdings"], [])

    def test_zero_price_stock_is_skipped(self) -> None:
        stocks = DESIGN_STOCKS + [("9999", "沒價格", 1000, 0, 0.0)]
        r = self._compute({"stock": 70, "cash": 30}, stocks=stocks)["rebalance"]
        self.assertNotIn("9999", [h["symbol"] for h in r["holdings"]])
        # 價格 0 的那檔市值也是 0，不影響其他檔的比例
        baseline = self._compute({"stock": 70, "cash": 30})["rebalance"]
        self.assertEqual(r["holdings"], baseline["holdings"])

    def test_no_priced_holdings_means_no_suggestions(self) -> None:
        # 台股整檔都沒價格也沒成本 → 市值 0；現金全押 → 台股要「加碼」但沒得攤
        stocks = [("9999", "沒價格", 1000, 0, 0.0)]
        r = self._compute({"stock": 50, "cash": 50}, stocks=stocks)["rebalance"]
        stock = next(x for x in r["rows"] if x["key"] == "stock")
        self.assertEqual(stock["action"], "add")
        self.assertEqual(r["holdings"], [])

    def test_shares_are_floored_and_zero_rows_dropped(self) -> None:
        r = self._compute({"stock": 70, "cash": 30})["rebalance"]
        by_symbol = {h["symbol"]: h for h in r["holdings"]}
        # 聯發科分到 6,446.7 / 1,310 = 4.92 股 → 4，不是四捨五入的 5
        self.assertEqual(by_symbol["2454"]["shares"], 4)
        # 大立光分到 2,273.6 / 2,310 = 0.98 股 → 0 → 整列不出
        self.assertNotIn("3008", by_symbol)
        for h in r["holdings"]:
            self.assertIsInstance(h["shares"], int)
            self.assertGreater(h["shares"], 0)
            self.assertEqual(h["amount"], round(h["shares"] * h["price"], 2))

    def test_exact_division_is_not_lost_to_float_error(self) -> None:
        # 3 × (0.3 / 0.1) 在浮點是 8.999999999999998
        rows = portfolio._rebalance_holdings(
            [{"id": "a", "symbol": "A", "name": "A", "price": 0.1, "marketValue": 0.3,
              "shares": 3, "hasLivePrice": True}],
            "add",
            0.3,
            0.1,
        )
        self.assertEqual(rows[0]["shares"], 9)

    def test_reducing_to_zero_sells_exactly_what_is_held(self) -> None:
        # 目標台股 0% → 全部賣掉；股數不能超過、也不該因浮點少一股
        r = self._compute({"stock": 0, "cash": 100})["rebalance"]
        held = {sym: shares for sym, _, shares, _, _ in DESIGN_STOCKS}
        self.assertEqual({h["symbol"]: h["shares"] for h in r["holdings"]}, held)

    def test_reducing_to_zero_at_cost_price_sells_every_share(self) -> None:
        """沒報價、多批不同成本 → 價格是只留四位小數的成本均價。

        拿「金額 ÷ 那個價格」算股數的話，0050 會變成 1,136 / 1,137 股
        （全部賣掉卻剩一股）；按同比例乘股數就不經過那個四捨五入。
        """
        data = {
            "stocks": [
                {"id": "stk-2330", "symbol": "2330", "name": "台積電",
                 "lots": [{"shares": 3000, "cost": 512.3}, {"shares": 2000, "cost": 987.65}]},
                {"id": "stk-0050", "symbol": "0050", "name": "元大台灣50",
                 "lots": [{"shares": 1000, "cost": 131.7}, {"shares": 137, "cost": 152.35}]},
                {"id": "stk-2412", "symbol": "2412", "name": "中華電",
                 "lots": [{"shares": 1000, "cost": 118.5}]},
            ],
            "cash": [{"id": "c1", "institution": "銀行", "currency": "TWD", "amount": 100_000}],
            "targets": {"stock": 0, "cash": 100},
        }
        out = portfolio.compute(data, {}, {"TWD": 1.0})
        by_symbol = {h["symbol"]: h for h in out["rebalance"]["holdings"]}
        self.assertEqual(
            {sym: h["shares"] for sym, h in by_symbol.items()},
            {"2330": 5000, "0050": 1137, "2412": 1000},
        )
        self.assertEqual(by_symbol["0050"]["price"], 134.1882)  # 均價 134.18821…

    def test_stocks_without_live_price_participate_and_are_flagged(self) -> None:
        # 台積電沒報價 → 以成本價（1,080）計市值，類別金額也是用這個市值算的
        quotes = {sym: {"price": price} for sym, _, _, _, price in DESIGN_STOCKS if sym != "2330"}
        out = self._compute({"stock": 0, "cash": 100}, quotes=quotes)
        tsmc = next(s for s in out["stocks"] if s["symbol"] == "2330")
        self.assertFalse(tsmc["hasLivePrice"])
        rows = {h["symbol"]: h for h in out["rebalance"]["holdings"]}
        self.assertEqual(rows["2330"]["price"], 1080.0)
        self.assertEqual(rows["2330"]["shares"], 500)
        self.assertFalse(rows["2330"]["hasLivePrice"])
        self.assertTrue(all(h["hasLivePrice"] for s, h in rows.items() if s != "2330"))

    def test_negative_market_value_gives_no_suggestions(self) -> None:
        # 成本填成負數又沒報價 → 市值 < 0，類別金額本身沒有意義
        stocks = DESIGN_STOCKS + [("9999", "壞資料", 1000, -50_000, 0.0)]
        quotes = {sym: {"price": price} for sym, _, _, _, price in DESIGN_STOCKS}
        r = self._compute({"stock": 50, "cash": 50}, stocks=stocks, quotes=quotes)["rebalance"]
        self.assertEqual(r["holdings"], [])

    def test_sorted_by_amount_desc_then_symbol(self) -> None:
        # 兩檔市值相同 → 金額相同，以代號排；最大的一檔在最前
        stocks = [
            ("2412", "中華電", 1000, 100_000, 100.0),
            ("1101", "台泥", 1000, 100_000, 100.0),
            ("2330", "台積電", 1000, 1_000_000, 1000.0),
        ]
        r = self._compute({"stock": 50, "cash": 50}, stocks=stocks, cash=0)["rebalance"]
        amounts = [h["amount"] for h in r["holdings"]]
        self.assertEqual(amounts, sorted(amounts, reverse=True))
        self.assertEqual([h["symbol"] for h in r["holdings"]], ["2330", "1101", "2412"])

    def test_existing_rebalance_fields_are_unchanged(self) -> None:
        out = self._compute({"stock": 70, "cash": 30})
        totals = out["totals"]
        without = portfolio._rebalance(
            {"stock": 70, "cash": 30},
            {"stock": totals["stockMarketValue"], "cash": totals["cashTwd"]},
            totals["total"],
        )
        self.assertEqual(without["holdings"], [])
        strip = lambda d: {k: v for k, v in d.items() if k != "holdings"}  # noqa: E731
        self.assertEqual(strip(out["rebalance"]), strip(without))

    def test_amount_is_gross_without_fees(self) -> None:
        # 手續費／證交稅只在 trades preview 算；這裡是 股數 × 價格
        r = self._compute({"stock": 70, "cash": 30})["rebalance"]
        tsmc = next(h for h in r["holdings"] if h["symbol"] == "2330")
        self.assertEqual(tsmc["amount"], 24 * 1180.0)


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

    def _snap(
        self,
        total: float,
        active: str | None = "fubon",
        liabilities: float | None = 0.0,
    ) -> dict[str, Any]:
        totals: dict[str, Any] = {
            "total": total,
            "stockMarketValue": total * 0.7,
            "stockCostValue": total * 0.6,
            "cashTwd": total * 0.3,
            "unrealized": total * 0.1,
            "netUnrealized": total * 0.09,
            "dividends": 1000,
        }
        # liabilities=None 模擬「compute() 還沒有這個欄位」的舊行為
        if liabilities is not None:
            totals["liabilities"] = liabilities
            totals["netWorth"] = total - liabilities
        return {"connection": {"activeProvider": active}, "totals": totals}

    def test_skips_when_no_live_provider(self) -> None:
        self.history.record(self._snap(1_000_000, active=None))
        self.assertEqual(self.history.load()["count"], 0)

    def test_skips_when_total_is_zero(self) -> None:
        self.history.record(self._snap(0))
        self.assertEqual(self.history.load()["count"], 0)

    def test_records_liabilities_and_net_worth(self) -> None:
        """走勢圖要畫淨資產，所以這兩欄必須真的落到 jsonl 裡。"""
        self.history.record(self._snap(1_000_000, liabilities=250_000))
        point = self.history.load()["points"][0]
        self.assertAlmostEqual(point["liabilities"], 250_000.0, places=2)
        self.assertAlmostEqual(point["netWorth"], 750_000.0, places=2)

    def test_zero_liabilities_is_recorded_as_zero_not_missing(self) -> None:
        """沒有負債是**有值的 0**，不是缺值 —— 走勢圖靠這個區分要不要畫線。"""
        self.history.record(self._snap(1_000_000, liabilities=0))
        point = self.history.load()["points"][0]
        self.assertEqual(point["liabilities"], 0.0)
        self.assertAlmostEqual(point["netWorth"], 1_000_000.0, places=2)

    def test_missing_liabilities_stays_none(self) -> None:
        """totals 裡沒有這兩欄時寫 None，**不要補 0** ——
        補 0 會在走勢圖上畫出一段「負債從無到有」的假斜坡。"""
        self.history.record(self._snap(1_000_000, liabilities=None))
        point = self.history.load()["points"][0]
        self.assertIsNone(point["liabilities"])
        self.assertIsNone(point["netWorth"])

    def test_old_rows_without_the_fields_survive_load(self) -> None:
        """加欄位之前寫下的列連鍵都沒有，讀取不能因此掛掉。"""
        import json

        self.history.DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
        self.history.DATA_PATH.write_text(
            json.dumps({"date": "2026-07-01", "total": 100}) + "\n",
            encoding="utf-8",
        )
        point = self.history.load()["points"][0]
        self.assertNotIn("liabilities", point)
        self.assertNotIn("netWorth", point)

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

    def test_fubon_zero_last_price_uses_close_price(self) -> None:
        """盤後 lastPrice 常是 0，收盤在 closePrice。0 不能變成現價。"""
        q = FubonClient._parse_quote({
            "symbol": "009816",
            "lastPrice": 0,
            "closePrice": 16.87,
            "previousClose": 17.04,
            "change": -0.17,
            "isClose": True,
            "date": "2026-10-08",
        })
        assert q is not None
        self.assertEqual(q["price"], 16.87)
        self.assertAlmostEqual(q["change"], -0.17)

    def test_fubon_zero_without_close_is_missing(self) -> None:
        """只剩昨收／參考價時不當成成交，交給收盤價後援。"""
        self.assertIsNone(FubonClient._parse_quote({
            "symbol": "2345",
            "lastPrice": 0,
            "previousClose": 2070,
            "referencePrice": 2070,
        }))

    def test_fubon_accepts_numeric_strings(self) -> None:
        q = FubonClient._parse_quote({"symbol": "2345", "lastPrice": "2,070.00", "previousClose": "2015"})
        assert q is not None
        self.assertEqual(q["price"], 2070.0)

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

        class Flat:
            code = "2345"
            close = 0

        self.assertIsNone(SinopacClient._parse_snapshot(Flat()))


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
    cfg.auto_login = True
    cfg.sinopac_auto_login = True
    cfg.fubon_auto_login = True
    return MarketDataHub(cfg, fubon=fubon, sinopac=sinopac)


class TestMarketDataHub(unittest.TestCase):
    def test_auto_prefers_sinopac(self) -> None:
        f = FakeClient("fubon", "富邦", True, {"3231": 999.0})
        s = FakeClient("sinopac", "永豐金", True, {"3231": 150.0})
        hub = make_hub("auto", f, s)

        out = hub.quotes(["3231"])
        self.assertEqual(out["3231"]["price"], 150.0)
        self.assertEqual(out["3231"]["source"], "sinopac")
        self.assertEqual(f.calls, 0)  # 永豐有價就不會去打富邦
        self.assertEqual(hub.status()["activeProvider"], "sinopac")

    def test_auto_falls_back_when_sinopac_offline(self) -> None:
        f = FakeClient("fubon", "富邦", True, {"3231": 158.5})
        s = FakeClient("sinopac", "永豐金", False, {})
        hub = make_hub("auto", f, s)

        out = hub.quotes(["3231"])
        self.assertEqual(out["3231"]["source"], "fubon")
        self.assertEqual(s.calls, 0)  # 沒登入就不會發請求
        self.assertEqual(hub.status()["activeProvider"], "fubon")

    def test_auto_falls_back_per_symbol(self) -> None:
        """永豐有連線但缺某一檔時，缺的那檔改由富邦補。"""
        f = FakeClient("fubon", "富邦", True, {"009816": 14.2})
        s = FakeClient("sinopac", "永豐金", True, {"3231": 150.0})
        hub = make_hub("auto", f, s)

        out = hub.quotes(["3231", "009816"])
        self.assertEqual(out["3231"]["source"], "sinopac")
        self.assertEqual(out["009816"]["source"], "fubon")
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

    def test_disabled_sinopac_auto_login_blocks_quote_and_account_login(self) -> None:
        f = FakeClient("fubon", "富邦", False, {})
        s = FakeClient("sinopac", "永豐金", False, {})
        cfg = settings.load()
        cfg.provider = "sinopac"
        cfg.auto_login = True
        cfg.sinopac_auto_login = False
        hub = MarketDataHub(cfg, fubon=f, sinopac=s)
        calls: list[int] = []

        def login_sinopac() -> tuple[bool, str]:
            calls.append(1)
            return True, "ok"

        hub.set_login_handlers(sinopac=login_sinopac)

        self.assertIsNone(hub.quotes(["3231"])["3231"])
        self.assertFalse(hub.ensure_logged_in("sinopac"))
        self.assertEqual(calls, [])

    def test_disabled_fubon_auto_login_blocks_sync_login(self) -> None:
        """富邦開關關著：庫存／交割戶同步不替使用者登入，回「請先登入」那條路。"""
        f = FakeClient("fubon", "富邦", False, {})
        s = FakeClient("sinopac", "永豐金", False, {})
        cfg = settings.load()
        cfg.provider = "fubon"
        cfg.auto_login = True
        cfg.sinopac_auto_login = True
        cfg.fubon_auto_login = False
        hub = MarketDataHub(cfg, fubon=f, sinopac=s)
        calls: list[int] = []

        def login_fubon() -> tuple[bool, str]:
            calls.append(1)
            return True, "ok"

        hub.set_login_handlers(fubon=login_fubon)
        self.assertFalse(hub.ensure_logged_in("fubon"))
        self.assertEqual(calls, [])

        # 打開開關（reload_config → apply_config）之後才會登入
        cfg.fubon_auto_login = True
        hub.apply_config(cfg)
        self.assertTrue(hub.ensure_logged_in("fubon"))
        self.assertEqual(calls, [1])

    def test_master_auto_login_switch_blocks_both_brokers(self) -> None:
        cfg = settings.load()
        cfg.auto_login = False
        cfg.sinopac_auto_login = True
        cfg.fubon_auto_login = True
        hub = MarketDataHub(cfg, fubon=FakeClient("fubon", "富邦", False, {}), sinopac=FakeClient("sinopac", "永豐金", False, {}))
        hub.set_login_handlers(fubon=lambda: (True, "ok"), sinopac=lambda: (True, "ok"))
        self.assertFalse(hub.ensure_logged_in("fubon"))
        self.assertFalse(hub.ensure_logged_in("sinopac"))

    def test_empty_sinopac_quote_does_not_trigger_relogin(self) -> None:
        f = FakeClient("fubon", "富邦", False, {})
        s = FakeClient("sinopac", "永豐金", True, {})
        hub = self._hub("sinopac", f, s)
        calls: list[int] = []

        def login_sinopac() -> tuple[bool, str]:
            calls.append(1)
            return True, "ok"

        hub.set_login_handlers(sinopac=login_sinopac)

        self.assertIsNone(hub.quotes(["3231"])["3231"])
        self.assertEqual(calls, [])
        self.assertEqual(s.calls, 1)

    def test_relogins_when_not_logged_in(self) -> None:
        f = FakeClient("fubon", "富邦", False, {})
        s = FakeClient("sinopac", "永豐金", False, {"3231": 150.0})
        hub = self._hub("auto", f, s)

        calls = {"n": 0}

        def login_sinopac() -> tuple[bool, str]:
            calls["n"] += 1
            s._logged_in = True
            return True, "ok"

        hub.set_login_handlers(sinopac=login_sinopac)

        out = hub.quotes(["3231"])
        self.assertEqual(calls["n"], 1)
        self.assertEqual(out["3231"]["source"], "sinopac")

    def test_relogin_cooldown_blocks_second_attempt(self) -> None:
        f = FakeClient("fubon", "富邦", False, {})
        s = FakeClient("sinopac", "永豐金", False, {})
        hub = self._hub("fubon", f, s)

        calls = {"n": 0}
        hub.set_login_handlers(fubon=lambda: (calls.__setitem__("n", calls["n"] + 1), (False, "fail"))[1])

        hub.quotes(["3231"])
        hub.quotes(["3231"])
        self.assertEqual(calls["n"], 1, "冷卻期內不該重複嘗試")

    def test_empty_fubon_quotes_do_not_trigger_login(self) -> None:
        """空報價不是登入失效的證據，不能拿已存帳密重送。"""
        f = FakeClient("fubon", "富邦", True, {})  # 登入中但沒有任何報價
        s = FakeClient("sinopac", "永豐金", False, {})
        hub = self._hub("fubon", f, s)

        def revive() -> tuple[bool, str]:
            f._prices["3231"] = 150.0
            return True, "ok"

        hub.set_login_handlers(fubon=revive)

        out = hub.quotes(["3231"])
        self.assertIsNone(out["3231"])
        self.assertEqual(f.calls, 1)
        self.assertNotIn("fubon", hub.status()["relogins"])

    def test_auto_mode_logs_in_fallback_on_demand(self) -> None:
        """auto 模式下永豐掛掉時，原本沒登入的富邦應該被按需喚醒。"""
        f = FakeClient("fubon", "富邦", False, {"3231": 158.5})
        s = FakeClient("sinopac", "永豐金", False, {})
        hub = self._hub("auto", f, s)

        hub.set_login_handlers(
            sinopac=lambda: (False, "token 失效"),
            fubon=lambda: (setattr(f, "_logged_in", True), (True, "ok"))[1],
        )

        out = hub.quotes(["3231"])
        self.assertEqual(out["3231"]["source"], "fubon")

    def test_fetch_exception_does_not_crash(self) -> None:
        class Exploding(FakeClient):
            def quotes(self, symbols: list[str]) -> dict[str, Any]:
                raise RuntimeError("連線中斷")

        f = FakeClient("fubon", "富邦", True, {"3231": 158.5})
        s = Exploding("sinopac", "永豐金", True, {})
        hub = self._hub("auto", f, s)

        out = hub.quotes(["3231"])
        self.assertEqual(out["3231"]["source"], "fubon")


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
    """同步一律只碰「該券商」的批次。"""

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

    def _seed(self, lots: list[dict[str, Any]], symbol: str = "3231") -> None:
        portfolio.save(
            {
                "version": 1,
                "targets": {"stock": 0, "cash": 0},
                "cash": [],
                "stocks": [
                    {
                        "id": "s1",
                        "symbol": symbol,
                        "name": "緯創",
                        "market": "TSE",
                        "dividends": 26913,
                        "lots": lots,
                    }
                ],
            }
        )

    # ---------- 未標記的保護 ----------

    def test_untagged_lots_block_sync(self) -> None:
        """未標記券商的批次可能就是這家的部位，直接新增會重複計算。"""
        import sync

        self._seed([{"shares": 5000, "cost": 145.2}])  # 沒有 broker
        plan = sync.build_plan([{"symbol": "3231", "shares": 2000, "avgCost": 140.21}], "sinopac")

        item = next(i for i in plan["items"] if i["symbol"] == "3231")
        self.assertEqual(item["action"], "untagged")
        self.assertAlmostEqual(item["untaggedShares"], 5000)
        self.assertEqual(plan["actionable"], [])
        self.assertEqual(plan["needsTagging"], ["3231"])

    def test_apply_skips_untagged(self) -> None:
        import sync

        self._seed([{"shares": 5000, "cost": 145.2}])
        out = sync.apply_plan(
            [{"symbol": "3231", "shares": 2000, "avgCost": 140.21}], ["3231"], "sinopac"
        )
        self.assertEqual(out["applied"], [])
        self.assertEqual(out["skipped"], ["3231"])
        # 原本的批次一股都沒動
        s = portfolio.load()["stocks"][0]
        self.assertEqual(len(s["lots"]), 1)
        self.assertAlmostEqual(s["lots"][0]["shares"], 5000)

    # ---------- 只比對該券商 ----------

    def test_compares_only_its_own_lots(self) -> None:
        """永豐 2000 + 國泰 3000，永豐回報 2000 → 應判定一致，而不是要縮水。"""
        import sync

        self._seed(
            [
                {"shares": 2000, "cost": 140.21, "broker": "sinopac"},
                {"shares": 3000, "cost": 147.5, "broker": "cathay"},
            ]
        )
        plan = sync.build_plan([{"symbol": "3231", "shares": 2000, "avgCost": 140.21}], "sinopac")

        item = next(i for i in plan["items"] if i["symbol"] == "3231")
        self.assertEqual(item["action"], "same")
        self.assertAlmostEqual(item["local"]["shares"], 2000)
        self.assertAlmostEqual(item["otherShares"], 3000)
        self.assertEqual(plan["actionable"], [])

    def test_update_replaces_only_that_broker(self) -> None:
        import sync

        self._seed(
            [
                {"shares": 2000, "cost": 140.21, "broker": "sinopac"},
                {"shares": 3000, "cost": 147.5, "broker": "cathay"},
            ]
        )
        # 永豐加碼到 2500
        sync.apply_plan(
            [{"symbol": "3231", "shares": 2500, "avgCost": 141.0}], ["3231"], "sinopac"
        )

        s = portfolio.load()["stocks"][0]
        by_broker = {l.get("broker"): l for l in s["lots"]}
        self.assertAlmostEqual(by_broker["sinopac"]["shares"], 2500)
        self.assertAlmostEqual(by_broker["sinopac"]["cost"], 141.0)
        # 國泰那筆完全沒動
        self.assertAlmostEqual(by_broker["cathay"]["shares"], 3000)
        self.assertAlmostEqual(by_broker["cathay"]["cost"], 147.5)
        # 總股數 = 2500 + 3000
        self.assertAlmostEqual(sum(l["shares"] for l in s["lots"]), 5500)

    def test_broker_reduction_is_not_dangerous_anymore(self) -> None:
        """永豐真的減碼時只會動永豐那筆，不會波及其他券商。"""
        import sync

        self._seed(
            [
                {"shares": 2000, "cost": 140.21, "broker": "sinopac"},
                {"shares": 3000, "cost": 147.5, "broker": "cathay"},
            ]
        )
        plan = sync.build_plan([{"symbol": "3231", "shares": 1000, "avgCost": 140.0}], "sinopac")
        self.assertEqual(next(i for i in plan["items"])["action"], "update")

        sync.apply_plan([{"symbol": "3231", "shares": 1000, "avgCost": 140.0}], ["3231"], "sinopac")
        s = portfolio.load()["stocks"][0]
        self.assertAlmostEqual(sum(l["shares"] for l in s["lots"]), 4000)

    def test_add_when_broker_has_new_symbol(self) -> None:
        import sync

        self._seed([{"shares": 2000, "cost": 140.21, "broker": "sinopac"}])
        plan = sync.build_plan(
            [
                {"symbol": "3231", "shares": 2000, "avgCost": 140.21},
                {"symbol": "3010", "name": "華立", "shares": 1, "avgCost": 130.0},
            ],
            "sinopac",
        )
        by = {i["symbol"]: i for i in plan["items"]}
        self.assertEqual(by["3010"]["action"], "add")
        self.assertEqual(by["3231"]["action"], "same")

        sync.apply_plan(
            [{"symbol": "3010", "name": "華立", "shares": 1, "avgCost": 130.0}],
            ["3010"],
            "sinopac",
        )
        symbols = {s["symbol"] for s in portfolio.load()["stocks"]}
        self.assertIn("3010", symbols)

    def test_other_brokers_stock_not_listed(self) -> None:
        """整檔都在別家券商時，不該出現在這家的比對清單裡。"""
        import sync

        self._seed([{"shares": 7000, "cost": 13.63, "broker": "cathay"}], symbol="009816")
        plan = sync.build_plan([], "sinopac")
        self.assertEqual(plan["items"], [])

    def test_local_only_when_broker_lost_the_position(self) -> None:
        import sync

        self._seed([{"shares": 2000, "cost": 140.21, "broker": "sinopac"}])
        plan = sync.build_plan([], "sinopac")
        item = plan["items"][0]
        self.assertEqual(item["action"], "local-only")
        self.assertIsNone(item["broker"])
        # 券商整份回 0 筆：多半是查詢異常，前端據此警告
        self.assertTrue(plan["brokerEmpty"])

    def test_broker_empty_is_only_flagged_when_something_would_be_removed(self) -> None:
        import sync

        self._seed([{"shares": 2000, "cost": 140.21, "broker": "sinopac"}])
        self.assertFalse(sync.build_plan([], "fubon")["brokerEmpty"])
        self.assertFalse(
            sync.build_plan([{"symbol": "2330", "shares": 1, "avgCost": 1.0}], "sinopac")["brokerEmpty"]
        )

    def test_foreign_holdings_are_not_compared(self) -> None:
        """美股（複委託）標了永豐也不比對：券商庫存只有台股，比了就會被列成 local-only。"""
        import sync

        portfolio.save(
            {
                "version": 1,
                "targets": {},
                "cash": [],
                "stocks": [
                    {"id": "us", "symbol": "AAPL", "name": "Apple", "market": "US", "dividends": 0,
                     "lots": [{"shares": 10, "cost": 150, "broker": "sinopac"}]},
                ],
            }
        )
        plan = sync.build_plan([], "sinopac")
        self.assertEqual(plan["items"], [])
        self.assertEqual(plan["removable"], [])

    # ---------- local-only 的移除 ----------

    def test_local_only_never_enters_recommended(self) -> None:
        """移除是破壞性操作，預設一個都不能被勾起來。"""
        import sync

        self._seed([{"shares": 2000, "cost": 140.21, "broker": "sinopac"}])
        plan = sync.build_plan([], "sinopac")
        self.assertEqual(plan["recommended"], [])
        self.assertEqual(plan["actionable"], [])
        self.assertEqual(plan["removable"], ["3231"])

    def test_symbols_alone_cannot_remove(self) -> None:
        """把 local-only 的代碼塞進 symbols 也刪不掉 —— 移除只認 remove_symbols。"""
        import sync

        self._seed([{"shares": 2000, "cost": 140.21, "broker": "sinopac"}])
        out = sync.apply_plan([], ["3231"], "sinopac")
        self.assertEqual(out["removed"], [])
        self.assertEqual(len(portfolio.load()["stocks"]), 1)

    def test_remove_drops_only_that_brokers_lots(self) -> None:
        """永豐賣光、國泰還在 → 只拿掉永豐那筆，整檔要留著。"""
        import sync

        self._seed(
            [
                {"shares": 2000, "cost": 140.21, "broker": "sinopac"},
                {"shares": 3000, "cost": 147.5, "broker": "cathay"},
            ]
        )
        out = sync.apply_plan([], [], "sinopac", remove_symbols=["3231"])

        self.assertEqual(out["removedCount"], 1)
        entry = out["removed"][0]
        self.assertAlmostEqual(entry["shares"], 2000)
        self.assertFalse(entry["removedStock"])

        s = portfolio.load()["stocks"][0]
        self.assertEqual(len(s["lots"]), 1)
        self.assertEqual(s["lots"][0]["broker"], "cathay")
        self.assertAlmostEqual(s["lots"][0]["shares"], 3000)
        # 累計股利不該因為少了一家券商就消失
        self.assertAlmostEqual(s["dividends"], 26913)

    def test_remove_last_broker_drops_whole_stock(self) -> None:
        import sync

        self._seed([{"shares": 2000, "cost": 140.21, "broker": "sinopac"}])
        plan = sync.build_plan([], "sinopac")
        item = plan["items"][0]
        # plan 要先告訴前端「整檔會消失」以及會一併失去的股利
        self.assertTrue(item["removesStock"])
        self.assertAlmostEqual(item["stockDividends"], 26913)

        out = sync.apply_plan([], [], "sinopac", remove_symbols=["3231"])
        self.assertTrue(out["removed"][0]["removedStock"])
        self.assertAlmostEqual(out["removed"][0]["dividends"], 26913)
        self.assertEqual(portfolio.load()["stocks"], [])

    def test_local_only_with_untagged_lots_is_shown_as_untagged(self) -> None:
        """apply 會略過有未標記批次的檔，所以 plan 就不該給一個勾了沒用的選項。"""
        import sync

        self._seed(
            [
                {"shares": 2000, "cost": 140.21, "broker": "sinopac"},
                {"shares": 1000, "cost": 150.0},  # 未標記
            ]
        )
        plan = sync.build_plan([], "sinopac")
        item = plan["items"][0]
        self.assertEqual(item["action"], "untagged")
        self.assertEqual(plan["removable"], [])
        # 也要進待標記警告，使用者才知道要先去補券商
        self.assertEqual(plan["needsTagging"], ["3231"])

    def test_remove_skips_when_untagged_lots_exist(self) -> None:
        """未標記的批次可能就是這家的部位，判斷不了就不准刪。"""
        import sync

        self._seed(
            [
                {"shares": 2000, "cost": 140.21, "broker": "sinopac"},
                {"shares": 1000, "cost": 150.0},  # 未標記
            ]
        )
        out = sync.apply_plan([], [], "sinopac", remove_symbols=["3231"])
        self.assertEqual(out["removed"], [])
        self.assertEqual(out["skipped"], ["3231"])
        self.assertEqual(len(portfolio.load()["stocks"][0]["lots"]), 2)

    def test_remove_ignored_when_broker_reports_it_again(self) -> None:
        """plan 是稍早算的；套用當下券商又查得到就不該刪。"""
        import sync

        self._seed([{"shares": 2000, "cost": 140.21, "broker": "sinopac"}])
        out = sync.apply_plan(
            [{"symbol": "3231", "shares": 2000, "avgCost": 140.21}],
            [],
            "sinopac",
            remove_symbols=["3231"],
        )
        self.assertEqual(out["removed"], [])
        self.assertEqual(len(portfolio.load()["stocks"]), 1)

    def test_remove_never_touches_brokers_without_api(self) -> None:
        """國泰、凱基沒有 API，連同步入口都不該存在。"""
        import sync

        self._seed([{"shares": 3000, "cost": 147.5, "broker": "cathay"}])
        with self.assertRaises(ValueError):
            sync.apply_plan([], [], "cathay", remove_symbols=["3231"])
        self.assertEqual(len(portfolio.load()["stocks"]), 1)

    def test_fubon_syncs_only_its_own_lots(self) -> None:
        """富邦是帳務來源：只替換富邦的批次，永豐的批次不動。"""
        import brokers
        import sync

        self.assertTrue(brokers.has_api("fubon"))
        self.assertTrue(brokers.has_quotes("fubon"))
        self._seed(
            [
                {"shares": 1000, "cost": 100.0, "broker": "fubon"},
                {"shares": 2000, "cost": 140.0, "broker": "sinopac"},
            ]
        )
        sync.apply_plan(
            [{"symbol": "3231", "shares": 1500, "avgCost": 101.0}],
            ["3231"],
            "fubon",
        )
        lots = portfolio.load()["stocks"][0]["lots"]
        self.assertEqual(
            sorted((l["broker"], l["shares"], l["cost"]) for l in lots),
            [("fubon", 1500.0, 101.0), ("sinopac", 2000, 140.0)],
        )

    def test_update_wins_over_remove_on_conflict(self) -> None:
        """同一檔同時出現在兩份清單時，以不刪為安全側。"""
        import sync

        self._seed([{"shares": 2000, "cost": 140.21, "broker": "sinopac"}])
        out = sync.apply_plan(
            [{"symbol": "3231", "shares": 2500, "avgCost": 141.0}],
            ["3231"],
            "sinopac",
            remove_symbols=["3231"],
        )
        self.assertEqual(out["applied"], ["3231"])
        self.assertEqual(out["removed"], [])
        self.assertAlmostEqual(portfolio.load()["stocks"][0]["lots"][0]["shares"], 2500)

    # ---------- 券商代號正規化 ----------

    def test_resolve_data_dir_respects_env(self) -> None:
        import os
        import tempfile
        from pathlib import Path

        with tempfile.TemporaryDirectory() as tmp:
            os.environ["MYWALLET_DATA_DIR"] = tmp
            try:
                self.assertEqual(portfolio.resolve_data_dir(), Path(tmp))
            finally:
                os.environ.pop("MYWALLET_DATA_DIR", None)
        # 未設定時應落在 backend/data 底下
        self.assertEqual(portfolio.resolve_data_dir().name, "data")

    def test_broker_aliases_normalize(self) -> None:
        import brokers

        self.assertEqual(brokers.normalize("永豐金證券"), "sinopac")
        self.assertEqual(brokers.normalize("永豐"), "sinopac")
        self.assertEqual(brokers.normalize("SINOPAC"), "sinopac")
        self.assertEqual(brokers.normalize("國泰"), "cathay")
        self.assertEqual(brokers.normalize("元大證券"), "yuanta")
        self.assertEqual(brokers.normalize(""), "")
        self.assertEqual(brokers.normalize(None), "")
        # 不認識的原樣保留，使用者想寫什麼都行
        self.assertEqual(brokers.normalize("玉山證券"), "玉山證券")
        self.assertEqual(brokers.label(""), "未指定")
        self.assertTrue(brokers.has_api("sinopac"))
        self.assertFalse(brokers.has_api("cathay"))
        self.assertTrue(brokers.has_api("fubon"))
        self.assertFalse(brokers.has_api("yuanta"))

    def test_normalize_stock_keeps_broker(self) -> None:
        item = portfolio.normalize_stock(
            {
                "symbol": "3231",
                "lots": [
                    {"shares": 1000, "cost": 140, "broker": "永豐金"},
                    {"shares": 1000, "cost": 150},
                ],
            }
        )
        self.assertEqual(item["lots"][0]["broker"], "sinopac")
        self.assertEqual(item["lots"][1]["broker"], "")

    # ---------- 券商彙總 ----------

    def test_broker_allocation(self) -> None:
        self._seed(
            [
                {"shares": 2000, "cost": 140.21, "broker": "sinopac"},
                {"shares": 3000, "cost": 147.5, "broker": "cathay"},
            ]
        )
        data = portfolio.load()
        out = portfolio.compute(data, {"3231": {"price": 160.0}}, {"TWD": 1.0})
        alloc = {a["label"]: a for a in out["brokerAllocation"]}

        self.assertAlmostEqual(alloc["永豐"]["value"], 2000 * 160.0)
        self.assertAlmostEqual(alloc["國泰"]["value"], 3000 * 160.0)
        self.assertTrue(alloc["永豐"]["hasApi"])
        self.assertFalse(alloc["國泰"]["hasApi"])
        self.assertAlmostEqual(sum(a["percent"] for a in out["brokerAllocation"]), 100.0, delta=0.05)


class TestSinopacRateGuard(unittest.TestCase):
    def test_cache_seconds_floor(self) -> None:
        c = SinopacClient(cache_seconds=3)
        self.assertGreaterEqual(c.cache_seconds, 15)
        c.cache_seconds = 5
        self.assertGreaterEqual(c.cache_seconds, 15)
        c.cache_seconds = 60
        self.assertEqual(c.cache_seconds, 60)


class TestLiabilities(unittest.TestCase):
    def _data(self):
        return {
            "version": 1,
            "stocks": [],
            "cash": [{"id": "c1", "institution": "台銀", "currency": "TWD", "amount": 100000.0}],
            "liabilities": [
                {
                    "id": "lia-home",
                    "kind": "loan",
                    "institution": "房貸",
                    "currency": "TWD",
                    "balance": 3000000.0,
                    "rate": 2.1,
                    "monthlyPayment": 20000.0,
                    "dueDay": 10,
                    "cashId": "c1",
                    "note": "",
                },
                {
                    "id": "lia-jpy",
                    "kind": "loan",
                    "institution": "日圓貸",
                    "currency": "JPY",
                    "balance": 1000000.0,
                    "rate": 1.0,
                    "monthlyPayment": 0.0,
                    "dueDay": 0,
                    "cashId": "",
                    "note": "",
                },
            ],
            "targets": {"stock": 70, "cash": 30},
        }

    def test_normalize_liability_defaults(self):
        row = portfolio.normalize_liability({"institution": "卡", "kind": "card"})
        self.assertTrue(row["id"].startswith("lia-"))
        self.assertEqual(row["currency"], "TWD")
        self.assertEqual(row["balance"], 0.0)
        self.assertEqual(row["dueDay"], 0)
        self.assertEqual(row["termMonths"], 0)
        self.assertEqual(row["cashId"], "")
        self.assertEqual(row["dueAckDate"], "")

    def test_normalize_liability_rejects_unknown_kind(self):
        row = portfolio.normalize_liability({"institution": "x", "kind": "mortgage"})
        self.assertEqual(row["kind"], "loan")

    def test_normalize_liability_clamps_due_day(self):
        self.assertEqual(portfolio.normalize_liability({"dueDay": 99})["dueDay"], 31)
        self.assertEqual(portfolio.normalize_liability({"dueDay": -3})["dueDay"], 0)

    def test_normalize_liability_clamps_term_months(self):
        self.assertEqual(portfolio.normalize_liability({"termMonths": 240})["termMonths"], 240)
        self.assertEqual(portfolio.normalize_liability({"termMonths": 9999})["termMonths"], 600)
        self.assertEqual(portfolio.normalize_liability({"termMonths": -5})["termMonths"], 0)

    def test_merge_liability_acks_keeps_local_when_cloud_empty(self):
        prev = [{"id": "lia-1", "dueAckDate": "2026-08-01", "institution": "舊"}]
        incoming = [{"id": "lia-1", "dueAckDate": "", "institution": "新", "balance": 1}]
        out = portfolio.merge_liability_acks(incoming, prev)
        self.assertEqual(out[0]["dueAckDate"], "2026-08-01")
        self.assertEqual(out[0]["institution"], "新")

    def test_merge_liability_acks_prefers_cloud_value(self):
        prev = [{"id": "lia-1", "dueAckDate": "2026-07-01"}]
        incoming = [{"id": "lia-1", "dueAckDate": "2026-08-15"}]
        out = portfolio.merge_liability_acks(incoming, prev)
        self.assertEqual(out[0]["dueAckDate"], "2026-08-15")

    def test_merge_keeps_term_months_when_cloud_omits_key(self):
        prev = [{"id": "lia-1", "termMonths": 240, "institution": "房貸"}]
        # 舊雲端 export 沒有 termMonths 鍵
        incoming = [{"id": "lia-1", "institution": "房貸", "balance": 1}]
        out = portfolio.merge_liability_acks(incoming, prev)
        self.assertEqual(out[0]["termMonths"], 240)

    def test_merge_term_months_respects_explicit_zero(self):
        prev = [{"id": "lia-1", "termMonths": 240}]
        incoming = [{"id": "lia-1", "termMonths": 0}]
        out = portfolio.merge_liability_acks(incoming, prev)
        self.assertEqual(out[0]["termMonths"], 0)

    def test_compute_totals_liabilities_and_net_worth(self):
        out = portfolio.compute(self._data(), {}, {"TWD": 1.0, "JPY": 0.21})
        self.assertEqual(out["totals"]["liabilities"], 3210000.0)
        self.assertEqual(out["totals"]["total"], 100000.0)
        self.assertEqual(out["totals"]["netWorth"], -3110000.0)

    def test_compute_liability_rows_have_twd_value(self):
        out = portfolio.compute(self._data(), {}, {"TWD": 1.0, "JPY": 0.21})
        rows = {r["id"]: r for r in out["liabilities"]}
        self.assertEqual(rows["lia-jpy"]["twdValue"], 210000.0)
        self.assertEqual(rows["lia-jpy"]["currency"], "JPY")
        self.assertEqual(rows["lia-jpy"]["termMonths"], 0)
        self.assertNotIn("due", rows["lia-jpy"])

    def test_compute_passes_term_months(self):
        data = self._data()
        data["liabilities"][0]["termMonths"] = 240
        out = portfolio.compute(data, {}, {"TWD": 1.0, "JPY": 0.21})
        rows = {r["id"]: r for r in out["liabilities"]}
        self.assertEqual(rows["lia-home"]["termMonths"], 240)

    def test_liabilities_do_not_touch_allocation_or_rebalance(self):
        with_liab = portfolio.compute(self._data(), {}, {"TWD": 1.0, "JPY": 0.21})
        bare = dict(self._data())
        bare["liabilities"] = []
        without = portfolio.compute(bare, {}, {"TWD": 1.0, "JPY": 0.21})
        self.assertEqual(with_liab["allocation"], without["allocation"])
        self.assertEqual(with_liab["rebalance"], without["rebalance"])
        self.assertEqual(with_liab["brokerAllocation"], without["brokerAllocation"])
        self.assertEqual(with_liab["holdingAllocation"], without["holdingAllocation"])
        self.assertEqual(with_liab["totals"]["total"], without["totals"]["total"])

    def test_compute_without_liabilities_key(self):
        bare = {"stocks": [], "cash": [], "targets": {}}
        out = portfolio.compute(bare, {}, {"TWD": 1.0})
        self.assertEqual(out["liabilities"], [])
        self.assertEqual(out["totals"]["liabilities"], 0.0)
        self.assertEqual(out["totals"]["netWorth"], 0.0)


class TestGlobalAssets(unittest.TestCase):
    """美股與加密貨幣：以 USD 計價換成台幣、自成類別、不收台股費稅。"""

    RATES = {"TWD": 1.0, "USD": 32.0}

    def _data(self, targets: dict[str, Any] | None = None) -> dict[str, Any]:
        return {
            "stocks": [
                {"id": "tw", "symbol": "2330", "name": "台積電", "market": "TSE",
                 "lots": [{"shares": 1000, "cost": 500}]},
                {"id": "us", "symbol": "AAPL", "name": "Apple", "market": "US",
                 "lots": [{"shares": 10, "cost": 150}]},
                {"id": "btc", "symbol": "BTC", "name": "Bitcoin", "market": "CRYPTO",
                 "lots": [{"shares": 0.5, "cost": 40_000}]},
            ],
            "cash": [{"id": "c", "institution": "銀行", "currency": "TWD", "amount": 100_000}],
            "targets": targets or {},
        }

    QUOTES = {
        "2330": {"price": 1000.0, "change": 10.0},
        "US:AAPL": {"price": 200.0, "change": 2.0},
        "CRYPTO:BTC": {"price": 60_000.0, "change": -1000.0},
    }

    def _compute(self, targets: dict[str, Any] | None = None) -> dict[str, Any]:
        return portfolio.compute(self._data(targets), self.QUOTES, self.RATES)

    def _row(self, out: dict[str, Any], sid: str) -> dict[str, Any]:
        return next(s for s in out["stocks"] if s["id"] == sid)

    def test_market_helpers(self) -> None:
        self.assertEqual(portfolio.category_of("TSE"), "stock")
        self.assertEqual(portfolio.category_of("otc"), "stock")
        self.assertEqual(portfolio.category_of(""), "stock")
        self.assertEqual(portfolio.category_of("us"), "usStock")
        self.assertEqual(portfolio.category_of("CRYPTO"), "crypto")
        # 英股併入海外股，以 USD 計價
        self.assertEqual(portfolio.category_of("uk"), "usStock")
        self.assertEqual(portfolio.quote_currency("UK"), "USD")
        self.assertEqual(portfolio.quote_key("valu", "UK"), "UK:VALU")
        self.assertEqual(portfolio.quote_key("2330", "TSE"), "2330")
        self.assertEqual(portfolio.quote_key("aapl", "US"), "US:AAPL")
        self.assertEqual(portfolio.quote_currency("CRYPTO"), "USD")

    def test_normalize_uppercases_foreign_symbols(self) -> None:
        self.assertEqual(portfolio.normalize_stock({"symbol": "aapl", "market": "us"})["symbol"], "AAPL")
        self.assertEqual(portfolio.normalize_stock({"symbol": "00679b"})["symbol"], "00679b")
        # 英股存交易所代碼，`.L` 只在查價時加
        self.assertEqual(portfolio.normalize_stock({"symbol": "valu.l", "market": "uk"})["symbol"], "VALU")

    def test_uk_holding_is_usd_overseas_stock(self) -> None:
        data = {"stocks": [{"id": "uk", "symbol": "VALU", "market": "UK", "lots": [
            {"id": "l", "shares": 100, "cost": 4.5, "broker": ""}]}], "cash": [], "targets": {}}
        out = portfolio.compute(data, {"UK:VALU": {"price": 4.93, "change": 0.01}}, {"USD": 32.0})
        row = self._row(out, "uk")
        self.assertEqual((row["category"], row["currency"]), ("usStock", "USD"))
        self.assertEqual(row["marketValue"], round(100 * 4.93 * 32, 2))
        # 賣出手續費 0.15%、不收稅、沒有最低收費
        mv = round(100 * 4.93 * 32, 2)
        self.assertEqual(row["sellFee"], round(mv * 0.0015, 2))
        self.assertEqual(row["sellTax"], 0)
        self.assertEqual(row["netProceeds"], round(mv - mv * 0.0015, 2))
        self.assertEqual(out["totals"]["usStockMarketValue"], round(100 * 4.93 * 32, 2))
        # 成本含買進手續費 0.15%：均價、成本、損益都跟著含
        self.assertEqual(row["avgCost"], round(4.5 * 1.0015, 4))
        self.assertEqual(row["costValue"], round(100 * 4.5 * 1.0015 * 32, 2))
        self.assertEqual(row["unrealized"], round(100 * 4.93 * 32 - 100 * 4.5 * 1.0015 * 32, 2))

    def test_preview_holding_uk_buy_fee(self) -> None:
        pv = portfolio.preview_holding(
            {"market": "UK", "symbol": "VALU", "lots": [{"shares": 100, "cost": 4.5}, {"shares": 50, "cost": 5}, {"shares": 0, "cost": 9}]}
        )
        self.assertEqual(pv["currency"], "USD")
        self.assertEqual(pv["shares"], 150)
        self.assertEqual(pv["amount"], 700.0)
        self.assertEqual(pv["fee"], 1.05)
        self.assertEqual(pv["feeNote"], "0.15%")
        self.assertEqual(pv["total"], 701.05)
        self.assertEqual(pv["avgCost"], round(701.05 / 150, 4))
        # 跟 compute() 的含費均價同一條算法
        data = {"stocks": [{"id": "uk", "symbol": "VALU", "market": "UK", "lots": [
            {"id": "a", "shares": 100, "cost": 4.5}, {"id": "b", "shares": 50, "cost": 5}]}], "cash": [], "targets": {}}
        self.assertEqual(self._row(portfolio.compute(data, {}, {"USD": 32.0}), "uk")["avgCost"], pv["avgCost"])

    def test_preview_holding_tw_and_crypto_have_no_fee(self) -> None:
        for market in ("TSE", "CRYPTO"):
            pv = portfolio.preview_holding({"market": market, "lots": [{"shares": 10, "cost": 100}]})
            self.assertEqual((pv["fee"], pv["total"], pv["feeNote"]), (0.0, 1000.0, None), market)

    def test_preview_holding_us(self) -> None:
        lots = {"market": "US", "lots": [{"shares": 10, "cost": 100}, {"shares": 5, "cost": 200}]}
        # ETF：每批 3 美元
        pv = portfolio.preview_holding(lots, instrument_type="ETF")
        self.assertEqual((pv["fee"], pv["total"], pv["isEtf"], pv["feeNote"]), (6.0, 2006.0, True, "ETF 每筆 US$3"))
        # 個股：0.08%
        pv = portfolio.preview_holding(lots, instrument_type="EQUITY")
        self.assertEqual((pv["fee"], pv["total"], pv["isEtf"]), (1.6, 2001.6, False))
        # 查不到類型：以個股估，說明寫出來
        pv = portfolio.preview_holding(lots)
        self.assertEqual((pv["fee"], pv["isEtf"], pv["feeNote"]), (1.6, None, "0.08%（未確認是否為 ETF）"))

    def test_usd_holdings_are_converted_to_twd(self) -> None:
        out = self._compute()
        us = self._row(out, "us")
        self.assertEqual(us["category"], "usStock")
        self.assertEqual(us["currency"], "USD")
        self.assertEqual(us["fxRate"], 32.0)
        # 價格與均價是原幣；金額是台幣
        self.assertEqual(us["price"], 200.0)
        # 成本含買進手續費：報價沒帶類型 → 以個股 0.08% 估
        self.assertEqual(us["avgCost"], 150.12)
        self.assertEqual(us["marketValue"], 10 * 200 * 32)
        self.assertEqual(us["costValue"], round(10 * 150.12 * 32, 2))
        self.assertEqual(us["unrealized"], round(10 * 200 * 32 - 10 * 150.12 * 32, 2))
        self.assertEqual(us["dayPl"], 10 * 2 * 32)

        btc = self._row(out, "btc")
        self.assertEqual(btc["category"], "crypto")
        self.assertEqual(btc["marketValue"], 0.5 * 60_000 * 32)
        self.assertEqual(btc["dayPl"], 0.5 * -1000 * 32)

    def test_us_stock_sell_fee_and_sec_fee(self) -> None:
        # 個股 0.08%、證管會徵費 0.00206% 無條件進位到 0.01 美元，再換成台幣
        us = self._row(self._compute(), "us")
        self.assertEqual(us["sellFee"], round(2000 * 0.0008 * 32, 2))  # 1.6 USD
        self.assertEqual(us["sellTax"], round(0.05 * 32, 2))  # 2000 × 0.00206% = 0.0412 → 0.05
        self.assertEqual(us["netProceeds"], round(64_000 - (1.6 + 0.05) * 32, 2))
        self.assertFalse(us["isEtf"])
        self.assertEqual(us["feeNote"], "0.08%（未確認是否為 ETF）")

    def test_us_etf_flat_fee_per_lot(self) -> None:
        data = {"stocks": [{"id": "voo", "symbol": "VOO", "market": "US", "lots": [
            {"id": "a", "shares": 2, "cost": 500}, {"id": "b", "shares": 1, "cost": 600}]}], "cash": [], "targets": {}}
        quotes = {"US:VOO": {"price": 700.0, "instrumentType": "ETF"}}
        row = self._row(portfolio.compute(data, quotes, self.RATES), "voo")
        self.assertTrue(row["isEtf"])
        self.assertEqual(row["instrumentType"], "ETF")
        self.assertEqual(row["feeNote"], "ETF 每筆 US$3")
        # 兩批各一筆 3 美元
        self.assertEqual(row["avgCost"], round((1600 + 6) / 3, 4))
        self.assertEqual(row["costValue"], round(1606 * 32, 2))
        # 全部賣出當一筆：3 美元 ＋ 2100 × 0.00206% = 0.04326 → 0.05
        self.assertEqual(row["sellFee"], 3 * 32)
        self.assertEqual(row["sellTax"], round(0.05 * 32, 2))

    def test_us_equity_type_is_known_stock(self) -> None:
        quotes = {**self.QUOTES, "US:AAPL": {"price": 200.0, "instrumentType": "EQUITY"}}
        us = self._row(portfolio.compute(self._data(), quotes, self.RATES), "us")
        self.assertFalse(us["isEtf"])
        self.assertEqual(us["feeNote"], "0.08%")

    def test_sec_fee_rounds_up_to_cent(self) -> None:
        self.assertEqual(fees.us_sec_fee(0), 0.0)
        self.assertEqual(fees.us_sec_fee(100), 0.01)  # 0.00206 → 0.01
        self.assertEqual(fees.us_sec_fee(10_000), 0.21)  # 0.206 → 0.21
        # 剛好整分不多進一分
        self.assertEqual(fees.us_sec_fee(500_000), 10.3)  # 1030.0000…1 分 → 10.30，不是 10.31
        self.assertEqual(fees.us_trade_fee(1000, etf=True), 3.0)
        self.assertEqual(fees.us_trade_fee(1000, etf=False), 0.8)
        self.assertEqual(fees.us_trade_fee(0, etf=True), 0.0)

    def test_crypto_has_no_fees(self) -> None:
        btc = self._row(self._compute(), "btc")
        self.assertEqual((btc["sellFee"], btc["sellTax"]), (0.0, 0.0))
        self.assertEqual(btc["netProceeds"], btc["marketValue"])
        self.assertIsNone(btc["feeNote"])

    def test_missing_quote_falls_back_to_cost(self) -> None:
        out = portfolio.compute(self._data(), {}, self.RATES)
        us = self._row(out, "us")
        self.assertFalse(us["hasLivePrice"])
        self.assertEqual(us["marketValue"], us["costValue"])

    def test_tw_symbol_does_not_pick_up_prefixed_quote(self) -> None:
        # 美股報價的鍵有前綴，同名的台股代碼不會誤用
        out = portfolio.compute(self._data(), {"US:2330": {"price": 1.0}}, self.RATES)
        self.assertFalse(self._row(out, "tw")["hasLivePrice"])

    def test_asset_pct_is_share_of_total_assets(self) -> None:
        out = self._compute()
        total = out["totals"]["total"]
        self.assertEqual(total, 1_000_000 + 64_000 + 960_000 + 100_000)
        for s in out["stocks"]:
            self.assertAlmostEqual(s["assetPct"], round(s["marketValue"] / total * 100, 2))
        self.assertAlmostEqual(
            sum(s["assetPct"] for s in out["stocks"]) + out["allocation"][-1]["percent"], 100.0, places=1
        )

    def test_totals_and_allocation_by_category(self) -> None:
        out = self._compute()
        t = out["totals"]
        self.assertEqual(t["twStockMarketValue"], 1_000_000)
        self.assertEqual(t["usStockMarketValue"], 64_000)
        self.assertEqual(t["cryptoMarketValue"], 960_000)
        self.assertEqual(t["stockMarketValue"], 1_000_000 + 64_000 + 960_000)
        self.assertEqual([a["key"] for a in out["allocation"]], ["stock", "usStock", "crypto", "cash"])

    def test_allocation_keeps_old_shape_without_foreign_holdings(self) -> None:
        out = portfolio.compute(SAMPLE, {"3231": {"price": 150}}, {"TWD": 1.0, "JPY": 0.2})
        self.assertEqual([a["key"] for a in out["allocation"]], ["stock", "cash"])
        r = portfolio.compute({**SAMPLE, "targets": {"stock": 70, "cash": 30}}, {}, {"TWD": 1.0})["rebalance"]
        self.assertEqual([x["key"] for x in r["rows"]], ["stock", "cash"])

    def test_rebalance_has_four_categories(self) -> None:
        r = self._compute({"stock": 40, "usStock": 30, "crypto": 20, "cash": 10})["rebalance"]
        self.assertTrue(r["enabled"])
        self.assertEqual([x["key"] for x in r["rows"]], ["stock", "usStock", "crypto", "cash"])
        self.assertEqual([x["label"] for x in r["rows"]], ["台股", "海外股", "加密貨幣", "現金"])
        self.assertEqual(r["targets"], {"stock": 40.0, "usStock": 30.0, "crypto": 20.0, "cash": 10.0})
        # 買賣金額加總為 0（總資產不變，只是搬家）
        self.assertAlmostEqual(sum(x["drift"] for x in r["rows"]), 0.0, places=1)

        rows = {x["key"]: x for x in r["rows"]}
        self.assertEqual(rows["usStock"]["action"], "add")
        self.assertEqual(rows["crypto"]["action"], "reduce")

    def test_rebalance_holdings_per_category(self) -> None:
        r = self._compute({"stock": 40, "usStock": 30, "crypto": 20, "cash": 10})["rebalance"]
        by_cat = {h["category"]: h for h in r["holdings"]}
        # 台股 49.4% → 40%：賣台股
        self.assertEqual(by_cat["stock"]["action"], "reduce")
        self.assertIsInstance(by_cat["stock"]["shares"], int)
        # 美股整股、台幣金額 = 股數 × USD 價 × 匯率
        us = by_cat["usStock"]
        self.assertEqual(us["action"], "add")
        self.assertEqual(us["currency"], "USD")
        self.assertEqual(us["shares"], int(us["shares"]))
        self.assertAlmostEqual(us["amount"], us["shares"] * 200 * 32, places=2)
        # 加密貨幣到小數六位，減碼不超過持有量
        btc = by_cat["crypto"]
        self.assertEqual(btc["action"], "reduce")
        self.assertLessEqual(btc["shares"], 0.5)
        self.assertEqual(round(btc["shares"], 6), btc["shares"])
        crypto_row = next(x for x in r["rows"] if x["key"] == "crypto")
        self.assertLessEqual(btc["amount"], crypto_row["amount"])
        self.assertGreater(btc["amount"], crypto_row["amount"] - 60_000 * 32 / 1e6 - 0.01)
        # 類別順序：台股 → 美股 → 加密貨幣
        self.assertEqual([h["category"] for h in r["holdings"]], ["stock", "usStock", "crypto"])

    def test_targets_for_foreign_category_without_holdings(self) -> None:
        data = {**SAMPLE, "targets": {"stock": 50, "usStock": 20, "cash": 30}}
        r = portfolio.compute(data, {"3231": {"price": 150}}, {"TWD": 1.0, "JPY": 0.2})["rebalance"]
        rows = {x["key"]: x for x in r["rows"]}
        self.assertEqual(set(rows), {"stock", "usStock", "cash"})
        self.assertEqual(rows["usStock"]["current"], 0)
        self.assertEqual(rows["usStock"]["action"], "add")
        # 沒有美股持股，就沒有逐檔建議
        self.assertFalse(any(h["category"] == "usStock" for h in r["holdings"]))


if __name__ == "__main__":
    unittest.main()
