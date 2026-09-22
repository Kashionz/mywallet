import unittest
from datetime import date

import income_logic as L


class IncomeLogicTests(unittest.TestCase):
    def rule(self, **changes):
        row = {
            "id": "rin-1", "name": "薪資", "category": "薪資", "currency": "TWD",
            "expectedAmount": 50000, "dayOfMonth": 31, "startMonth": "2026-01",
            "endMonth": "", "active": True, "note": "",
        }
        row.update(changes)
        return row

    def test_due_date_clamps_to_month_end(self):
        self.assertEqual(L.due_date("2026-02", 31), date(2026, 2, 28))
        self.assertEqual(L.due_date("2028-02", 31), date(2028, 2, 29))

    def test_due_items_exclude_handled_periods(self):
        rows = [{"recurringIncomeId": "rin-1", "period": "2026-01"}]
        result = L.due_items([self.rule()], rows, date(2026, 3, 1))
        self.assertEqual([row["period"] for row in result], ["2026-02", "2026-03"])
        self.assertEqual(result[0]["state"], "overdue")
        self.assertEqual(result[1]["state"], "upcoming")

    def test_inactive_rule_has_no_due_items(self):
        self.assertEqual(L.due_items([self.rule(active=False)], [], date(2026, 3, 1)), [])

    def test_archived_rule_keeps_unhandled_periods_through_end_month(self):
        result = L.due_items(
            [self.rule(active=False, endMonth="2026-02")], [], date(2026, 3, 1)
        )
        self.assertEqual([row["period"] for row in result], ["2026-01", "2026-02"])

    def test_summary_keeps_currencies_separate_and_skips_skipped(self):
        result = L.summarize([
            {"status": "received", "currency": "TWD", "amount": 10, "period": "2026-01"},
            {"status": "received", "currency": "USD", "amount": 2, "period": "2026-01"},
            {"status": "skipped", "currency": "TWD", "amount": 0, "period": "2026-02"},
        ])
        self.assertEqual(result["receivedCount"], 2)
        self.assertEqual(result["skippedCount"], 1)
        self.assertEqual([row["currency"] for row in result["byCurrency"]], ["TWD", "USD"])


if __name__ == "__main__":
    unittest.main()
