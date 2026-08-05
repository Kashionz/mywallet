"""python -m unittest test_dividend_logic -v"""

from __future__ import annotations

import unittest

import dividend_logic


def _data():
    return {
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
            {"id": "c1", "institution": "台銀", "currency": "TWD", "amount": 50000.0},
            {"id": "c2", "institution": "日圓戶", "currency": "JPY", "amount": 10000.0},
        ],
    }


class TestDividendLogic(unittest.TestCase):
    def test_apply_adds_dividends_and_cash(self) -> None:
        data = _data()
        out = dividend_logic.apply_to_data(
            data,
            {"stockId": "stk-1", "cashId": "c1", "amount": 2500, "date": "2026-08-01"},
            new_id=lambda p: f"{p}-test",
        )
        self.assertEqual(data["stocks"][0]["dividends"], 3500.0)
        self.assertEqual(data["cash"][0]["amount"], 52500.0)
        row = out["dividend"]
        self.assertEqual(row["amount"], 2500.0)
        self.assertEqual(row["symbol"], "2330")
        self.assertEqual(row["cashInstitution"], "台銀")

    def test_reject_non_twd_cash(self) -> None:
        with self.assertRaises(dividend_logic.DividendError):
            dividend_logic.apply_to_data(
                _data(),
                {"stockId": "stk-1", "cashId": "c2", "amount": 100},
                new_id=lambda p: f"{p}-x",
            )

    def test_reject_missing_cash(self) -> None:
        with self.assertRaises(dividend_logic.DividendError):
            dividend_logic.parse({"stockId": "stk-1", "amount": 100})

    def test_summarize(self) -> None:
        s = dividend_logic.summarize(
            [{"amount": 100}, {"amount": 200.5}, {"id": "x"}]
        )
        self.assertEqual(s["count"], 3)
        self.assertEqual(s["totalAmount"], 300.5)


if __name__ == "__main__":
    unittest.main()
