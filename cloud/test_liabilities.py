"""雲端負債與還款：list / preview / record / delete。

形狀對齊本機 `/api/liabilities`、`/api/repayments` 與 `src/types.ts`。
"""

from __future__ import annotations

import unittest
from datetime import date, datetime, timezone
from unittest.mock import patch

from _testenv import AGENT_HEADERS, OWNER, forget_google, reset_db, run, use_google

from fastapi.testclient import TestClient  # noqa: E402

from app import db  # noqa: E402
from app import snapshot as snapshot_api  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Liability, Repayment, User  # noqa: E402


class LiabilitiesEndpointTest(unittest.TestCase):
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

    def ver(self) -> int:
        return int(self.client.get("/api/snapshot").json()["version"])

    def seed_cash(self, amount: float = 100000.0, currency: str = "TWD") -> str:
        r = self.client.post(
            "/api/cash",
            json={
                "version": self.ver(),
                "institution": "台銀",
                "currency": currency,
                "amount": amount,
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()["cash"][0]["id"]

    def _card(
        self,
        *,
        cash_id: str = "",
        balance: float = 8000.0,
        due_day: int = 15,
        currency: str = "TWD",
        institution: str = "國泰卡",
    ) -> dict:
        return {
            "version": self.ver(),
            "kind": "card",
            "institution": institution,
            "currency": currency,
            "balance": balance,
            "rate": 0,
            "monthlyPayment": 0,
            "dueDay": due_day,
            "cashId": cash_id,
            "note": "",
        }

    def test_list_requires_login(self) -> None:
        self.assertEqual(self.client.get("/api/liabilities").status_code, 401)

    def test_enabling_due_day_does_not_backdate_old_repayment(self) -> None:
        self.login()
        cash_id = self.seed_cash()
        created = self.client.post("/api/liabilities", json=self._card(cash_id=cash_id, due_day=0)).json()
        card = created["liabilities"][0]
        repaid = self.client.post("/api/repayments", json={"version": self.ver(), "liabilityId": card["id"], "cashId": cash_id, "amount": 100, "date": "2026-08-05"})
        self.assertEqual(repaid.status_code, 200)
        card = repaid.json()["liabilities"][0]
        now = datetime(2026, 10, 6, 4, tzinfo=timezone.utc)
        with patch("app.liability_store.datetime", wraps=datetime) as store_clock, patch("app.snapshot.datetime", wraps=datetime) as snapshot_clock:
            store_clock.now.return_value = now
            snapshot_clock.now.return_value = now
            response = self.client.put(f"/api/liabilities/{card['id']}", json={**card, "dueDay": 7, "version": self.ver()})
        self.assertEqual(response.status_code, 200, response.text)
        updated = response.json()["liabilities"][0]
        self.assertEqual(updated["dueAckDate"], "2026-09-07")
        self.assertEqual(updated["due"]["nextDueDate"], "2026-10-07")
        self.assertEqual(updated["balance"], card["balance"])

    def test_list_empty(self) -> None:
        self.login()
        body = self.client.get("/api/liabilities").json()
        self.assertEqual(body["repayments"], [])
        self.assertEqual(body["summary"]["count"], 0)

    def test_create_liability_bumps_version(self) -> None:
        self.login()
        cash_id = self.seed_cash()
        before = self.ver()
        r = self.client.post("/api/liabilities", json=self._card(cash_id=cash_id))
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["version"], before + 1)
        self.assertEqual(len(body["liabilities"]), 1)
        self.assertEqual(body["liabilities"][0]["institution"], "國泰卡")
        self.assertIn("due", body["liabilities"][0])

    def test_create_liability_requires_version(self) -> None:
        self.login()
        r = self.client.post(
            "/api/liabilities",
            json={
                "kind": "card",
                "institution": "卡",
                "currency": "TWD",
                "balance": 100,
            },
        )
        self.assertIn(r.status_code, (400, 422))

    def test_create_liability_stale_version_conflicts(self) -> None:
        self.login()
        r = self.client.post(
            "/api/liabilities",
            json={**self._card(), "version": 999999},
        )
        self.assertEqual(r.status_code, 409)
        self.assertIn("重新整理", r.json().get("detail", ""))

    def test_liability_with_mismatched_cash_currency_rejected(self) -> None:
        self.login()
        cash_id = self.seed_cash(currency="JPY")
        r = self.client.post(
            "/api/liabilities",
            json=self._card(cash_id=cash_id, currency="TWD"),
        )
        self.assertEqual(r.status_code, 400, r.text)

    def test_record_repayment_moves_cash_and_balance(self) -> None:
        self.login()
        cash_id = self.seed_cash(amount=50000)
        lid = self.client.post(
            "/api/liabilities", json=self._card(cash_id=cash_id, balance=8000)
        ).json()["liabilities"][0]["id"]
        ver = self.ver()
        r = self.client.post(
            "/api/repayments",
            json={
                "version": ver,
                "liabilityId": lid,
                "cashId": cash_id,
                "amount": 3000,
                "interest": 200,
                "date": "2026-08-15",
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["version"], ver + 1)
        lia = next(x for x in body["liabilities"] if x["id"] == lid)
        self.assertEqual(lia["balance"], 5200)  # 8000 - (3000-200)
        cash = next(c for c in body["cash"] if c["id"] == cash_id)
        self.assertEqual(cash["amount"], 47000)
        listed = self.client.get("/api/liabilities").json()
        self.assertEqual(listed["summary"]["count"], 1)
        self.assertEqual(listed["repayments"][0]["principal"], 2800)

    def test_record_repayment_over_balance_rejected(self) -> None:
        self.login()
        cash_id = self.seed_cash()
        lid = self.client.post(
            "/api/liabilities", json=self._card(cash_id=cash_id, balance=100)
        ).json()["liabilities"][0]["id"]
        r = self.client.post(
            "/api/repayments",
            json={
                "version": self.ver(),
                "liabilityId": lid,
                "cashId": cash_id,
                "amount": 500,
                "date": "2026-08-15",
            },
        )
        self.assertEqual(r.status_code, 400, r.text)

    def test_update_repayment_reverses_then_applies(self) -> None:
        self.login()
        cash_id = self.seed_cash(amount=100000)
        lid = self.client.post(
            "/api/liabilities", json=self._card(cash_id=cash_id, balance=10000)
        ).json()["liabilities"][0]["id"]
        first = self.client.post(
            "/api/repayments",
            json={
                "version": self.ver(),
                "liabilityId": lid,
                "cashId": cash_id,
                "amount": 2000,
                "interest": 0,
                "date": "2026-08-01",
            },
        ).json()
        rid = first["repaymentResult"]["repayment"]["id"]
        r = self.client.put(
            f"/api/repayments/{rid}",
            json={
                "version": self.ver(),
                "liabilityId": lid,
                "cashId": cash_id,
                "amount": 3000,
                "interest": 0,
                "date": "2026-08-01",
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        lia = next(x for x in body["liabilities"] if x["id"] == lid)
        self.assertEqual(lia["balance"], 7000)  # 10000 - 3000
        cash = next(c for c in body["cash"] if c["id"] == cash_id)
        self.assertEqual(cash["amount"], 97000)

    def test_delete_repayment_restores_nothing(self) -> None:
        self.login()
        cash_id = self.seed_cash(amount=100000)
        lid = self.client.post(
            "/api/liabilities", json=self._card(cash_id=cash_id, balance=10000)
        ).json()["liabilities"][0]["id"]
        first = self.client.post(
            "/api/repayments",
            json={
                "version": self.ver(),
                "liabilityId": lid,
                "cashId": cash_id,
                "amount": 2000,
                "date": "2026-08-01",
            },
        ).json()
        rid = first["repaymentResult"]["repayment"]["id"]
        bal_after = next(x for x in first["liabilities"] if x["id"] == lid)["balance"]
        cash_after = next(c for c in first["cash"] if c["id"] == cash_id)["amount"]

        r = self.client.delete(f"/api/repayments/{rid}")
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json(), {"ok": True, "removed": rid})

        snap = self.client.get("/api/snapshot").json()
        self.assertEqual(
            next(x for x in snap["liabilities"] if x["id"] == lid)["balance"], bal_after
        )
        self.assertEqual(
            next(c for c in snap["cash"] if c["id"] == cash_id)["amount"], cash_after
        )
        self.assertEqual(self.client.get("/api/liabilities").json()["repayments"], [])

    def test_delete_liability_keeps_repayments(self) -> None:
        self.login()
        cash_id = self.seed_cash()
        lid = self.client.post(
            "/api/liabilities", json=self._card(cash_id=cash_id, balance=5000)
        ).json()["liabilities"][0]["id"]
        self.client.post(
            "/api/repayments",
            json={
                "version": self.ver(),
                "liabilityId": lid,
                "cashId": cash_id,
                "amount": 1000,
                "date": "2026-08-01",
            },
        )
        r = self.client.request(
            "DELETE",
            f"/api/liabilities/{lid}",
            json={"version": self.ver()},
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["liabilities"], [])
        listed = self.client.get("/api/liabilities").json()
        self.assertEqual(listed["summary"]["count"], 1)
        self.assertEqual(listed["repayments"][0]["liabilityName"], "國泰卡")

    def test_snapshot_exposes_net_worth_and_due(self) -> None:
        self.login()
        cash_id = self.seed_cash(amount=20000)
        self.client.post(
            "/api/liabilities",
            json=self._card(cash_id=cash_id, balance=5000, due_day=15),
        )
        snap = self.client.get("/api/snapshot").json()
        self.assertEqual(
            snap["totals"]["netWorth"],
            snap["totals"]["total"] - snap["totals"]["liabilities"],
        )
        self.assertEqual(snap["totals"]["liabilities"], 5000)
        self.assertTrue(snap["liabilities"][0]["due"]["tracked"])

    def test_due_pending_when_due_day_passed(self) -> None:
        """dueDay=1 且今天 > 1 號、沒還款 → pending。"""
        self.login()
        cash_id = self.seed_cash()
        self.client.post(
            "/api/liabilities",
            json=self._card(cash_id=cash_id, balance=3000, due_day=1),
        )
        snap = self.client.get("/api/snapshot").json()
        due = snap["liabilities"][0]["due"]
        self.assertTrue(due["tracked"])
        # 測試日若剛好是 1 號且尚未過繳款日，pending 可能 false；其餘日子應 pending
        today = date.today()
        if today.day > 1:
            self.assertTrue(due["pending"])

    def test_due_uses_taipei_date_not_utc(self) -> None:
        """台北 10/10 03:00（UTC 還是 10/09）：10 號繳款的貸款今天就該待繳。

        用 UTC 的日期算的話本期還是 09/10（已繳），瀏覽器版要到早上 8 點才提醒，
        而且跟桌面版（本機日期）講的不一樣。
        """
        self.login()
        cash_id = self.seed_cash()
        body = {
            "version": self.ver(),
            "kind": "loan",
            "institution": "學貸",
            "currency": "TWD",
            "balance": 10000,
            "rate": 0,
            "monthlyPayment": 1500,
            "dueDay": 10,
            "cashId": cash_id,
            "note": "",
        }
        lid = self.client.post("/api/liabilities", json=body).json()["liabilities"][0]["id"]
        r = self.client.post(
            "/api/repayments",
            json={"version": self.ver(), "liabilityId": lid, "cashId": cash_id, "amount": 1500, "date": "2026-09-10"},
        )
        self.assertEqual(r.status_code, 200, r.text)

        async def build():
            from sqlalchemy import select

            async with db.session_factory()() as s:
                uid = (await s.execute(select(User.id))).scalars().first()
                return await snapshot_api.build(s, uid, now=datetime(2026, 10, 9, 19, 0, tzinfo=timezone.utc))

        snap = run(build())
        due = next(x for x in snap["liabilities"] if x["id"] == lid)["due"]
        self.assertEqual(due["dueDate"], "2026-10-10")
        self.assertTrue(due["pending"])

    def test_loan_repayment_keeps_term(self) -> None:
        """剩餘期數是使用者維護的欄位，記還款不改它。"""
        self.login()
        cash_id = self.seed_cash()
        body = {
            "version": self.ver(),
            "kind": "loan",
            "institution": "學貸",
            "currency": "TWD",
            "balance": 10000,
            "rate": 0,
            "monthlyPayment": 1500,
            "termMonths": 7,
            "dueDay": 10,
            "cashId": cash_id,
            "note": "",
        }
        lid = self.client.post("/api/liabilities", json=body).json()["liabilities"][0]["id"]
        r = self.client.post(
            "/api/repayments",
            json={"version": self.ver(), "liabilityId": lid, "cashId": cash_id, "amount": 1500, "date": "2026-09-10"},
        )
        self.assertEqual(r.status_code, 200, r.text)
        lia = next(x for x in r.json()["liabilities"] if x["id"] == lid)
        self.assertEqual(lia["termMonths"], 7)

    def test_agent_token_can_write(self) -> None:
        r = self.client.post(
            "/api/liabilities",
            headers=AGENT_HEADERS,
            json={
                "version": 1,
                "kind": "loan",
                "institution": "房貸",
                "currency": "TWD",
                "balance": 1000000,
                "dueDay": 10,
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["version"], 2)


if __name__ == "__main__":
    unittest.main()
