from __future__ import annotations

import unittest

from _testenv import AGENT_HEADERS, OWNER, forget_google, reset_db, use_google

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402


class ExpensesEndpointTest(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)
        self.client.__enter__()
        reset_db()

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)
        forget_google()

    def login(self) -> None:
        use_google(OWNER)
        self.client.get("/auth/callback", follow_redirects=False)

    @staticmethod
    def payload(**overrides):
        body = {
            "date": "2026-09-21",
            "title": "新電腦",
            "category": "3C",
            "merchant": "Apple",
            "currency": "twd",
            "amount": 50000,
            "note": "工作用",
        }
        body.update(overrides)
        return body

    def test_list_requires_session_but_agent_can_write(self) -> None:
        self.assertEqual(self.client.get("/api/expenses").status_code, 401)
        r = self.client.post("/api/expenses", headers=AGENT_HEADERS, json=self.payload())
        self.assertEqual(r.status_code, 200, r.text)
        self.assertTrue(r.json()["expense"]["id"].startswith("exp-"))

    def test_crud_does_not_bump_portfolio_version(self) -> None:
        self.login()
        before = self.client.get("/api/snapshot").json()["version"]
        created = self.client.post("/api/expenses", json=self.payload())
        self.assertEqual(created.status_code, 200, created.text)
        row = created.json()["expense"]
        self.assertEqual(row["currency"], "TWD")

        listed = self.client.get("/api/expenses?year=2026&category=3C").json()
        self.assertEqual(listed["summary"]["count"], 1)
        self.assertEqual(listed["summary"]["byCurrency"][0]["amount"], 50000)

        updated = self.client.put(
            f"/api/expenses/{row['id']}", json=self.payload(amount=48000)
        )
        self.assertEqual(updated.status_code, 200, updated.text)
        self.assertEqual(updated.json()["expense"]["amount"], 48000)

        removed = self.client.delete(f"/api/expenses/{row['id']}")
        self.assertEqual(removed.status_code, 200, removed.text)
        self.assertEqual(self.client.get("/api/expenses").json()["expenses"], [])
        after = self.client.get("/api/snapshot").json()["version"]
        self.assertEqual(after, before)

    def test_invalid_and_missing(self) -> None:
        self.login()
        self.assertEqual(
            self.client.post("/api/expenses", json=self.payload(amount=0)).status_code,
            400,
        )
        self.assertEqual(
            self.client.put("/api/expenses/exp-nope", json=self.payload()).status_code,
            404,
        )
        self.assertEqual(self.client.delete("/api/expenses/exp-nope").status_code, 404)

    def test_categories_are_manageable_without_changing_existing_rows(self) -> None:
        self.login()
        listed = self.client.get("/api/expenses").json()
        self.assertIn("3C 家電", listed["categories"])
        added = self.client.post("/api/expense-categories", json={"name": "攝影器材"})
        self.assertEqual(added.status_code, 200, added.text)
        self.assertIn("攝影器材", added.json()["categories"])

        created = self.client.post("/api/expenses", json=self.payload(category="攝影器材"))
        row_id = created.json()["expense"]["id"]
        removed = self.client.request(
            "DELETE", "/api/expense-categories", json={"name": "攝影器材"}
        )
        self.assertEqual(removed.status_code, 200, removed.text)
        self.assertNotIn("攝影器材", removed.json()["categories"])
        rows = self.client.get("/api/expenses").json()["expenses"]
        self.assertEqual(rows[0]["id"], row_id)
        self.assertEqual(rows[0]["category"], "攝影器材")

    def test_income_kind_round_trip_is_not_spending(self) -> None:
        self.login()
        created = self.client.post(
            "/api/expenses",
            json=self.payload(kind="income", title="舊筆電", category="物品出售", amount=8000),
        )
        self.assertEqual(created.status_code, 200, created.text)
        row = created.json()["expense"]
        self.assertEqual(row["kind"], "income")
        listed = self.client.get("/api/expenses").json()
        self.assertEqual(listed["expenses"][0]["kind"], "income")
        self.assertEqual(listed["summary"]["count"], 0)
        updated = self.client.put(
            f"/api/expenses/{row['id']}",
            json=self.payload(kind="expense", title="舊筆電", amount=8000),
        )
        self.assertEqual(updated.status_code, 200, updated.text)
        self.assertEqual(updated.json()["expense"]["kind"], "expense")
        self.assertEqual(self.client.get("/api/expenses").json()["summary"]["count"], 1)


if __name__ == "__main__":
    unittest.main()
