"""雲端交易紀錄：list / preview / record / delete。

形狀對齊本機 `/api/trades` 與 `src/types.ts` 的 `Trade` / `TradesResponse`。
認證走 session；agent token 進不來。
- POST record 必帶 version，衝突 409，成功 bump version 並改持倉
- DELETE 只刪列、不還原持倉、不 bump version
- preview 不寫庫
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

    def test_broker_deals_import_is_separate_and_idempotent(self) -> None:
        deal = {
            "id": "sinopac-test-fill", "broker": "sinopac", "date": "2026-09-29",
            "ts": 1790658000, "side": "buy", "symbol": "2330", "shares": 1000,
            "price": 100.5, "orderLot": "Common",
        }
        self.assertEqual(self.client.get("/api/broker-deals").status_code, 401)
        first = self.client.post("/api/broker-deals/import", headers=AGENT_HEADERS, json={"deals": [deal, deal]})
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(first.json()["added"], 1)
        second = self.client.post("/api/broker-deals/import", headers=AGENT_HEADERS, json={"deals": [deal]})
        self.assertEqual(second.json()["added"], 0)
        self.login()
        self.assertEqual(self.client.get("/api/broker-deals").json()["deals"], [deal])
        self.assertEqual(
            self.client.get("/api/agent/portfolio", headers=AGENT_HEADERS).json()["brokerDeals"],
            [deal],
        )
        self.assertEqual(self.client.get("/api/trades").json()["trades"], [])

    def test_delete_missing_is_404(self) -> None:
        self.login()
        self.assertEqual(self.client.delete("/api/trades/trd-nope").status_code, 404)

    def test_agent_token_list_still_session_only_but_write_ok(self) -> None:
        """GET 仍只認 session；POST/DELETE 接受 agent（本機 proxy）。"""
        self.assertEqual(
            self.client.get("/api/trades", headers=AGENT_HEADERS).status_code, 401
        )
        # 缺列 → 404（已通過 auth），不是 401
        self.assertEqual(
            self.client.delete("/api/trades/trd-x", headers=AGENT_HEADERS).status_code,
            404,
        )
        r = self.client.post(
            "/api/trades",
            headers=AGENT_HEADERS,
            json={
                "version": 1,
                "side": "buy",
                "symbol": "2330",
                "shares": 1,
                "price": 100,
                "date": "2026-08-01",
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["version"], 2)
        self.assertIn("tradeResult", r.json())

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

    # ── Task 3: preview / record + version ─────────────────────────────

    def test_record_buy_requires_version(self) -> None:
        self.login()
        r = self.client.post(
            "/api/trades",
            json={
                "side": "buy",
                "symbol": "2330",
                "shares": 1000,
                "price": 100,
                "date": "2026-08-01",
            },
        )
        self.assertIn(r.status_code, (400, 422))

    def test_record_buy_bumps_version_and_lists(self) -> None:
        self.login()
        ver = self.client.get("/api/snapshot").json()["version"]
        r = self.client.post(
            "/api/trades",
            json={
                "version": ver,
                "side": "buy",
                "symbol": "0050",
                "shares": 1000,
                "price": 100,
                "date": "2026-08-01",
                "name": "元大台灣50",
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["version"], ver + 1)
        self.assertEqual(body["tradeResult"]["trade"]["side"], "buy")
        # lot.cost 是純成交價，手續費不進成本
        stock = next(s for s in body["stocks"] if s["symbol"] == "0050")
        self.assertEqual(stock["lots"][-1]["cost"], 100)
        # 列表也看得到
        listed = self.client.get("/api/trades").json()
        self.assertEqual(listed["summary"]["count"], 1)
        self.assertEqual(listed["trades"][0]["symbol"], "0050")

    def test_record_version_conflict_409(self) -> None:
        self.login()
        r = self.client.post(
            "/api/trades",
            json={
                "version": 999999,
                "side": "buy",
                "symbol": "2330",
                "shares": 1,
                "price": 1,
                "date": "2026-08-01",
            },
        )
        self.assertEqual(r.status_code, 409)
        detail = r.json().get("detail", "")
        self.assertIn("重新整理", detail)

    def test_preview_does_not_write(self) -> None:
        self.login()
        before = self.client.get("/api/trades").json()["summary"]["count"]
        r = self.client.post(
            "/api/trades/preview",
            json={
                "side": "buy",
                "symbol": "2330",
                "shares": 1000,
                "price": 100,
                "date": "2026-08-01",
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["side"], "buy")
        self.assertIn("fee", r.json())
        after = self.client.get("/api/trades").json()["summary"]["count"]
        self.assertEqual(before, after)
        # 持倉也不該被改
        self.assertEqual(self.client.get("/api/snapshot").json()["stocks"], [])

    def test_preview_uses_broker_fee_from_envelope(self) -> None:
        """本機推上來的各券商費率表，雲端試算照交易的券商套；沒選券商用 default。"""
        r = self.client.post(
            "/api/agent/state",
            headers=AGENT_HEADERS,
            json={
                "quotes": {},
                "envelope": {
                    "fees": {
                        "discount": 0.6,
                        "minFee": 20,
                        "default": {"twDiscount": 0.6, "twMinFee": 20},
                        "brokers": {"fubon": {"twDiscount": 0.28, "twMinFee": 1}},
                    }
                },
                "ts": "2026-08-02T13:30:00+08:00",
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.login()
        body = {"side": "buy", "symbol": "2330", "shares": 1000, "price": 100, "date": "2026-08-01"}
        fubon = self.client.post("/api/trades/preview", json={**body, "broker": "富邦"}).json()
        self.assertEqual(fubon["feeBroker"], "fubon")
        self.assertAlmostEqual(fubon["fee"], round(100000 * 0.001425 * 0.28, 2), places=2)
        plain = self.client.post("/api/trades/preview", json=body).json()
        self.assertAlmostEqual(plain["fee"], round(100000 * 0.001425 * 0.6, 2), places=2)

    def test_dca_buy_persists_flag_on_trade_and_lot(self) -> None:
        """定期定額買進：手續費照券商的定期定額費，trade 與新批次都記住 dca。"""
        # 本機推的費率表只寫了富邦有哪些欄位改過；沒寫的（定期定額 1 元）用內建預設
        r = self.client.post(
            "/api/agent/state",
            headers=AGENT_HEADERS,
            json={
                "quotes": {},
                "envelope": {"fees": {"default": {"twDiscount": 0.6, "twMinFee": 20}, "brokers": {"fubon": {}}}},
                "ts": "2026-08-02T13:30:00+08:00",
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.login()
        ver = self.client.get("/api/snapshot").json()["version"]
        r = self.client.post(
            "/api/trades",
            json={
                "version": ver,
                "side": "buy",
                "symbol": "0050",
                "shares": 50,
                "price": 200,
                "date": "2026-08-01",
                "broker": "fubon",
                "dca": True,
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["tradeResult"]["trade"]["fee"], 1.0)
        stock = next(s for s in body["stocks"] if s["symbol"] == "0050")
        self.assertTrue(stock["lots"][-1]["dca"])
        listed = self.client.get("/api/trades").json()
        self.assertTrue(listed["trades"][0]["dca"])

    def test_delete_does_not_revert_holdings(self) -> None:
        """刪紀錄只刪列：持倉股數與 version 都不動。"""
        self.login()
        body = self._record_buy()
        trade_id = body["tradeResult"]["trade"]["id"]
        stock = next(s for s in body["stocks"] if s["symbol"] == "0050")
        shares_before = sum(float(lot["shares"]) for lot in stock["lots"])
        version_after_record = body["version"]

        dr = self.client.delete(f"/api/trades/{trade_id}")
        self.assertEqual(dr.status_code, 200, dr.text)

        snap = self.client.get("/api/snapshot").json()
        stock_after = next(s for s in snap["stocks"] if s["symbol"] == "0050")
        shares_after = sum(float(lot["shares"]) for lot in stock_after["lots"])
        self.assertEqual(shares_before, shares_after)
        self.assertEqual(snap["version"], version_after_record)
        self.assertEqual(self.client.get("/api/trades").json()["trades"], [])

    def test_record_sell_partial_reduces_lot(self) -> None:
        """賣出部分批次 → DB 股數下降、lot/stock 都還在。"""
        self.login()
        buy = self._record_buy(shares=1000, price=100)
        lot_id = buy["tradeResult"]["trade"]["lotId"]
        r = self.client.post(
            "/api/trades",
            json={
                "version": buy["version"],
                "side": "sell",
                "symbol": "0050",
                "shares": 300,
                "price": 110,
                "date": "2026-08-02",
                "lotId": lot_id,
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        tr = body["tradeResult"]
        self.assertEqual(tr["trade"]["side"], "sell")
        self.assertFalse(tr["lotClosed"])
        self.assertFalse(tr["stockRemoved"])
        self.assertIsNotNone(tr["trade"]["realized"])
        stock = next(s for s in body["stocks"] if s["symbol"] == "0050")
        self.assertEqual(len(stock["lots"]), 1)
        self.assertEqual(stock["lots"][0]["id"], lot_id)
        self.assertEqual(stock["lots"][0]["shares"], 700)
        # cost 仍是買進純價
        self.assertEqual(stock["lots"][0]["cost"], 100)
        self.assertEqual(body["version"], buy["version"] + 1)

    def test_record_sell_closes_lot_and_removes_stock(self) -> None:
        """整批賣光 → lotClosed + stockRemoved，snapshot 不再有該檔。"""
        self.login()
        buy = self._record_buy(shares=500, price=50)
        lot_id = buy["tradeResult"]["trade"]["lotId"]
        r = self.client.post(
            "/api/trades",
            json={
                "version": buy["version"],
                "side": "sell",
                "symbol": "0050",
                "shares": 500,
                "price": 60,
                "date": "2026-08-02",
                "lotId": lot_id,
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        tr = body["tradeResult"]
        self.assertTrue(tr["lotClosed"])
        self.assertTrue(tr["stockRemoved"])
        self.assertEqual(tr["lostDividends"], 0)
        self.assertFalse(any(s["symbol"] == "0050" for s in body["stocks"]))
        # 列表仍有買賣兩筆
        listed = self.client.get("/api/trades").json()
        self.assertEqual(listed["summary"]["count"], 2)
        self.assertEqual(listed["summary"]["sells"], 1)

    def test_record_stale_version_after_bump_is_409(self) -> None:
        """用 bump 前的 version 再送一次 → 409。"""
        self.login()
        ver = self.client.get("/api/snapshot").json()["version"]
        first = self.client.post(
            "/api/trades",
            json={
                "version": ver,
                "side": "buy",
                "symbol": "0050",
                "shares": 1000,
                "price": 100,
                "date": "2026-08-01",
                "name": "元大台灣50",
            },
        )
        self.assertEqual(first.status_code, 200, first.text)
        second = self.client.post(
            "/api/trades",
            json={
                "version": ver,  # 過期
                "side": "buy",
                "symbol": "2330",
                "shares": 100,
                "price": 500,
                "date": "2026-08-01",
            },
        )
        self.assertEqual(second.status_code, 409)
        self.assertIn("重新整理", second.json().get("detail", ""))
        # 第一筆持倉仍在，第二筆沒寫進去
        snap = self.client.get("/api/snapshot").json()
        symbols = {s["symbol"] for s in snap["stocks"]}
        self.assertEqual(symbols, {"0050"})
        self.assertEqual(snap["version"], ver + 1)

    def _record_buy(
        self,
        *,
        symbol: str = "0050",
        shares: float = 1000,
        price: float = 100,
        name: str = "元大台灣50",
        date: str = "2026-08-01",
    ) -> dict:
        ver = self.client.get("/api/snapshot").json()["version"]
        r = self.client.post(
            "/api/trades",
            json={
                "version": ver,
                "side": "buy",
                "symbol": symbol,
                "shares": shares,
                "price": price,
                "date": date,
                "name": name,
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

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
