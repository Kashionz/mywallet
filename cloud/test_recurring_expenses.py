from __future__ import annotations

from _testenv import with_import_version

import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from _testenv import AGENT_HEADERS, OWNER, forget_google, reset_db, use_google
from fastapi.testclient import TestClient

from app.main import app


class RecurringExpensesEndpointTest(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app); self.client.__enter__(); reset_db()

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None); forget_google()

    def login(self) -> None:
        use_google(OWNER); self.client.get("/auth/callback", follow_redirects=False)

    @staticmethod
    def rule():
        return {"name": "房租", "category": "房租居住", "merchant": "房東", "currency": "TWD",
                "expectedAmount": 18000, "dayOfMonth": 5, "startMonth": "2026-09", "endMonth": "",
                "active": True, "note": ""}

    def test_agent_can_write_but_list_requires_session(self):
        self.assertEqual(self.client.get("/api/recurring-expenses").status_code, 401)
        self.assertEqual(self.client.post("/api/recurring-expenses", headers=AGENT_HEADERS, json=self.rule()).status_code, 200)

    @patch("app.recurring_expense_store.datetime", wraps=datetime)
    def test_pay_is_unique_and_does_not_bump_portfolio(self, clock):
        # 測試付款的是 9 月；固定時鐘，避免跨月後出現下一期而誤報失敗。
        clock.now.return_value = datetime(2026, 9, 5, tzinfo=timezone(timedelta(hours=8)))
        self.login()
        before = self.client.get("/api/snapshot").json()["version"]
        rule = self.client.post("/api/recurring-expenses", json=self.rule()).json()["rule"]
        path = f"/api/recurring-expenses/{rule['id']}/periods/2026-09/pay"
        paid = self.client.post(path, json={"paidDate": "2026-09-05", "amount": 18000, "merchant": "房東"})
        self.assertEqual(paid.status_code, 200, paid.text)
        self.assertEqual(self.client.post(path, json={"paidDate": "2026-09-05", "amount": 18000}).status_code, 400)
        listed = self.client.get("/api/recurring-expenses?year=2026").json()
        self.assertEqual(listed["occurrences"][0]["itemName"], "房租")
        self.assertEqual(listed["due"], [])
        occurrence_id = paid.json()["occurrence"]["id"]
        self.assertEqual(self.client.delete(f"/api/expense-occurrences/{occurrence_id}").status_code, 200)
        self.assertEqual(self.client.get("/api/snapshot").json()["version"], before)

    def test_agent_import_is_idempotent_and_exports_occurrences(self):
        rule = {"id": "rex-import", "ts": 1, **self.rule()}
        occurrence = {
            "id": "exo-import", "ts": 2, "recurringExpenseId": "rex-import",
            "period": "2026-09", "status": "paid", "paidDate": "2026-09-05",
            "amount": 18100, "itemName": "房租", "category": "房租居住",
            "merchant": "房東", "currency": "TWD", "note": "含水費",
        }
        body = {
            "portfolio": {"version": 1, "stocks": [], "cash": [], "targets": {"stock": 70, "cash": 30}},
            "recurringExpenses": [rule], "expenseOccurrences": [occurrence],
        }
        first = self.client.post("/api/agent/import", headers=AGENT_HEADERS, json=with_import_version(self.client, body))
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(first.json()["recurringExpenses"], {"created": 2, "updated": 0})
        second = self.client.post("/api/agent/import", headers=AGENT_HEADERS, json=with_import_version(self.client, body))
        self.assertEqual(second.status_code, 200, second.text)
        self.assertEqual(second.json()["recurringExpenses"], {"created": 0, "updated": 2})

        exported = self.client.get("/api/agent/export", headers=AGENT_HEADERS).json()
        self.assertEqual(exported["recurringExpenses"][0]["id"], "rex-import")
        self.assertEqual(exported["expenseOccurrences"][0]["amount"], 18100)
        self.assertEqual(exported["expenseOccurrences"][0]["note"], "含水費")


if __name__ == "__main__":
    unittest.main()
