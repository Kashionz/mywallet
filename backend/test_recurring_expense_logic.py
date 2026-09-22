from __future__ import annotations

import unittest
from datetime import date

import recurring_expense_logic as logic


class RecurringExpenseLogicTests(unittest.TestCase):
    def rule(self, **changes):
        row = {"id": "rex-1", "name": "房租", "category": "房租居住", "merchant": "房東",
               "currency": "TWD", "expectedAmount": 18000, "dayOfMonth": 31,
               "startMonth": "2026-02", "endMonth": "", "active": True, "note": ""}
        row.update(changes)
        return row

    def test_due_date_clamps_and_paid_period_disappears(self):
        due = logic.due_items([self.rule()], [], date(2026, 2, 28))
        self.assertEqual(due, [{"recurringExpenseId": "rex-1", "period": "2026-02", "dueDate": "2026-02-28", "state": "due"}])
        handled = [{"recurringExpenseId": "rex-1", "period": "2026-02"}]
        self.assertEqual(logic.due_items([self.rule()], handled, date(2026, 2, 28)), [])

    def test_paid_resolution_snapshots_rule(self):
        parsed = logic.parse_resolution(
            self.rule(), "2026-02", "paid",
            {"paidDate": "2026-02-27", "amount": 17500, "merchant": "新房東", "note": "折抵"},
        )
        self.assertEqual(parsed["itemName"], "房租")
        self.assertEqual(parsed["merchant"], "新房東")
        self.assertEqual(parsed["amount"], 17500)

    def test_bad_rule_is_rejected(self):
        with self.assertRaises(logic.RecurringExpenseError):
            logic.parse_rule(self.rule(expectedAmount=0))


if __name__ == "__main__":
    unittest.main()
