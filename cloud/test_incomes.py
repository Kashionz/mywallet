from __future__ import annotations

import unittest

from _testenv import AGENT_HEADERS, OWNER, forget_google, reset_db, use_google
from fastapi.testclient import TestClient

from app.main import app


class IncomesEndpointTest(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app); self.client.__enter__(); reset_db()

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None); forget_google()

    def login(self) -> None:
        use_google(OWNER); self.client.get("/auth/callback", follow_redirects=False)

    @staticmethod
    def rule(**changes):
        body = {"name": "月薪", "category": "薪資", "currency": "twd", "expectedAmount": 50000,
                "dayOfMonth": 5, "startMonth": "2026-09", "endMonth": "", "active": True, "note": ""}
        body.update(changes); return body

    def test_agent_can_write_list_requires_session(self):
        self.assertEqual(self.client.get("/api/incomes").status_code, 401)
        result = self.client.post("/api/recurring-incomes", headers=AGENT_HEADERS, json=self.rule())
        self.assertEqual(result.status_code, 200, result.text)

    def test_receive_is_unique_and_does_not_bump_portfolio(self):
        self.login()
        before = self.client.get("/api/snapshot").json()["version"]
        rule = self.client.post("/api/recurring-incomes", json=self.rule()).json()["rule"]
        path = f"/api/recurring-incomes/{rule['id']}/periods/2026-09/receive"
        received = self.client.post(path, json={"receivedDate": "2026-09-05", "amount": 51000})
        self.assertEqual(received.status_code, 200, received.text)
        self.assertEqual(self.client.post(path, json={"receivedDate": "2026-09-05", "amount": 51000}).status_code, 400)
        listed = self.client.get("/api/incomes?year=2026").json()
        self.assertEqual(listed["summary"]["byCurrency"][0]["amount"], 51000)
        occurrence_id = received.json()["occurrence"]["id"]
        self.assertEqual(self.client.delete(f"/api/income-occurrences/{occurrence_id}").status_code, 200)
        self.assertEqual(self.client.get("/api/snapshot").json()["version"], before)


if __name__ == "__main__":
    unittest.main()
