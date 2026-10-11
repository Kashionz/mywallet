from __future__ import annotations

import unittest

import expense_logic


class ExpenseLogicTest(unittest.TestCase):
    def test_parse_normalizes_fields(self) -> None:
        row = expense_logic.parse(
            {
                "date": "2026-09-21",
                "title": "  筆電  ",
                "category": "",
                "merchant": " 商店 ",
                "currency": "twd",
                "amount": "42000",
                "note": " 工作用 ",
            }
        )
        self.assertEqual(row["kind"], "expense")
        self.assertEqual(row["title"], "筆電")
        self.assertEqual(row["category"], "其他")
        self.assertEqual(row["currency"], "TWD")
        self.assertEqual(row["amount"], 42000)

    def test_parse_income_and_reject_unknown_kind(self) -> None:
        row = expense_logic.parse(
            {"date": "2026-09-21", "title": "舊筆電", "amount": 8000, "kind": "income", "category": "物品出售"}
        )
        self.assertEqual(row["kind"], "income")
        self.assertEqual(row["category"], "物品出售")
        with self.assertRaisesRegex(expense_logic.ExpenseError, "支出或收入"):
            expense_logic.parse({"date": "2026-09-21", "title": "x", "amount": 1, "kind": "sale"})
        with self.assertRaisesRegex(expense_logic.ExpenseError, "收入項目"):
            expense_logic.parse({"date": "2026-09-21", "title": "", "amount": 1, "kind": "income"})

    def test_parse_rejects_bad_input(self) -> None:
        with self.assertRaisesRegex(expense_logic.ExpenseError, "日期"):
            expense_logic.parse({"date": "bad", "title": "x", "amount": 1})
        with self.assertRaisesRegex(expense_logic.ExpenseError, "項目"):
            expense_logic.parse({"date": "2026-09-21", "title": "", "amount": 1})
        with self.assertRaisesRegex(expense_logic.ExpenseError, "大於 0"):
            expense_logic.parse({"date": "2026-09-21", "title": "x", "amount": 0})

    def test_filter_and_summary_keep_currencies_separate(self) -> None:
        rows = [
            {"id": "1", "date": "2026-02-01", "ts": 1, "title": "相機", "category": "3C", "merchant": "A", "currency": "TWD", "amount": 30000, "note": ""},
            {"id": "2", "date": "2026-03-01", "ts": 2, "title": "機票", "category": "旅遊", "merchant": "B", "currency": "TWD", "amount": 20000, "note": "東京"},
            {"id": "3", "date": "2025-03-01", "ts": 3, "title": "住宿", "category": "旅遊", "merchant": "C", "currency": "JPY", "amount": 40000, "note": "東京"},
        ]
        filtered = expense_logic.filter_rows(rows, year=2026, query="機票")
        self.assertEqual([r["id"] for r in filtered], ["2"])
        summary = expense_logic.summarize(rows)
        self.assertEqual(summary["count"], 3)
        self.assertEqual(
            [(r["currency"], r["amount"]) for r in summary["byCurrency"]],
            [("TWD", 50000), ("JPY", 40000)],
        )
        self.assertEqual(summary["largestByCurrency"][0]["expense"]["id"], "1")
        # 賣掉東西是收入，不能讓支出合計變大，也不能變成「最大的一筆消費」
        with_sale = [*rows, {"id": "sale", "kind": "income", "date": "2026-03-02", "ts": 4, "title": "舊相機", "category": "物品出售", "currency": "TWD", "amount": 90000, "note": ""}]
        sale_summary = expense_logic.summarize(with_sale)
        self.assertEqual(sale_summary["count"], 3)
        self.assertEqual(sale_summary["byCurrency"][0]["amount"], 50000)


if __name__ == "__main__":
    unittest.main()
