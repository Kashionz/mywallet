"""交易紀錄的單元測試：python -m unittest test_trades -v

會真的寫檔，所以整份測試把 `portfolio` 與 `trades` 的檔案路徑導到暫存目錄，
避免動到 `data/portfolio.json`。
"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from typing import Any

import portfolio
import trades


def _stock(symbol: str, lots: list[dict[str, Any]], dividends: float = 0.0) -> dict[str, Any]:
    return {
        "id": f"stk-{symbol}",
        "symbol": symbol,
        "name": symbol,
        "market": "TSE",
        "dividends": dividends,
        "lots": lots,
    }


class TradeTestCase(unittest.TestCase):
    """每個測試各自一個乾淨的暫存目錄。"""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)

        self._paths = (portfolio.DATA_PATH, portfolio.BACKUP_DIR, trades.DATA_PATH)
        portfolio.DATA_PATH = root / "portfolio.json"
        portfolio.BACKUP_DIR = root / "backups"
        trades.DATA_PATH = root / "trades.jsonl"

    def tearDown(self) -> None:
        portfolio.DATA_PATH, portfolio.BACKUP_DIR, trades.DATA_PATH = self._paths
        self._tmp.cleanup()

    def seed(self, stocks: list[dict[str, Any]]) -> None:
        portfolio.save({"version": 1, "stocks": stocks, "cash": [], "targets": {}})

    def holdings(self) -> list[dict[str, Any]]:
        return portfolio.load()["stocks"]


class TestBuy(TradeTestCase):
    def test_buy_appends_a_lot_with_raw_price_as_cost(self) -> None:
        """成本存純成交價，手續費不進成本 —— 否則會跟券商回報的均價對不上。"""
        self.seed([_stock("2330", [{"id": "lot-1", "shares": 1000, "cost": 900.0}])])

        out = trades.record(
            {
                "side": "buy",
                "symbol": "2330",
                "shares": 1000,
                "price": 1000.0,
                "broker": "sinopac",
                "date": "2026-08-03",
            }
        )

        lots = self.holdings()[0]["lots"]
        self.assertEqual(len(lots), 2)
        self.assertEqual(lots[1]["shares"], 1000)
        self.assertEqual(lots[1]["cost"], 1000.0)  # 不是 1000 + 手續費/1000
        self.assertEqual(lots[1]["broker"], "sinopac")

        trade = out["trade"]
        self.assertEqual(trade["amount"], 1_000_000.0)
        self.assertAlmostEqual(trade["fee"], 1425.0, places=2)
        self.assertEqual(trade["tax"], 0.0)  # 買進不收證交稅
        self.assertAlmostEqual(trade["net"], 1_001_425.0, places=2)  # 實付 = 金額 + 手續費
        self.assertIsNone(trade["realized"])

    def test_buy_creates_the_stock_when_symbol_is_new(self) -> None:
        self.seed([])
        trades.record(
            {"side": "buy", "symbol": "0050", "name": "元大台灣50", "shares": 500, "price": 200.0}
        )

        stocks = self.holdings()
        self.assertEqual(len(stocks), 1)
        self.assertEqual(stocks[0]["symbol"], "0050")
        self.assertEqual(stocks[0]["name"], "元大台灣50")
        self.assertEqual(stocks[0]["lots"][0]["shares"], 500)

    def test_buy_honours_a_manually_entered_fee(self) -> None:
        self.seed([])
        out = trades.record(
            {"side": "buy", "symbol": "2330", "shares": 1000, "price": 1000.0, "fee": 0}
        )
        self.assertEqual(out["trade"]["fee"], 0.0)
        self.assertEqual(out["trade"]["net"], 1_000_000.0)


class TestSell(TradeTestCase):
    def test_sell_deducts_from_the_named_lot_only(self) -> None:
        self.seed(
            [
                _stock(
                    "2330",
                    [
                        {"id": "lot-a", "shares": 2000, "cost": 800.0, "broker": "fubon"},
                        {"id": "lot-b", "shares": 1000, "cost": 950.0, "broker": "sinopac"},
                    ],
                )
            ]
        )

        out = trades.record(
            {
                "side": "sell",
                "symbol": "2330",
                "shares": 1000,
                "price": 1000.0,
                "lotId": "lot-a",
            }
        )

        lots = {l["id"]: l for l in self.holdings()[0]["lots"]}
        self.assertEqual(lots["lot-a"]["shares"], 1000)  # 只動這批
        self.assertEqual(lots["lot-b"]["shares"], 1000)  # 另一批完全不受影響

        trade = out["trade"]
        # 1,000,000 − 1425 手續費 − 3000 證交稅 = 995,575 實收
        self.assertAlmostEqual(trade["fee"], 1425.0, places=2)
        self.assertAlmostEqual(trade["tax"], 3000.0, places=2)
        self.assertAlmostEqual(trade["net"], 995_575.0, places=2)
        # 成本基礎是那批的 800，不是整檔的加權平均
        self.assertEqual(trade["costBasis"], 800.0)
        self.assertAlmostEqual(trade["realized"], 195_575.0, places=2)
        self.assertFalse(out["lotClosed"])

    def test_selling_a_whole_lot_removes_it(self) -> None:
        self.seed(
            [
                _stock(
                    "2330",
                    [
                        {"id": "lot-a", "shares": 1000, "cost": 800.0},
                        {"id": "lot-b", "shares": 1000, "cost": 950.0},
                    ],
                )
            ]
        )
        out = trades.record(
            {"side": "sell", "symbol": "2330", "shares": 1000, "price": 1000.0, "lotId": "lot-a"}
        )

        lots = self.holdings()[0]["lots"]
        self.assertEqual([l["id"] for l in lots], ["lot-b"])
        self.assertTrue(out["lotClosed"])
        self.assertFalse(out["stockRemoved"])

    def test_selling_everything_removes_the_stock_and_reports_lost_dividends(self) -> None:
        self.seed([_stock("2330", [{"id": "lot-a", "shares": 1000, "cost": 800.0}], 12345.0)])
        out = trades.record(
            {"side": "sell", "symbol": "2330", "shares": 1000, "price": 1000.0, "lotId": "lot-a"}
        )

        self.assertEqual(self.holdings(), [])
        self.assertTrue(out["stockRemoved"])
        self.assertEqual(out["lostDividends"], 12345.0)

    def test_etf_uses_the_lower_tax_rate(self) -> None:
        self.seed([_stock("0050", [{"id": "lot-a", "shares": 1000, "cost": 150.0}])])
        out = trades.record(
            {"side": "sell", "symbol": "0050", "shares": 1000, "price": 200.0, "lotId": "lot-a"}
        )
        self.assertAlmostEqual(out["trade"]["tax"], 200.0, places=2)  # 200,000 × 0.1%

    def test_selling_more_than_the_lot_holds_is_rejected(self) -> None:
        self.seed([_stock("2330", [{"id": "lot-a", "shares": 1000, "cost": 800.0}])])
        with self.assertRaises(trades.TradeError):
            trades.record(
                {"side": "sell", "symbol": "2330", "shares": 2000, "price": 1000.0, "lotId": "lot-a"}
            )
        # 失敗就什麼都不該改
        self.assertEqual(self.holdings()[0]["lots"][0]["shares"], 1000)
        self.assertEqual(trades.load()["trades"], [])

    def test_ambiguous_lot_is_rejected_rather_than_guessed(self) -> None:
        self.seed(
            [
                _stock(
                    "2330",
                    [
                        {"id": "lot-a", "shares": 1000, "cost": 800.0},
                        {"id": "lot-b", "shares": 1000, "cost": 950.0},
                    ],
                )
            ]
        )
        with self.assertRaises(trades.TradeError):
            trades.record({"side": "sell", "symbol": "2330", "shares": 500, "price": 1000.0})

    def test_single_lot_needs_no_explicit_lot_id(self) -> None:
        self.seed([_stock("2330", [{"id": "lot-a", "shares": 1000, "cost": 800.0}])])
        out = trades.record({"side": "sell", "symbol": "2330", "shares": 500, "price": 1000.0})
        self.assertEqual(out["trade"]["lotId"], "lot-a")
        self.assertEqual(self.holdings()[0]["lots"][0]["shares"], 500)

    def test_selling_an_unheld_symbol_is_rejected(self) -> None:
        self.seed([])
        with self.assertRaises(trades.TradeError):
            trades.record({"side": "sell", "symbol": "2330", "shares": 1000, "price": 1000.0})


class TestValidation(TradeTestCase):
    def test_bad_input_is_rejected(self) -> None:
        self.seed([])
        bad: list[dict[str, Any]] = [
            {"side": "gift", "symbol": "2330", "shares": 1, "price": 1},
            {"side": "buy", "symbol": "", "shares": 1, "price": 1},
            {"side": "buy", "symbol": "2330", "shares": 0, "price": 1},
            {"side": "buy", "symbol": "2330", "shares": 1, "price": 0},
            {"side": "buy", "symbol": "2330", "shares": 1, "price": 1, "date": "2026/08/03"},
        ]
        for payload in bad:
            with self.subTest(payload=payload), self.assertRaises(trades.TradeError):
                trades.record(payload)


class TestPreview(TradeTestCase):
    def test_preview_writes_nothing(self) -> None:
        self.seed([_stock("2330", [{"id": "lot-a", "shares": 1000, "cost": 800.0}])])
        out = trades.preview(
            {"side": "sell", "symbol": "2330", "shares": 1000, "price": 1000.0, "lotId": "lot-a"}
        )

        self.assertAlmostEqual(out["realized"], 195_575.0, places=2)
        self.assertEqual(out["costBasis"], 800.0)
        self.assertEqual(out["lotShares"], 1000)
        self.assertEqual(out["warning"], "")
        # 持倉與紀錄都不該有任何變化
        self.assertEqual(self.holdings()[0]["lots"][0]["shares"], 1000)
        self.assertFalse(trades.DATA_PATH.exists())

    def test_preview_warns_instead_of_raising_when_shares_exceed_the_lot(self) -> None:
        self.seed([_stock("2330", [{"id": "lot-a", "shares": 1000, "cost": 800.0}])])
        out = trades.preview(
            {"side": "sell", "symbol": "2330", "shares": 3000, "price": 1000.0, "lotId": "lot-a"}
        )
        self.assertIn("不夠賣", out["warning"])

    def test_minimum_fee_shows_up_as_a_high_effective_rate(self) -> None:
        """小額交易被 20 元最低收費吃掉，實際費率遠高於 0.1425%。"""
        self.seed([])
        out = trades.preview({"side": "buy", "symbol": "2330", "shares": 10, "price": 1000.0})
        self.assertEqual(out["fee"], 20.0)
        self.assertGreater(out["feeRate"], 0.1425)


class TestStorage(TradeTestCase):
    def test_records_are_newest_first_and_summarised(self) -> None:
        self.seed([_stock("2330", [{"id": "lot-a", "shares": 3000, "cost": 800.0}])])
        trades.record(
            {"side": "buy", "symbol": "2330", "shares": 1000, "price": 900.0, "date": "2026-01-05"}
        )
        trades.record(
            {
                "side": "sell",
                "symbol": "2330",
                "shares": 1000,
                "price": 1000.0,
                "lotId": "lot-a",
                "date": "2026-03-10",
            }
        )

        out = trades.load()
        self.assertEqual([t["date"] for t in out["trades"]], ["2026-03-10", "2026-01-05"])
        self.assertEqual(out["summary"]["buys"], 1)
        self.assertEqual(out["summary"]["sells"], 1)
        self.assertAlmostEqual(out["summary"]["realized"], 195_575.0, places=2)

    def test_filter_by_symbol(self) -> None:
        self.seed([])
        trades.record({"side": "buy", "symbol": "2330", "shares": 1000, "price": 900.0})
        trades.record({"side": "buy", "symbol": "0050", "shares": 1000, "price": 200.0})

        out = trades.load(symbol="0050")
        self.assertEqual(len(out["trades"]), 1)
        self.assertEqual(out["summary"]["count"], 1)

    def test_delete_removes_the_record_but_leaves_holdings_alone(self) -> None:
        self.seed([_stock("2330", [{"id": "lot-a", "shares": 2000, "cost": 800.0}])])
        out = trades.record(
            {"side": "sell", "symbol": "2330", "shares": 1000, "price": 1000.0, "lotId": "lot-a"}
        )

        trades.delete(out["trade"]["id"])
        self.assertEqual(trades.load()["trades"], [])
        # 刪紀錄不還原持倉 —— 這是刻意的，見 trades.delete() 的說明
        self.assertEqual(self.holdings()[0]["lots"][0]["shares"], 1000)

        with self.assertRaises(trades.TradeError):
            trades.delete("trd-nope")

    def test_corrupt_lines_are_skipped(self) -> None:
        trades.DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
        trades.DATA_PATH.write_text(
            json.dumps({"id": "trd-1", "date": "2026-01-01", "side": "buy", "amount": 1}) + "\n"
            "{ this is not json\n"
            "\n",
            encoding="utf-8",
        )
        self.assertEqual(len(trades.load()["trades"]), 1)


if __name__ == "__main__":
    unittest.main()
