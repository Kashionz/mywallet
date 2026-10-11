from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import expenses


class ExpensesTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.path_patch = patch.object(expenses, "DATA_PATH", Path(self.temp.name) / "expenses.jsonl")
        self.category_patch = patch.object(
            expenses, "CATEGORY_PATH", Path(self.temp.name) / "expense_categories.json"
        )
        self.path_patch.start()
        self.category_patch.start()

    def tearDown(self) -> None:
        self.path_patch.stop()
        self.category_patch.stop()
        self.temp.cleanup()

    def payload(self, **overrides):
        value = {
            "date": "2026-09-21",
            "title": "新電腦",
            "category": "3C",
            "merchant": "Apple",
            "currency": "TWD",
            "amount": 50000,
            "note": "",
        }
        value.update(overrides)
        return value

    def test_crud_and_summary(self) -> None:
        created = expenses.record(self.payload())["expense"]
        self.assertTrue(created["id"].startswith("exp-"))
        self.assertEqual(created["kind"], "expense")
        result = expenses.load(year=2026)
        self.assertEqual(result["summary"]["count"], 1)
        self.assertIn("3C 家電", result["categories"])

        updated = expenses.update(created["id"], self.payload(amount=48000))["expense"]
        self.assertEqual(updated["amount"], 48000)
        self.assertEqual(updated["id"], created["id"])

        expenses.delete(created["id"])
        self.assertEqual(expenses.load()["expenses"], [])

    def test_income_is_stored_but_not_summarized_as_spending(self) -> None:
        created = expenses.record(self.payload())["expense"]
        sale = expenses.record(self.payload(kind="income", title="舊筆電", category="物品出售", amount=8000))["expense"]
        self.assertEqual(sale["kind"], "income")
        listed = expenses.load()
        self.assertEqual(listed["summary"]["count"], 1)
        self.assertEqual({row["id"] for row in listed["expenses"]}, {created["id"], sale["id"]})

    def test_replace_and_upsert(self) -> None:
        expenses.replace_all([{"id": "exp-a", **self.payload(amount=1), "ts": 1}])
        expenses.upsert_row({"id": "exp-a", **self.payload(amount=2), "ts": 2})
        expenses.upsert_row({"id": "exp-b", **self.payload(amount=3), "ts": 3})
        rows = expenses.load()["expenses"]
        self.assertEqual([r["id"] for r in rows], ["exp-b", "exp-a"])
        self.assertEqual(sum(r["amount"] for r in rows), 5)

    def test_categories_can_be_added_and_removed_without_touching_rows(self) -> None:
        created = expenses.record(self.payload(category="攝影器材"))["expense"]
        self.assertIn("其他", expenses.load_categories())
        self.assertIn("攝影器材", expenses.add_category("攝影器材")["categories"])
        result = expenses.delete_category("攝影器材")
        self.assertNotIn("攝影器材", result["categories"])
        self.assertEqual(expenses.load()["expenses"][0]["id"], created["id"])


if __name__ == "__main__":
    unittest.main()
