"""雲端交易紀錄：list / delete（Task 2，尚無 record / preview）。

形狀對齊本機 `/api/trades` 與 `src/types.ts` 的 `Trade` / `TradesResponse`。
認證走 session；agent token 進不來。刪除只刪列、不還原持倉、不 bump version。
"""

from __future__ import annotations

import unittest
from datetime import date, datetime, timezone

from _testenv import AGENT_HEADERS, OWNER, forget_google, reset_db, run, use_google

from fastapi.testclient import TestClient  # noqa: E402

from app import db  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Trade, User  # noqa: E402


class TradesEndpointTest(unittest.TestCase):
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

    def test_list_trades_requires_login(self) -> None:
        self.assertEqual(self.client.get("/api/trades").status_code, 401)

    def test_list_trades_empty(self) -> None:
        self.login()
        body = self.client.get("/api/trades").json()
        self.assertEqual(body["trades"], [])
        self.assertEqual(body["summary"]["count"], 0)

    def test_delete_missing_is_404(self) -> None:
        self.login()
        self.assertEqual(self.client.delete("/api/trades/trd-nope").status_code, 404)

    def test_agent_token_cannot_list_or_delete(self) -> None:
        """權限矩陣：agent token 只能打 /api/agent/*。"""
        self.assertEqual(
            self.client.get("/api/trades", headers=AGENT_HEADERS).status_code, 401
        )
        self.assertEqual(
            self.client.delete("/api/trades/trd-x", headers=AGENT_HEADERS).status_code,
            401,
        )

    def test_list_returns_seeded_row_as_camel_case(self) -> None:
        self.login()
        uid = run(self._user_id())
        run(self._seed_trade(uid))

        body = self.client.get("/api/trades").json()
        self.assertEqual(body["summary"]["count"], 1)
        self.assertEqual(body["summary"]["buys"], 1)
        row = body["trades"][0]
        self.assertEqual(row["id"], "trd-seed1")
        self.assertEqual(row["side"], "buy")
        self.assertEqual(row["symbol"], "2330")
        self.assertEqual(row["date"], "2026-08-01")
        self.assertEqual(row["stockId"], "stk-1")
        self.assertEqual(row["lotId"], "lot-1")
        self.assertIsInstance(row["ts"], int)
        self.assertEqual(row["ts"], 1754000000)
        self.assertIsNone(row["costBasis"])
        self.assertIsNone(row["realized"])
        # 沒有 Decimal 漏出去
        self.assertIsInstance(row["shares"], float)
        self.assertIsInstance(row["price"], float)

    def test_delete_removes_row_only(self) -> None:
        self.login()
        uid = run(self._user_id())
        run(self._seed_trade(uid))

        r = self.client.delete("/api/trades/trd-seed1")
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json(), {"ok": True, "removed": "trd-seed1"})
        self.assertEqual(self.client.get("/api/trades").json()["trades"], [])
        # 列真的從 DB 消失
        self.assertIsNone(run(self._get_trade("trd-seed1")))

    def test_symbol_filter(self) -> None:
        self.login()
        uid = run(self._user_id())
        run(self._seed_trade(uid, trade_id="trd-a", symbol="2330"))
        run(
            self._seed_trade(
                uid, trade_id="trd-b", symbol="0050", ts=1754000100
            )
        )
        body = self.client.get("/api/trades?symbol=0050").json()
        self.assertEqual([t["id"] for t in body["trades"]], ["trd-b"])
        self.assertEqual(body["summary"]["count"], 1)

    async def _user_id(self) -> int:
        async with db.session_factory()() as s:
            from sqlalchemy import select

            return (await s.execute(select(User.id))).scalars().one()

    async def _get_trade(self, trade_id: str) -> Trade | None:
        async with db.session_factory()() as s:
            return await s.get(Trade, trade_id)

    async def _seed_trade(
        self,
        user_id: int,
        *,
        trade_id: str = "trd-seed1",
        symbol: str = "2330",
        ts: int = 1754000000,
    ) -> None:
        async with db.session_factory()() as s:
            s.add(
                Trade(
                    id=trade_id,
                    user_id=user_id,
                    ts=datetime.fromtimestamp(ts, tz=timezone.utc),
                    date=date(2026, 8, 1),
                    side="buy",
                    symbol=symbol,
                    name="台積電" if symbol == "2330" else symbol,
                    shares=1000,
                    price=100.0,
                    amount=100000.0,
                    fee=49.88,
                    tax=0.0,
                    net=100049.88,
                    broker="fubon",
                    note="",
                    stock_id="stk-1",
                    lot_id="lot-1",
                    cost_basis=None,
                    realized=None,
                )
            )
            await s.commit()


if __name__ == "__main__":
    unittest.main()
