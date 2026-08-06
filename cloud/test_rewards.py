"""雲端股息待領：list / create / discard / claim。

python -m unittest test_rewards -v
"""

from __future__ import annotations

import unittest

from _testenv import AGENT_HEADERS, OWNER, forget_google, reset_db, run, use_google

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402


class RewardEndpointTest(unittest.TestCase):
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

    def _seed_stock(self) -> None:
        r = self.client.post(
            "/api/stocks",
            headers=AGENT_HEADERS,
            json={
                "version": 1,
                "symbol": "2330",
                "name": "台積電",
                "lots": [{"shares": 1000, "cost": 500, "broker": "sinopac"}],
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.version = r.json()["version"]
        self.stock_id = r.json()["stocks"][0]["id"]
        c = self.client.post(
            "/api/cash",
            headers=AGENT_HEADERS,
            json={
                "version": self.version,
                "institution": "台銀",
                "currency": "TWD",
                "amount": 50000,
            },
        )
        self.assertEqual(c.status_code, 200, c.text)
        self.version = c.json()["version"]
        self.cash_id = next(x["id"] for x in c.json()["cash"] if x["currency"] == "TWD")

    def test_list_requires_login(self) -> None:
        self.assertEqual(self.client.get("/api/dividend-rewards").status_code, 401)

    def test_create_claim_discard_flow(self) -> None:
        self.login()
        self._seed_stock()

        empty = self.client.get("/api/dividend-rewards").json()
        self.assertEqual(empty["rewards"], [])
        self.assertEqual(empty["summary"]["count"], 0)

        created = self.client.post(
            "/api/dividend-rewards",
            headers=AGENT_HEADERS,
            json={"stockId": self.stock_id, "amount": 2500, "note": "Q2"},
        )
        self.assertEqual(created.status_code, 200, created.text)
        reward = created.json()["reward"]
        rid = reward["id"]
        self.assertTrue(rid.startswith("dvr-"))
        self.assertEqual(reward["amount"], 2500.0)

        # create 不 bump version
        snap = self.client.get("/api/snapshot").json()
        self.assertEqual(snap["version"], self.version)

        listed = self.client.get("/api/dividend-rewards").json()
        self.assertEqual(listed["summary"]["count"], 1)

        claimed = self.client.post(
            f"/api/dividend-rewards/{rid}/claim",
            headers=AGENT_HEADERS,
            json={"cashId": self.cash_id, "version": self.version},
        )
        self.assertEqual(claimed.status_code, 200, claimed.text)
        body = claimed.json()
        self.assertEqual(body["version"], self.version + 1)
        self.assertEqual(body["dividendResult"]["dividend"]["amount"], 2500.0)
        self.assertEqual(body["dividendResult"]["rewardId"], rid)

        stock = next(s for s in body["stocks"] if s["id"] == self.stock_id)
        self.assertGreaterEqual(stock["dividends"], 2500.0)

        after = self.client.get("/api/dividend-rewards").json()
        self.assertEqual(after["summary"]["count"], 0)

        divs = self.client.get("/api/dividends").json()
        self.assertEqual(divs["summary"]["count"], 1)

    def test_discard_no_version_bump(self) -> None:
        self.login()
        self._seed_stock()
        rid = self.client.post(
            "/api/dividend-rewards",
            headers=AGENT_HEADERS,
            json={"stockId": self.stock_id, "amount": 100},
        ).json()["reward"]["id"]

        r = self.client.delete(
            f"/api/dividend-rewards/{rid}", headers=AGENT_HEADERS
        )
        self.assertEqual(r.status_code, 200, r.text)
        snap = self.client.get("/api/snapshot").json()
        self.assertEqual(snap["version"], self.version)

    def test_claim_conflict_409(self) -> None:
        self.login()
        self._seed_stock()
        rid = self.client.post(
            "/api/dividend-rewards",
            headers=AGENT_HEADERS,
            json={"stockId": self.stock_id, "amount": 100},
        ).json()["reward"]["id"]
        r = self.client.post(
            f"/api/dividend-rewards/{rid}/claim",
            headers=AGENT_HEADERS,
            json={"cashId": self.cash_id, "version": 999},
        )
        self.assertEqual(r.status_code, 409)

    def test_claim_missing_404(self) -> None:
        self.login()
        self._seed_stock()
        r = self.client.post(
            "/api/dividend-rewards/dvr-nope/claim",
            headers=AGENT_HEADERS,
            json={"cashId": self.cash_id, "version": self.version},
        )
        self.assertEqual(r.status_code, 404)


if __name__ == "__main__":
    unittest.main()
