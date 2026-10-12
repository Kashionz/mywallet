"""agent 認證與推送的測試：python -m unittest test_agent_auth -v

權限矩陣：

- `/api/agent/*`：只認 agent token；session → 401
- 持倉／交易**寫入**（stocks/cash/targets/trades POST·DELETE/apply）：
  session **或** agent（本機 proxy）— 見 test_writes / test_trades
- 其餘 session 讀取端點（snapshot、trades list…）：只認 session；
  agent token → 401（本檔 `test_agent_token_cannot_reach_session_routes`）

另外釘住：不帶時區的時間要被拒絕、缺 date 的歷史紀錄不補預設值。

用 SQLite 跑，不需要 Postgres。
"""

from __future__ import annotations

from _testenv import with_import_version

import unittest

from _testenv import AGENT_HEADERS as AUTH  # noqa: F401
from _testenv import AGENT_TOKEN as TOKEN
from _testenv import OWNER, forget_google, reset_db, run, use_google

from fastapi.testclient import TestClient  # noqa: E402

from app import db  # noqa: E402
from app.main import app  # noqa: E402
from app.models import HistoryPoint, MarketState, Stock, User  # noqa: E402
from app.schema import SCHEMA_VERSION  # noqa: E402

STATE = {
    "quotes": {"2330": {"price": 1085.0, "name": "台積電", "change": 5.0}},
    "envelope": {
        "fx": {"rates": {"TWD": 1.0, "USD": 32.1}, "source": "online", "updatedAt": 1754000000},
        "fees": {"discount": 0.35, "minFee": 20},
        "connection": {"activeProvider": "fubon", "providers": {}},
        "refreshSeconds": 15,
    },
    "ts": "2026-08-02T13:30:00+08:00",
}


class AgentAuthTest(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)
        self.client.__enter__()  # 觸發 lifespan（建表）
        reset_db()

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)

    # ── 權限矩陣：方向一，agent token 只能打 /api/agent/* ──────────────

    def test_agent_token_is_accepted_on_agent_routes(self) -> None:
        self.assertEqual(self.client.post("/api/agent/heartbeat", headers=AUTH).status_code, 200)

    def test_agent_token_cannot_reach_session_routes(self) -> None:
        """帶著 agent token 打 /api/me 不該拿到任何東西。"""
        self.assertEqual(self.client.get("/api/me", headers=AUTH).status_code, 401)

    # ── 權限矩陣：方向二，session 不能打 /api/agent/* ─────────────────

    def test_session_cannot_reach_agent_routes(self) -> None:
        """先真的登入拿到 cookie，再打 agent 端點 —— 一樣要 401。"""
        use_google(OWNER)
        try:
            self.client.get("/auth/callback", follow_redirects=False)
            self.assertEqual(self.client.get("/api/me").status_code, 200)  # cookie 確實有效

            self.assertEqual(self.client.post("/api/agent/heartbeat").status_code, 401)
            self.assertEqual(self.client.post("/api/agent/state", json=STATE).status_code, 401)
            self.assertEqual(
                self.client.post("/api/agent/history", json={"points": []}).status_code, 401
            )
            self.assertEqual(self.client.get("/api/agent/export").status_code, 401)
            self.assertEqual(self.client.get("/api/agent/portfolio").status_code, 401)
        finally:
            forget_google()

    # ── token 本身 ────────────────────────────────────────────────────

    def test_missing_or_wrong_token_is_rejected(self) -> None:
        for headers in (
            {},
            {"Authorization": "Bearer wrong-token"},
            {"Authorization": TOKEN},  # 沒有 Bearer 前綴
            {"Authorization": "Basic " + TOKEN},
        ):
            with self.subTest(headers=headers):
                r = self.client.post("/api/agent/heartbeat", headers=headers)
                self.assertEqual(r.status_code, 401)

    def test_rejection_does_not_explain_why(self) -> None:
        """三種失敗要給同一句話 —— 差異對攻擊者是資訊，對你不是。"""
        a = self.client.post("/api/agent/heartbeat").json()
        b = self.client.post(
            "/api/agent/heartbeat", headers={"Authorization": "Bearer nope"}
        ).json()
        self.assertEqual(a["detail"], b["detail"])

    # ── bootstrap ─────────────────────────────────────────────────────

    def test_agent_creates_the_user_without_a_browser_login(self) -> None:
        """agent 端點要在使用者第一次用瀏覽器登入之前就能用。"""
        from sqlalchemy import select

        async def emails() -> list[str]:
            async with db.session_factory()() as s:
                return list((await s.execute(select(User.email))).scalars().all())

        self.assertEqual(run(emails()), [])
        self.assertEqual(self.client.post("/api/agent/heartbeat", headers=AUTH).status_code, 200)
        self.assertEqual(run(emails()), ["owner@example.com"])

    def test_repeated_heartbeats_do_not_duplicate_the_user(self) -> None:
        from sqlalchemy import select

        async def count() -> int:
            async with db.session_factory()() as s:
                return len(list((await s.execute(select(User.id))).scalars().all()))

        for _ in range(3):
            self.client.post("/api/agent/heartbeat", headers=AUTH)
        self.assertEqual(run(count()), 1)


class SchemaVersionTest(unittest.TestCase):
    """雲端要回報自己是第幾版，本機才能在落後時提示「請部署」。

    本機那一側（比對與訊息）在 `backend/test_cloud_agent.py`。
    """

    def setUp(self) -> None:
        self.client = TestClient(app)
        self.client.__enter__()
        reset_db()

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)
        forget_google()

    def test_health_reports_it_without_any_credentials(self) -> None:
        """部署完不必登入就能 curl 確認新版本真的上去了。"""
        body = self.client.get("/api/health").json()
        self.assertEqual(body["schemaVersion"], SCHEMA_VERSION)

    def test_heartbeat_reports_it(self) -> None:
        """心跳是本機唯一每 30 秒都會收到的回應，版本協商搭在這裡。"""
        body = self.client.post("/api/agent/heartbeat", headers=AUTH).json()
        self.assertEqual(body["schemaVersion"], SCHEMA_VERSION)

    def test_snapshot_reports_it_for_the_browser(self) -> None:
        self.client.post("/api/agent/heartbeat", headers=AUTH)
        use_google(OWNER)
        self.client.get("/auth/callback", follow_redirects=False)
        self.assertEqual(
            self.client.get("/api/snapshot").json()["schemaVersion"], SCHEMA_VERSION
        )

    def test_every_agent_endpoint_reports_it(self) -> None:
        """**不能只有心跳。**

        App 視窗開著時每一輪都有報價要推，`cloud_agent._run` 就走推送那條
        分支、不發心跳 —— 版本只掛在心跳上的話，最常見的使用情境反而永遠
        學不到雲端版本，漂移偵測等於沒開。這是實地看 `/api/status` 才發現的。
        """
        state = self.client.post(
            "/api/agent/state",
            headers=AUTH,
            json={"quotes": {}, "envelope": {}, "ts": "2026-08-05T10:00:00+00:00"},
        ).json()
        self.assertEqual(state["schemaVersion"], SCHEMA_VERSION)

        pull = self.client.get("/api/agent/portfolio", headers=AUTH).json()
        self.assertEqual(pull["schemaVersion"], SCHEMA_VERSION)

    def test_version_is_an_int_so_comparisons_work(self) -> None:
        """本機是拿 `<` 比的 —— 變成字串的話 "10" < "9" 會靜靜地判錯。"""
        self.assertIsInstance(SCHEMA_VERSION, int)


class AgentStateTest(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)
        self.client.__enter__()
        reset_db()
        self.client.post("/api/agent/heartbeat", headers=AUTH)

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)

    async def _state(self) -> MarketState | None:
        from sqlalchemy import select

        async with db.session_factory()() as s:
            return (await s.execute(select(MarketState))).scalars().first()

    def state(self) -> MarketState | None:
        return run(self._state())

    def test_state_is_stored_wholesale(self) -> None:
        self.assertEqual(self.client.post("/api/agent/state", headers=AUTH, json=STATE).status_code, 200)
        row = self.state()
        assert row is not None
        self.assertEqual(row.quotes["2330"]["price"], 1085.0)
        # envelope 原樣保存，包含雲端自己用不到的 refreshSeconds
        self.assertEqual(row.envelope["refreshSeconds"], 15)
        self.assertEqual(row.envelope["fx"]["source"], "online")

    def test_state_replaces_rather_than_merges(self) -> None:
        """報價是整批推、整批換 —— 舊的代碼不該留下來。"""
        self.client.post("/api/agent/state", headers=AUTH, json=STATE)
        self.client.post(
            "/api/agent/state",
            headers=AUTH,
            json={**STATE, "quotes": {"2454": {"price": 1200.0}}},
        )
        row = self.state()
        assert row is not None
        self.assertNotIn("2330", row.quotes)

    def test_naive_timestamp_is_rejected(self) -> None:
        """不帶時區的字串會被 Postgres 當成 UTC，顯示出來早 8 小時。"""
        r = self.client.post(
            "/api/agent/state", headers=AUTH, json={**STATE, "ts": "2026-08-02T13:30:00"}
        )
        self.assertEqual(r.status_code, 400)
        self.assertIn("時區", r.json()["detail"])

    def test_epoch_seconds_are_accepted(self) -> None:
        """epoch 是絕對時間，沒有時區歧義。"""
        r = self.client.post("/api/agent/state", headers=AUTH, json={**STATE, "ts": 1754105400})
        self.assertEqual(r.status_code, 200)

    def test_heartbeat_does_not_clobber_quotes(self) -> None:
        """心跳只回答『還活著嗎』，不該碰報價。"""
        self.client.post("/api/agent/state", headers=AUTH, json=STATE)
        before = self.state()
        assert before is not None
        seen_before = before.agent_seen_at

        self.client.post("/api/agent/heartbeat", headers=AUTH)
        after = self.state()
        assert after is not None
        self.assertIn("2330", after.quotes)
        self.assertEqual(after.envelope["refreshSeconds"], 15)
        assert seen_before is not None and after.agent_seen_at is not None
        self.assertGreaterEqual(after.agent_seen_at, seen_before)


class AgentPortfolioPullTest(unittest.TestCase):
    """GET /api/agent/portfolio —— 本機 agent 的持倉快取來源。"""

    def setUp(self) -> None:
        self.client = TestClient(app)
        self.client.__enter__()
        reset_db()

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)

    def test_agent_portfolio_export_shape(self) -> None:
        r = self.client.get("/api/agent/portfolio", headers=AUTH)
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertIn("version", body)
        self.assertIn("portfolio", body)
        self.assertIn("trades", body)
        self.assertIsInstance(body["version"], int)
        self.assertIsInstance(body["trades"], list)
        pf = body["portfolio"]
        self.assertIn("stocks", pf)
        self.assertIn("cash", pf)
        self.assertIn("targets", pf)

    def test_portfolio_after_import_includes_holdings_and_empty_trades(self) -> None:
        portfolio = {
            "stocks": [
                {
                    "id": "stk-1",
                    "symbol": "2330",
                    "name": "台積電",
                    "market": "TSE",
                    "dividends": 0,
                    "lots": [
                        {"id": "lot-1", "shares": 100, "cost": 500, "broker": "fubon", "note": ""}
                    ],
                }
            ],
            "cash": [],
            "targets": {"stock": 90, "cash": 10},
        }
        self.assertEqual(
            self.client.post(
                "/api/agent/import", headers=AUTH, json=with_import_version(self.client, {"portfolio": portfolio})
            ).status_code,
            200,
        )
        body = self.client.get("/api/agent/portfolio", headers=AUTH).json()
        self.assertEqual(body["portfolio"]["stocks"][0]["symbol"], "2330")
        self.assertEqual(body["portfolio"]["targets"], {"stock": 90.0, "usStock": 0.0, "crypto": 0.0, "cash": 10.0})
        self.assertEqual(body["trades"], [])
        self.assertGreaterEqual(body["version"], 1)

    def test_session_cannot_get_agent_portfolio(self) -> None:
        self.assertEqual(self.client.get("/api/agent/portfolio").status_code, 401)

    def test_state_never_writes_stock_rows(self) -> None:
        """push_state 只碰 MarketState；夾帶 holdings 也寫不進 stock 表。"""
        dirty = {
            **STATE,
            "stocks": [{"id": "stk-evil", "symbol": "2330", "lots": []}],
            "portfolio": {"stocks": [{"id": "stk-evil"}]},
        }
        self.assertEqual(
            self.client.post("/api/agent/state", headers=AUTH, json=dirty).status_code, 200
        )

        async def count_stocks() -> int:
            from sqlalchemy import func, select

            async with db.session_factory()() as s:
                return int(
                    (await s.execute(select(func.count()).select_from(Stock))).scalar_one()
                )

        self.assertEqual(run(count_stocks()), 0)
        row = run(self._state_row())
        assert row is not None
        self.assertIn("2330", row.quotes)

    async def _state_row(self) -> MarketState | None:
        from sqlalchemy import select

        async with db.session_factory()() as s:
            return (await s.execute(select(MarketState))).scalars().first()


class AgentHistoryTest(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)
        self.client.__enter__()
        reset_db()
        self.client.post("/api/agent/heartbeat", headers=AUTH)

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)

    def push(self, points: list[dict]):
        return self.client.post("/api/agent/history", headers=AUTH, json={"points": points})

    async def _rows(self) -> list[HistoryPoint]:
        from sqlalchemy import select

        async with db.session_factory()() as s:
            return list(
                (await s.execute(select(HistoryPoint).order_by(HistoryPoint.date))).scalars().all()
            )

    def rows(self) -> list[HistoryPoint]:
        return run(self._rows())

    POINT = {
        "date": "2026-08-01",
        "ts": 1754020000,
        "source": "fubon",
        "total": 1234567.89,
        "stockMarketValue": 1000000.0,
        "stockCostValue": 900000.0,
        "cashTwd": 234567.89,
        "unrealized": 100000.0,
        "netUnrealized": 99000.0,
        "dividends": 5000.0,
    }

    def test_fields_are_mapped_to_snake_case_columns(self) -> None:
        self.assertEqual(self.push([self.POINT]).status_code, 200)
        (row,) = self.rows()
        self.assertEqual(float(row.total), 1234567.89)
        self.assertEqual(float(row.stock_market_value), 1000000.0)
        self.assertEqual(float(row.net_unrealized), 99000.0)
        self.assertEqual(row.source, "fubon")

    def test_same_day_is_overwritten_not_duplicated(self) -> None:
        self.push([self.POINT])
        self.push([{**self.POINT, "total": 999.0}])
        rows = self.rows()
        self.assertEqual(len(rows), 1)
        self.assertEqual(float(rows[0].total), 999.0)

    def test_bulk_push_is_idempotent(self) -> None:
        points = [{**self.POINT, "date": f"2026-07-{d:02d}"} for d in range(1, 21)]
        first = self.push(points).json()
        second = self.push(points).json()
        self.assertEqual(first["created"], 20)
        self.assertEqual(second["created"], 0)
        self.assertEqual(second["updated"], 20)
        self.assertEqual(len(self.rows()), 20)

    def test_missing_date_is_rejected_not_defaulted(self) -> None:
        """`or date.today()` 那個看似無害的預設值就是『早上 08:00 前蓋掉前一天』的入口。"""
        r = self.push([{k: v for k, v in self.POINT.items() if k != "date"}])
        self.assertEqual(r.status_code, 400)
        self.assertEqual(self.rows(), [])

    def test_local_date_is_stored_verbatim(self) -> None:
        """本機說是 08/02 就存 08/02，不管容器的 UTC 現在是哪一天。"""
        self.push([{**self.POINT, "date": "2026-08-02", "ts": "2026-08-02T07:30:00+08:00"}])
        (row,) = [r for r in self.rows() if r.date.isoformat() == "2026-08-02"]
        self.assertEqual(row.date.isoformat(), "2026-08-02")


if __name__ == "__main__":
    unittest.main()
