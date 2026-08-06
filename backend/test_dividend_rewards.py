"""python -m unittest test_dividend_rewards -v"""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest import mock

import dividend_logic
import dividend_rewards
import dividends
import portfolio


def _seed_portfolio() -> dict:
    return {
        "version": 1,
        "stocks": [
            {
                "id": "stk-1",
                "symbol": "2330",
                "name": "台積電",
                "market": "TSE",
                "dividends": 1000.0,
                "lots": [{"id": "lot-1", "shares": 1000, "cost": 500, "broker": "sinopac"}],
            }
        ],
        "cash": [
            {"id": "c1", "institution": "台銀", "currency": "TWD", "amount": 50000.0, "note": ""},
            {"id": "c2", "institution": "日圓戶", "currency": "JPY", "amount": 10000.0, "note": ""},
        ],
        "liabilities": [],
        "targets": {"stock": 0, "cash": 0},
    }


class TestDividendRewards(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        portfolio.DATA_PATH = root / "portfolio.json"
        portfolio.BACKUP_DIR = root / "backups"
        dividends.DATA_PATH = root / "dividends.jsonl"
        dividend_rewards.DATA_PATH = root / "dividend_rewards.jsonl"
        portfolio.save(_seed_portfolio())

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_create_and_list(self) -> None:
        out = dividend_rewards.create({"stockId": "stk-1", "amount": 2500, "note": "Q2"})
        row = out["reward"]
        self.assertTrue(str(row["id"]).startswith("dvr-"))
        self.assertEqual(row["amount"], 2500.0)
        self.assertEqual(row["symbol"], "2330")
        self.assertEqual(row["note"], "Q2")

        listed = dividend_rewards.load()
        self.assertEqual(listed["summary"]["count"], 1)
        self.assertEqual(listed["summary"]["totalAmount"], 2500.0)
        # 待領不動現金與累計
        data = portfolio.load()
        self.assertEqual(data["cash"][0]["amount"], 50000.0)
        self.assertEqual(data["stocks"][0]["dividends"], 1000.0)

    def test_create_missing_stock(self) -> None:
        with self.assertRaises(dividend_logic.DividendError):
            dividend_rewards.create({"stockId": "nope", "amount": 100})

    def test_create_bad_amount(self) -> None:
        with self.assertRaises(dividend_logic.DividendError):
            dividend_rewards.create({"stockId": "stk-1", "amount": 0})

    def test_discard(self) -> None:
        rid = dividend_rewards.create({"stockId": "stk-1", "amount": 100})["reward"]["id"]
        dividend_rewards.discard(rid)
        self.assertEqual(dividend_rewards.load()["summary"]["count"], 0)
        data = portfolio.load()
        self.assertEqual(data["cash"][0]["amount"], 50000.0)

    def test_discard_missing(self) -> None:
        with self.assertRaises(dividend_logic.DividendError):
            dividend_rewards.discard("dvr-nope")

    def test_claim_applies_and_clears_queue(self) -> None:
        rid = dividend_rewards.create({"stockId": "stk-1", "amount": 2500})["reward"]["id"]
        with mock.patch("dividend_logic._today", return_value="2026-08-06"):
            out = dividend_rewards.claim(rid, {"cashId": "c1"})
        self.assertEqual(out["dividend"]["amount"], 2500.0)
        self.assertEqual(out["dividend"]["date"], "2026-08-06")
        self.assertEqual(out["dividend"]["cashInstitution"], "台銀")

        data = portfolio.load()
        self.assertEqual(data["stocks"][0]["dividends"], 3500.0)
        self.assertEqual(data["cash"][0]["amount"], 52500.0)
        self.assertEqual(dividend_rewards.load()["summary"]["count"], 0)
        self.assertEqual(dividends.load()["summary"]["count"], 1)

    def test_claim_rejects_non_twd(self) -> None:
        rid = dividend_rewards.create({"stockId": "stk-1", "amount": 100})["reward"]["id"]
        with self.assertRaises(dividend_logic.DividendError):
            dividend_rewards.claim(rid, {"cashId": "c2"})
        # 失敗後待領仍在、現金未動
        self.assertEqual(dividend_rewards.load()["summary"]["count"], 1)
        self.assertEqual(portfolio.load()["cash"][0]["amount"], 50000.0)

    def test_claim_missing_reward(self) -> None:
        with self.assertRaises(dividend_logic.DividendError):
            dividend_rewards.claim("dvr-nope", {"cashId": "c1"})

    def test_parse_reward_in_logic(self) -> None:
        p = dividend_logic.parse_reward({"symbol": "2330", "amount": 10})
        self.assertEqual(p["symbol"], "2330")
        with self.assertRaises(dividend_logic.DividendError):
            dividend_logic.parse_reward({"amount": 10})


if __name__ == "__main__":
    unittest.main()
