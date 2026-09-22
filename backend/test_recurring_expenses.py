from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import recurring_expenses


class RecurringExpensesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        self.patches = [
            patch.object(recurring_expenses, "RULES_PATH", root / "rules.json"),
            patch.object(recurring_expenses, "OCCURRENCES_PATH", root / "occurrences.jsonl"),
        ]
        for item in self.patches: item.start()

    def tearDown(self):
        for item in reversed(self.patches): item.stop()
        self.temp.cleanup()

    @staticmethod
    def rule():
        return {"name": "房租", "category": "房租居住", "merchant": "房東", "currency": "TWD",
                "expectedAmount": 18000, "dayOfMonth": 5, "startMonth": "2026-09", "endMonth": "",
                "active": True, "note": ""}

    def test_rule_pay_delete_flow(self):
        rule = recurring_expenses.create_rule(self.rule())["rule"]
        paid = recurring_expenses.resolve_period(rule["id"], "2026-09", "paid", {"paidDate": "2026-09-05", "amount": 18000})["occurrence"]
        loaded = recurring_expenses.load(year=2026)
        self.assertEqual(loaded["occurrences"][0]["itemName"], "房租")
        self.assertFalse(any(row["period"] == "2026-09" for row in loaded["due"]))
        with self.assertRaises(recurring_expenses.RecurringExpenseError):
            recurring_expenses.resolve_period(rule["id"], "2026-09", "paid", {"paidDate": "2026-09-05", "amount": 18000})
        recurring_expenses.delete_occurrence(paid["id"])
        self.assertTrue(any(row["period"] == "2026-09" for row in recurring_expenses.load(year=2026)["due"]))


if __name__ == "__main__":
    unittest.main()
