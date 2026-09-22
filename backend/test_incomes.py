import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import patch

import incomes


class IncomesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        self.rules = patch.object(incomes, "RULES_PATH", root / "recurring_incomes.json")
        self.occurrences = patch.object(incomes, "OCCURRENCES_PATH", root / "income_occurrences.jsonl")
        self.rules.start(); self.occurrences.start()

    def tearDown(self):
        self.rules.stop(); self.occurrences.stop(); self.temp.cleanup()

    def payload(self, **changes):
        row = {"name": "月薪", "category": "薪資", "currency": "twd", "expectedAmount": 50000,
               "dayOfMonth": 5, "startMonth": "2026-09", "endMonth": "", "active": True, "note": ""}
        row.update(changes)
        return row

    def test_rule_receive_skip_delete_flow(self):
        rule = incomes.create_rule(self.payload())["rule"]
        received = incomes.resolve_period(rule["id"], "2026-09", "received", {"receivedDate": "2026-09-05", "amount": 51000})["occurrence"]
        incomes.resolve_period(rule["id"], "2026-10", "skipped", {})
        loaded = incomes.load(today=date(2026, 10, 6))
        self.assertEqual(loaded["summary"]["receivedCount"], 1)
        self.assertEqual(loaded["summary"]["skippedCount"], 1)
        self.assertEqual(loaded["due"], [])
        incomes.delete_occurrence(received["id"])
        self.assertEqual(incomes.load(today=date(2026, 10, 6))["due"][0]["period"], "2026-09")

    def test_duplicate_period_is_rejected(self):
        rule = incomes.create_rule(self.payload())["rule"]
        incomes.resolve_period(rule["id"], "2026-09", "skipped", {})
        with self.assertRaises(incomes.IncomeError):
            incomes.resolve_period(rule["id"], "2026-09", "skipped", {})

    def test_update_rule_does_not_change_history_snapshot(self):
        rule = incomes.create_rule(self.payload())["rule"]
        occurrence = incomes.resolve_period(rule["id"], "2026-09", "received", {"receivedDate": "2026-09-05", "amount": 50000})["occurrence"]
        incomes.update_rule(rule["id"], self.payload(name="新公司"))
        self.assertEqual(incomes.load()["occurrences"][0]["sourceName"], occurrence["sourceName"])


if __name__ == "__main__":
    unittest.main()
