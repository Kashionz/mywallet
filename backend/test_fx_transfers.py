"""換匯／轉帳純邏輯測試。"""

from __future__ import annotations

import unittest
from typing import Any

import fx_logic


def _id(prefix: str) -> str:
    _id.n = getattr(_id, "n", 0) + 1
    return f"{prefix}-{_id.n}"


def _data() -> dict[str, Any]:
    return {
        "stocks": [],
        "cash": [
            {"id": "c-twd", "institution": "臺銀", "currency": "TWD", "amount": 100_000, "note": ""},
            {"id": "c-jpy", "institution": "國泰", "currency": "JPY", "amount": 50_000, "note": ""},
        ],
        "targets": {"stock": 0, "cash": 0},
    }


class TestFxLogic(unittest.TestCase):
    def setUp(self) -> None:
        _id.n = 0

    def test_fx_debits_and_credits(self) -> None:
        data = _data()
        out = fx_logic.apply_to_data(
            data,
            {
                "fromCashId": "c-twd",
                "toCashId": "c-jpy",
                "fromAmount": 10000,
                "toAmount": 45000,
                "date": "2026-08-03",
            },
            new_id=_id,
        )
        self.assertTrue(out["transfer"]["isFx"])
        self.assertAlmostEqual(out["transfer"]["rate"], 4.5)
        self.assertEqual(next(c for c in data["cash"] if c["id"] == "c-twd")["amount"], 90_000)
        self.assertEqual(next(c for c in data["cash"] if c["id"] == "c-jpy")["amount"], 95_000)

    def test_same_currency_transfer(self) -> None:
        data = _data()
        data["cash"].append(
            {"id": "c-twd2", "institution": "中信", "currency": "TWD", "amount": 0, "note": ""}
        )
        out = fx_logic.apply_to_data(
            data,
            {
                "fromCashId": "c-twd",
                "toCashId": "c-twd2",
                "fromAmount": 5000,
                "toAmount": 5000,
                "date": "2026-08-03",
            },
            new_id=_id,
        )
        self.assertFalse(out["transfer"]["isFx"])
        self.assertEqual(next(c for c in data["cash"] if c["id"] == "c-twd")["amount"], 95_000)
        self.assertEqual(next(c for c in data["cash"] if c["id"] == "c-twd2")["amount"], 5000)

    def test_insufficient_balance(self) -> None:
        data = _data()
        with self.assertRaises(fx_logic.FxError):
            fx_logic.apply_to_data(
                data,
                {
                    "fromCashId": "c-twd",
                    "toCashId": "c-jpy",
                    "fromAmount": 999_999,
                    "toAmount": 1,
                    "date": "2026-08-03",
                },
                new_id=_id,
            )

    def test_same_account_rejected(self) -> None:
        with self.assertRaises(fx_logic.FxError):
            fx_logic.parse(
                {
                    "fromCashId": "c-twd",
                    "toCashId": "c-twd",
                    "fromAmount": 1,
                    "toAmount": 1,
                }
            )

    def test_replace_keeps_id(self) -> None:
        data = _data()
        first = fx_logic.apply_to_data(
            data,
            {
                "fromCashId": "c-twd",
                "toCashId": "c-jpy",
                "fromAmount": 1000,
                "toAmount": 4000,
                "date": "2026-08-01",
            },
            new_id=_id,
        )
        out = fx_logic.replace_transfer(
            data,
            first["transfer"],
            {
                "fromCashId": "c-twd",
                "toCashId": "c-jpy",
                "fromAmount": 2000,
                "toAmount": 9000,
                "date": "2026-08-01",
            },
            new_id=_id,
        )
        self.assertEqual(out["transfer"]["id"], first["transfer"]["id"])
        self.assertEqual(next(c for c in data["cash"] if c["id"] == "c-twd")["amount"], 98_000)
        self.assertEqual(next(c for c in data["cash"] if c["id"] == "c-jpy")["amount"], 59_000)

    def test_preview_warns_on_short_balance(self) -> None:
        data = _data()
        pv = fx_logic.preview_from_data(
            data,
            {
                "fromCashId": "c-twd",
                "toCashId": "c-jpy",
                "fromAmount": 999_999,
                "toAmount": 1,
                "date": "2026-08-03",
            },
        )
        self.assertIn("不足", pv["warning"])


if __name__ == "__main__":
    unittest.main()
