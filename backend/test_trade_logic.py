"""Pure trade_logic tests — no portfolio file I/O, no JSONL.

Run: python -m unittest test_trade_logic -v
"""

from __future__ import annotations

import copy
import unittest
from typing import Any

import fees
from trade_logic import (
    TradeError,
    apply_to_data,
    costs,
    filter_sort_trades,
    parse,
    preview_from_data,
    replace_trade,
    reverse_trade,
    summarize,
)


def _id(prefix: str) -> str:
    _id.n = getattr(_id, "n", 0) + 1
    return f"{prefix}-{_id.n}"


def _empty() -> dict[str, Any]:
    return {"stocks": [], "cash": [], "targets": {"stock": 0, "cash": 0}}


def _stock(
    symbol: str,
    lots: list[dict[str, Any]],
    *,
    dividends: float = 0.0,
    name: str = "",
) -> dict[str, Any]:
    return {
        "id": f"stk-{symbol}",
        "symbol": symbol,
        "name": name or symbol,
        "market": "TSE",
        "dividends": dividends,
        "lots": lots,
    }


class TestApplyBuy(unittest.TestCase):
    def setUp(self) -> None:
        _id.n = 0

    def test_buy_cost_is_raw_price_not_including_fee(self) -> None:
        data = _empty()
        out = apply_to_data(
            data,
            {
                "side": "buy",
                "symbol": "2330",
                "shares": 1000,
                "price": 100,
                "date": "2026-08-01",
            },
            fee_table=fees.table({"twDiscount": 0.3, "twMinFee": 20}),
            new_id=_id,
        )
        lot = data["stocks"][0]["lots"][0]
        self.assertEqual(lot["cost"], 100.0)
        self.assertGreater(out["trade"]["fee"], 0)
        self.assertEqual(out["trade"]["side"], "buy")
        self.assertIsNone(out["trade"]["realized"])
        self.assertFalse(out["lotClosed"])
        self.assertFalse(out["stockRemoved"])

    def test_buy_appends_lot_on_existing_stock(self) -> None:
        data = {
            "stocks": [
                _stock(
                    "2330",
                    [{"id": "lot-1", "shares": 1000, "cost": 900.0, "broker": "", "note": ""}],
                )
            ],
            "cash": [],
            "targets": {},
        }
        out = apply_to_data(
            data,
            {
                "side": "buy",
                "symbol": "2330",
                "shares": 1000,
                "price": 1000.0,
                "broker": "sinopac",
                "date": "2026-08-03",
            },
            fees.table({"twDiscount": 1.0, "twMinFee": 20}),
            new_id=_id,
        )
        lots = data["stocks"][0]["lots"]
        self.assertEqual(len(lots), 2)
        self.assertEqual(lots[1]["cost"], 1000.0)
        self.assertEqual(lots[1]["broker"], "sinopac")
        self.assertAlmostEqual(out["trade"]["fee"], 1425.0, places=2)
        self.assertEqual(out["trade"]["tax"], 0.0)

    def test_buy_creates_stock_when_symbol_is_new(self) -> None:
        data = _empty()
        apply_to_data(
            data,
            {
                "side": "buy",
                "symbol": "0050",
                "name": "元大台灣50",
                "shares": 500,
                "price": 200.0,
            },
            fees.table({"twDiscount": 1.0, "twMinFee": 20}),
            new_id=_id,
        )
        self.assertEqual(len(data["stocks"]), 1)
        self.assertEqual(data["stocks"][0]["symbol"], "0050")
        self.assertEqual(data["stocks"][0]["name"], "元大台灣50")
        self.assertEqual(data["stocks"][0]["lots"][0]["shares"], 500)


class TestApplySell(unittest.TestCase):
    def setUp(self) -> None:
        _id.n = 0

    def test_ambiguous_lot_raises(self) -> None:
        data = {
            "stocks": [
                {
                    "id": "stk-1",
                    "symbol": "2330",
                    "name": "TSMC",
                    "market": "TSE",
                    "dividends": 0,
                    "lots": [
                        {"id": "lot-a", "shares": 1000, "cost": 90, "broker": "fubon", "note": ""},
                        {"id": "lot-b", "shares": 500, "cost": 95, "broker": "sinopac", "note": ""},
                    ],
                }
            ],
            "cash": [],
            "targets": {},
        }
        with self.assertRaises(TradeError):
            apply_to_data(
                data,
                {
                    "side": "sell",
                    "symbol": "2330",
                    "shares": 100,
                    "price": 100,
                    "date": "2026-08-01",
                },
                fees.table({"twDiscount": 1.0, "twMinFee": 20}),
                new_id=_id,
            )

    def test_sell_deducts_named_lot_only(self) -> None:
        data = {
            "stocks": [
                _stock(
                    "2330",
                    [
                        {"id": "lot-a", "shares": 2000, "cost": 800.0, "broker": "fubon", "note": ""},
                        {
                            "id": "lot-b",
                            "shares": 1000,
                            "cost": 950.0,
                            "broker": "sinopac",
                            "note": "",
                        },
                    ],
                )
            ],
            "cash": [],
            "targets": {},
        }
        out = apply_to_data(
            data,
            {
                "side": "sell",
                "symbol": "2330",
                "shares": 1000,
                "price": 1000.0,
                "lotId": "lot-a",
            },
            fees.table({"twDiscount": 1.0, "twMinFee": 20}),
            new_id=_id,
        )
        lots = {lot["id"]: lot for lot in data["stocks"][0]["lots"]}
        self.assertEqual(lots["lot-a"]["shares"], 1000)
        self.assertEqual(lots["lot-b"]["shares"], 1000)
        trade = out["trade"]
        self.assertAlmostEqual(trade["fee"], 1425.0, places=2)
        self.assertAlmostEqual(trade["tax"], 3000.0, places=2)
        self.assertAlmostEqual(trade["net"], 995_575.0, places=2)
        self.assertEqual(trade["costBasis"], 800.0)
        self.assertAlmostEqual(trade["realized"], 195_575.0, places=2)
        self.assertFalse(out["lotClosed"])

    def test_selling_a_whole_lot_removes_it(self) -> None:
        data = {
            "stocks": [
                _stock(
                    "2330",
                    [
                        {"id": "lot-a", "shares": 1000, "cost": 800.0, "broker": "", "note": ""},
                        {"id": "lot-b", "shares": 1000, "cost": 950.0, "broker": "", "note": ""},
                    ],
                )
            ],
            "cash": [],
            "targets": {},
        }
        out = apply_to_data(
            data,
            {
                "side": "sell",
                "symbol": "2330",
                "shares": 1000,
                "price": 1000.0,
                "lotId": "lot-a",
            },
            fees.table({"twDiscount": 1.0, "twMinFee": 20}),
            new_id=_id,
        )
        self.assertEqual([lot["id"] for lot in data["stocks"][0]["lots"]], ["lot-b"])
        self.assertTrue(out["lotClosed"])
        self.assertFalse(out["stockRemoved"])

    def test_selling_everything_removes_stock_and_lost_dividends(self) -> None:
        data = {
            "stocks": [
                _stock(
                    "2330",
                    [{"id": "lot-a", "shares": 1000, "cost": 800.0, "broker": "", "note": ""}],
                    dividends=12345.0,
                )
            ],
            "cash": [],
            "targets": {},
        }
        out = apply_to_data(
            data,
            {
                "side": "sell",
                "symbol": "2330",
                "shares": 1000,
                "price": 1000.0,
                "lotId": "lot-a",
            },
            fees.table({"twDiscount": 1.0, "twMinFee": 20}),
            new_id=_id,
        )
        self.assertEqual(data["stocks"], [])
        self.assertTrue(out["stockRemoved"])
        self.assertEqual(out["lostDividends"], 12345.0)

    def test_single_lot_needs_no_explicit_lot_id(self) -> None:
        data = {
            "stocks": [
                _stock(
                    "2330",
                    [{"id": "lot-a", "shares": 1000, "cost": 800.0, "broker": "", "note": ""}],
                )
            ],
            "cash": [],
            "targets": {},
        }
        out = apply_to_data(
            data,
            {"side": "sell", "symbol": "2330", "shares": 500, "price": 1000.0},
            fees.table({"twDiscount": 1.0, "twMinFee": 20}),
            new_id=_id,
        )
        self.assertEqual(out["trade"]["lotId"], "lot-a")
        self.assertEqual(data["stocks"][0]["lots"][0]["shares"], 500)

    def test_selling_more_than_lot_raises_without_mutating(self) -> None:
        data = {
            "stocks": [
                _stock(
                    "2330",
                    [{"id": "lot-a", "shares": 1000, "cost": 800.0, "broker": "", "note": ""}],
                )
            ],
            "cash": [],
            "targets": {},
        }
        before = copy.deepcopy(data)
        with self.assertRaises(TradeError):
            apply_to_data(
                data,
                {
                    "side": "sell",
                    "symbol": "2330",
                    "shares": 2000,
                    "price": 1000.0,
                    "lotId": "lot-a",
                },
                fees.table({"twDiscount": 1.0, "twMinFee": 20}),
                new_id=_id,
            )
        self.assertEqual(data, before)

    def test_multi_lot_sell_deducts_each_and_writes_two_trades(self) -> None:
        data = {
            "stocks": [
                _stock(
                    "2330",
                    [
                        {"id": "lot-a", "shares": 2000, "cost": 800.0, "broker": "fubon", "note": ""},
                        {
                            "id": "lot-b",
                            "shares": 1000,
                            "cost": 950.0,
                            "broker": "sinopac",
                            "note": "",
                        },
                    ],
                )
            ],
            "cash": [
                {"id": "c1", "institution": "台銀", "currency": "TWD", "amount": 0.0, "note": ""}
            ],
            "targets": {},
        }
        out = apply_to_data(
            data,
            {
                "side": "sell",
                "symbol": "2330",
                "price": 1000.0,
                "date": "2026-08-01",
                "cashId": "c1",
                "lotAllocations": [
                    {"lotId": "lot-a", "shares": 1000},
                    {"lotId": "lot-b", "shares": 500},
                ],
            },
            fees.table({"twDiscount": 1.0, "twMinFee": 20}),
            new_id=_id,
        )
        lots = {lot["id"]: lot for lot in data["stocks"][0]["lots"]}
        self.assertEqual(lots["lot-a"]["shares"], 1000)
        self.assertEqual(lots["lot-b"]["shares"], 500)
        trades = out["trades"]
        self.assertEqual(len(trades), 2)
        self.assertEqual(trades[0]["lotId"], "lot-a")
        self.assertEqual(trades[0]["shares"], 1000)
        self.assertEqual(trades[0]["costBasis"], 800.0)
        self.assertEqual(trades[1]["lotId"], "lot-b")
        self.assertEqual(trades[1]["shares"], 500)
        self.assertEqual(trades[1]["costBasis"], 950.0)
        # 總費稅 = 各列加總 = 以總股數試算
        total_fee = sum(t["fee"] for t in trades)
        total_tax = sum(t["tax"] for t in trades)
        total_net = sum(t["net"] for t in trades)
        self.assertAlmostEqual(total_fee + total_tax + total_net, 1_500_000.0, places=2)
        self.assertAlmostEqual(data["cash"][0]["amount"], total_net, places=2)
        self.assertEqual(out["trade"]["id"], trades[0]["id"])


class TestPreview(unittest.TestCase):
    def test_preview_does_not_mutate_data(self) -> None:
        data = {
            "stocks": [
                _stock(
                    "2330",
                    [{"id": "lot-a", "shares": 1000, "cost": 800.0, "broker": "", "note": ""}],
                )
            ],
            "cash": [],
            "targets": {},
        }
        before = copy.deepcopy(data)
        out = preview_from_data(
            data,
            {
                "side": "sell",
                "symbol": "2330",
                "shares": 1000,
                "price": 1000.0,
                "lotId": "lot-a",
            },
            fees.table({"twDiscount": 1.0, "twMinFee": 20}),
        )
        self.assertAlmostEqual(out["realized"], 195_575.0, places=2)
        self.assertEqual(out["costBasis"], 800.0)
        self.assertEqual(out["lotShares"], 1000)
        self.assertEqual(out["warning"], "")
        self.assertEqual(data, before)

    def test_preview_warns_instead_of_raising_when_shares_exceed(self) -> None:
        data = {
            "stocks": [
                _stock(
                    "2330",
                    [{"id": "lot-a", "shares": 1000, "cost": 800.0, "broker": "", "note": ""}],
                )
            ],
            "cash": [],
            "targets": {},
        }
        out = preview_from_data(
            data,
            {
                "side": "sell",
                "symbol": "2330",
                "shares": 3000,
                "price": 1000.0,
                "lotId": "lot-a",
            },
            fees.table({"twDiscount": 1.0, "twMinFee": 20}),
        )
        self.assertIn("不夠賣", out["warning"])


class TestForeignMarkets(unittest.TestCase):
    """美股與加密貨幣以 USD 計價，記帳（台股費率、台幣現金）不適用。"""

    def test_existing_foreign_stock_rejected(self) -> None:
        data = _empty()
        data["stocks"].append({**_stock("AAPL", [{"id": "l1", "shares": 10, "cost": 150}]), "market": "US"})
        before = copy.deepcopy(data)
        for fn in (
            lambda: preview_from_data(data, {"side": "sell", "symbol": "AAPL", "shares": 1, "price": 200}),
            lambda: apply_to_data(
                data, {"side": "sell", "symbol": "AAPL", "shares": 1, "price": 200}, fees.table({"twDiscount": 1.0, "twMinFee": 20}), new_id=_id
            ),
        ):
            with self.assertRaises(TradeError):
                fn()
        self.assertEqual(data, before)

    def test_new_crypto_buy_rejected(self) -> None:
        with self.assertRaises(TradeError):
            apply_to_data(
                _empty(),
                {"side": "buy", "symbol": "BTC", "market": "CRYPTO", "shares": 1, "price": 60000},
                fees.table({"twDiscount": 1.0, "twMinFee": 20}),
                new_id=_id,
            )


class TestParseAndCosts(unittest.TestCase):
    def test_parse_rejects_bad_side(self) -> None:
        with self.assertRaises(TradeError):
            parse({"side": "gift", "symbol": "2330", "shares": 1, "price": 1})

    def test_costs_buy_tax_always_zero(self) -> None:
        parsed = parse(
            {"side": "buy", "symbol": "2330", "shares": 1000, "price": 1000.0, "tax": 999}
        )
        c = costs(parsed, fees.profile({"twDiscount": 1.0, "twMinFee": 20}))
        self.assertEqual(c["tax"], 0.0)
        self.assertAlmostEqual(c["fee"], 1425.0, places=2)


class TestCashSettlement(unittest.TestCase):
    def setUp(self) -> None:
        _id.n = 0

    def _data_with_twd(self, amount: float = 500_000.0) -> dict[str, Any]:
        return {
            "stocks": [
                _stock(
                    "2330",
                    [{"id": "lot-a", "shares": 2000, "cost": 100, "broker": "fubon", "note": ""}],
                )
            ],
            "cash": [
                {
                    "id": "cash-twd",
                    "institution": "臺銀",
                    "currency": "TWD",
                    "amount": amount,
                    "note": "",
                },
                {
                    "id": "cash-jpy",
                    "institution": "國泰",
                    "currency": "JPY",
                    "amount": 100_000,
                    "note": "",
                },
            ],
            "targets": {"stock": 0, "cash": 0},
        }

    def test_sell_credits_twd_cash(self) -> None:
        data = self._data_with_twd(10_000)
        out = apply_to_data(
            data,
            {
                "side": "sell",
                "symbol": "2330",
                "shares": 1000,
                "price": 110,
                "date": "2026-08-03",
                "lotId": "lot-a",
                "cashId": "cash-twd",
            },
            fee_table=fees.table({"twDiscount": 0.3, "twMinFee": 20}),
            new_id=_id,
        )
        net = out["trade"]["net"]
        self.assertGreater(net, 0)
        self.assertEqual(out["trade"]["cashId"], "cash-twd")
        self.assertEqual(out["cashDelta"], round(net, 4))
        cash = next(c for c in data["cash"] if c["id"] == "cash-twd")
        self.assertAlmostEqual(cash["amount"], 10_000 + net, places=2)
        # 持股有扣
        self.assertEqual(data["stocks"][0]["lots"][0]["shares"], 1000)

    def test_buy_debits_twd_cash(self) -> None:
        data = self._data_with_twd(200_000)
        out = apply_to_data(
            data,
            {
                "side": "buy",
                "symbol": "0050",
                "shares": 1000,
                "price": 100,
                "date": "2026-08-03",
                "cashId": "cash-twd",
            },
            fee_table=fees.table({"twDiscount": 0.3, "twMinFee": 20}),
            new_id=_id,
        )
        net = out["trade"]["net"]
        cash = next(c for c in data["cash"] if c["id"] == "cash-twd")
        self.assertAlmostEqual(cash["amount"], 200_000 - net, places=2)
        self.assertEqual(out["cashDelta"], round(-net, 4))

    def test_buy_insufficient_cash_raises_and_touches_nothing(self) -> None:
        data = self._data_with_twd(100)  # 不夠買 1000*100
        before = copy.deepcopy(data)
        with self.assertRaises(TradeError) as ctx:
            apply_to_data(
                data,
                {
                    "side": "buy",
                    "symbol": "0050",
                    "shares": 1000,
                    "price": 100,
                    "date": "2026-08-03",
                    "cashId": "cash-twd",
                },
                fees.table({"twDiscount": 1.0, "twMinFee": 20}),
                new_id=_id,
            )
        self.assertIn("現金不足", str(ctx.exception))
        self.assertEqual(data, before)

    def test_jpy_cash_rejected(self) -> None:
        data = self._data_with_twd()
        with self.assertRaises(TradeError) as ctx:
            apply_to_data(
                data,
                {
                    "side": "sell",
                    "symbol": "2330",
                    "shares": 1000,
                    "price": 110,
                    "date": "2026-08-03",
                    "lotId": "lot-a",
                    "cashId": "cash-jpy",
                },
                fees.table({"twDiscount": 1.0, "twMinFee": 20}),
                new_id=_id,
            )
        self.assertIn("台幣", str(ctx.exception))

    def test_no_cash_id_leaves_cash_alone(self) -> None:
        data = self._data_with_twd(50_000)
        apply_to_data(
            data,
            {
                "side": "sell",
                "symbol": "2330",
                "shares": 1000,
                "price": 110,
                "date": "2026-08-03",
                "lotId": "lot-a",
            },
            fees.table({"twDiscount": 1.0, "twMinFee": 20}),
            new_id=_id,
        )
        cash = next(c for c in data["cash"] if c["id"] == "cash-twd")
        self.assertEqual(cash["amount"], 50_000)


class TestReplaceTrade(unittest.TestCase):
    def setUp(self) -> None:
        _id.n = 0

    def test_edit_sell_price_recomputes_and_keeps_id(self) -> None:
        data = {
            "stocks": [
                _stock(
                    "2330",
                    [{"id": "lot-a", "shares": 2000, "cost": 100, "broker": "fubon", "note": ""}],
                )
            ],
            "cash": [
                {
                    "id": "cash-twd",
                    "institution": "臺銀",
                    "currency": "TWD",
                    "amount": 50_000,
                    "note": "",
                }
            ],
            "targets": {},
        }
        first = apply_to_data(
            data,
            {
                "side": "sell",
                "symbol": "2330",
                "shares": 1000,
                "price": 110,
                "date": "2026-08-01",
                "lotId": "lot-a",
                "cashId": "cash-twd",
            },
            fee_table=fees.table({"twDiscount": 0.3, "twMinFee": 20}),
            new_id=_id,
        )
        old_id = first["trade"]["id"]
        cash_after_first = next(c for c in data["cash"] if c["id"] == "cash-twd")["amount"]

        out = replace_trade(
            data,
            first["trade"],
            {
                "side": "sell",
                "symbol": "2330",
                "shares": 1000,
                "price": 120,
                "date": "2026-08-01",
                "lotId": "lot-a",
                "cashId": "cash-twd",
            },
            fee_table=fees.table({"twDiscount": 0.3, "twMinFee": 20}),
            new_id=_id,
        )
        self.assertEqual(out["trade"]["id"], old_id)
        self.assertEqual(out["trade"]["price"], 120)
        # 股數仍是 1000（反轉再賣 1000）
        self.assertEqual(data["stocks"][0]["lots"][0]["shares"], 1000)
        cash = next(c for c in data["cash"] if c["id"] == "cash-twd")
        # 現金 = 原始 50k - 舊 net + 新 net，約等於 50k + (new_net - old_net) 從 first 後起算
        self.assertAlmostEqual(
            cash["amount"],
            cash_after_first - first["trade"]["net"] + out["trade"]["net"],
            places=2,
        )

    def test_reverse_buy_when_lot_already_sold_fails(self) -> None:
        data = {
            "stocks": [
                _stock(
                    "2330",
                    [{"id": "lot-a", "shares": 500, "cost": 100, "broker": "fubon", "note": ""}],
                )
            ],
            "cash": [],
            "targets": {},
        }
        trade = {
            "id": "trd-1",
            "side": "buy",
            "symbol": "2330",
            "shares": 1000,
            "price": 100,
            "net": 100100,
            "lotId": "lot-a",
            "stockId": "stk-2330",
            "cashId": "",
        }
        with self.assertRaises(TradeError) as ctx:
            reverse_trade(data, trade)
        self.assertIn("反轉失敗", str(ctx.exception))


class TestSummarizeAndFilter(unittest.TestCase):
    def test_filter_sort_newest_first(self) -> None:
        rows = [
            {"id": "1", "date": "2026-01-05", "ts": 1, "symbol": "2330", "side": "buy"},
            {"id": "2", "date": "2026-03-10", "ts": 2, "symbol": "2330", "side": "sell"},
        ]
        ordered = filter_sort_trades(rows)
        self.assertEqual([r["date"] for r in ordered], ["2026-03-10", "2026-01-05"])

    def test_summarize_counts_sides(self) -> None:
        rows = [
            {
                "side": "buy",
                "amount": 100,
                "fee": 1,
                "tax": 0,
                "date": "2026-01-01",
                "realized": None,
            },
            {
                "side": "sell",
                "amount": 200,
                "fee": 2,
                "tax": 3,
                "date": "2026-03-01",
                "realized": 50.0,
                "shares": 100,
                "costBasis": 1.5,
            },
        ]
        s = summarize(rows, year="2026")
        self.assertEqual(s["buys"], 1)
        self.assertEqual(s["sells"], 1)
        self.assertEqual(s["realized"], 50.0)
        self.assertEqual(s["realizedYtd"], 50.0)
        self.assertEqual(s["year"], "2026")
        # 成本 100 × 1.5 = 150；50 / 150 = 33.33%
        self.assertEqual(s["realizedCost"], 150.0)
        self.assertEqual(s["realizedPct"], 33.33)
        self.assertEqual(s["realizedYtdPct"], 33.33)

    def test_summarize_realized_pct_none_without_cost(self) -> None:
        rows = [
            {
                "side": "sell",
                "amount": 200,
                "fee": 0,
                "tax": 0,
                "date": "2026-03-01",
                "realized": 50.0,
                "shares": 100,
                "costBasis": None,
            },
        ]
        s = summarize(rows, year="2026")
        self.assertEqual(s["realized"], 50.0)
        self.assertIsNone(s["realizedPct"])
        self.assertEqual(s["realizedCost"], 0.0)


if __name__ == "__main__":
    unittest.main()
