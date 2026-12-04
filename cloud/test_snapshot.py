"""雲端 snapshot 的測試：python -m unittest test_snapshot -v

這支測試真正在驗的**不是** `compute()` —— 那是本機與雲端共用的同一份檔案，
不可能分岔。要驗的是**雲端從資料庫組出來的 data dict 跟本機 `portfolio.load()`
是不是同一個形狀**，那才是這一層唯一會出錯的地方。已知的三個裂縫：

- `Numeric(18,4)` 讀回來的型別（Postgres 是 `Decimal`，SQLite 退成 `float`）
- 資料表是 snake_case，`compute()` 吃的是本機 JSON 的 camelCase
- `lots` 的排序（`models.py` 是 `order_by="Lot.id"`，本機是 JSON 陣列原順序）

fixture 走的是**真正的遷移路徑**（`POST /api/agent/import`），不是另外造一份
資料 —— 否則測到的就不是實際會發生的事。

另外釘住一個本機測不到、只會在部署那一刻炸的東西：共用模組的 import
白名單。容器裡只有 `portfolio` / `fees` / `brokers` / `trade_logic` / `fx_logic` /
`liability_logic` / `ai_analysis`，本機 `sys.path` 卻什麼都找得到。
"""

from __future__ import annotations

from _testenv import with_import_version

import ast
import json
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

from _testenv import AGENT_HEADERS as AUTH
from _testenv import OWNER, forget_google, reset_db, run, use_google

from fastapi.testclient import TestClient  # noqa: E402

import fees  # noqa: E402
import portfolio  # noqa: E402  ← 共用模組，_testenv 已把 backend/ 加進 sys.path

from app import db  # noqa: E402
from app import snapshot as snapshot_api  # noqa: E402
from app.main import app  # noqa: E402

REPO = Path(__file__).resolve().parent.parent
EXAMPLE = json.loads((REPO / "backend" / "data" / "portfolio.example.json").read_text("utf-8"))

QUOTES = {
    "2330": {"price": 1085.0, "name": "台積電", "change": 5.0, "prevClose": 1080.0},
}
RATES = {"TWD": 1.0, "JPY": 0.21, "USD": 32.1}
ENVELOPE = {
    "fx": {"rates": RATES, "source": "online", "updatedAt": 1754000000},
    "fees": {"discount": 0.35, "minFee": 20},
    "connection": {
        "provider": "auto",
        "activeProvider": "fubon",
        "providers": {},
        "logged_in": True,
        "message": "富邦已連線",
    },
    "refreshSeconds": 15,
}


def find_decimals(node, path="") -> list[str]:
    """回傳所有 Decimal 出現的位置。空的才算通過。"""
    hits: list[str] = []
    if isinstance(node, Decimal):
        hits.append(path or "<root>")
    elif isinstance(node, dict):
        for k, v in node.items():
            hits += find_decimals(v, f"{path}.{k}")
    elif isinstance(node, list):
        for i, v in enumerate(node):
            hits += find_decimals(v, f"{path}[{i}]")
    return hits


class SharedModuleTest(unittest.TestCase):
    """容器裡只有明列的共用檔案，本機卻什麼都找得到 —— 這道斷言補上那個缺口。"""

    # 共用模組在容器裡能用到的東西：標準函式庫 + 彼此
    ALLOWED = {
        "copy", "json", "math", "os", "re", "shutil", "threading", "time", "uuid", "pathlib", "typing",
        "datetime", "calendar", "__future__", "brokers", "fees", "trade_logic",
        "fx_logic", "liability_logic", "dividend_logic", "expense_logic", "income_logic",
        "recurring_expense_logic", "remote_sync_contract",
    }

    def test_portfolio_imports_nothing_outside_the_container(self) -> None:
        source = (REPO / "backend" / "portfolio.py").read_text("utf-8")
        found = set()
        for node in ast.walk(ast.parse(source)):
            if isinstance(node, ast.Import):
                found |= {a.name.split(".")[0] for a in node.names}
            elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
                found.add(node.module.split(".")[0])

        extra = found - self.ALLOWED
        self.assertEqual(
            extra,
            set(),
            f"portfolio.py 多了 {sorted(extra)} —— 這在本機會全綠，但容器裡沒有這些模組，"
            "會在啟動時炸。要嘛把它拿掉，要嘛把那個檔案也加進 Dockerfile 的 COPY 與這份白名單。",
        )

    def test_shared_modules_are_self_contained(self) -> None:
        for name in ("fees", "brokers", "trade_logic", "fx_logic", "liability_logic", "dividend_logic", "expense_logic", "income_logic", "recurring_expense_logic", "ai_analysis", "remote_sync_contract", "profile_logic"):
            source = (REPO / "backend" / f"{name}.py").read_text("utf-8")
            found = set()
            for node in ast.walk(ast.parse(source)):
                if isinstance(node, ast.Import):
                    found |= {a.name.split(".")[0] for a in node.names}
                elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
                    found.add(node.module.split(".")[0])
            allowed = self.ALLOWED | ({"urllib"} if name == "ai_analysis" else set())
            self.assertEqual(found - allowed, set(), name)


class SnapshotShapeTest(unittest.TestCase):
    def test_today_profit_uses_taipei_trade_date_and_remaining_lot(self) -> None:
        self.login()
        before = self.client.get("/api/snapshot").json()
        old = next(s for s in before["stocks"] if s["symbol"] == "2330")
        response = self.client.post("/api/trades", json={
            "version": before["version"], "side": "buy", "symbol": "2330",
            "shares": 10, "price": 1090, "date": "2026-08-03",
        })
        self.assertEqual(response.status_code, 200, response.text)

        async def at(instant):
            from sqlalchemy import select
            from app.models import User
            async with db.session_factory()() as session:
                uid = (await session.execute(select(User.id))).scalars().first()
                return await snapshot_api.build(session, uid, now=instant)

        # UTC 仍是 8/2，但台北已到 8/3，今日買進用成本而非昨收。
        today = run(at(datetime(2026, 8, 2, 16, 30, tzinfo=timezone.utc)))
        stock = next(s for s in today["stocks"] if s["symbol"] == "2330")
        self.assertEqual(stock["dayPl"], old["shares"] * 5 - 50)
        tomorrow = run(at(datetime(2026, 8, 3, 16, 30, tzinfo=timezone.utc)))
        stock = next(s for s in tomorrow["stocks"] if s["symbol"] == "2330")
        self.assertEqual(stock["dayPl"], (old["shares"] + 10) * 5)

    def setUp(self) -> None:
        self.client = TestClient(app)
        self.client.__enter__()
        reset_db()
        # fixture 走真正的遷移路徑
        r = self.client.post(
            "/api/agent/import",
            headers=AUTH,
            json=with_import_version(self.client, {"portfolio": {**EXAMPLE, "targets": {"stock": 80, "cash": 20}}}),
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.client.post(
            "/api/agent/state",
            headers=AUTH,
            json={"quotes": QUOTES, "envelope": ENVELOPE, "ts": "2026-08-02T13:30:00+08:00"},
        )

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)
        forget_google()

    def login(self) -> None:
        use_google(OWNER)
        self.client.get("/auth/callback", follow_redirects=False)

    async def _data(self):
        async with db.session_factory()() as s:
            from sqlalchemy import select

            from app.models import User

            uid = (await s.execute(select(User.id))).scalars().first()
            return await snapshot_api.load_data(s, uid)

    # ── 核心：兩邊算出來的東西要一樣 ──────────────────────────────────

    def test_cloud_matches_local_compute(self) -> None:
        """同一份資料、同一組報價 → 逐欄相同。

        本機那側直接用 portfolio.compute()，也就是實際跑在使用者機器上的路徑。
        """
        cloud_data = run(self._data())
        local = portfolio.compute(EXAMPLE, QUOTES, RATES, fee_table=fees.table({"twDiscount": 0.35, "twMinFee": 20}))
        cloud = portfolio.compute(cloud_data, QUOTES, RATES, fee_table=fees.table({"twDiscount": 0.35, "twMinFee": 20}))

        self.assertEqual(cloud["totals"], local["totals"])
        self.assertEqual(
            [s["symbol"] for s in cloud["stocks"]], [s["symbol"] for s in local["stocks"]]
        )
        for a, b in zip(cloud["stocks"], local["stocks"]):
            self.assertEqual(a["shares"], b["shares"], a["symbol"])
            self.assertEqual(a["costValue"], b["costValue"], a["symbol"])
            self.assertEqual(a["marketValue"], b["marketValue"], a["symbol"])
            self.assertEqual([lot["id"] for lot in a["lots"]], [lot["id"] for lot in b["lots"]])
        self.assertEqual(cloud["cash"], local["cash"])

    def test_no_decimal_survives_the_data_dict(self) -> None:
        """Postgres 的 Numeric 回 Decimal，SQLite 回 float。

        SQLite 的測試抓不到型別差異，所以這裡驗的是「我們有沒有明確轉掉」，
        而不是「這次剛好是什麼型別」。
        """
        hits = find_decimals(run(self._data()))
        self.assertEqual(hits, [], f"data dict 裡還有 Decimal：{hits}")

    def test_lot_order_is_preserved(self) -> None:
        """models.py 是 order_by='Lot.id'，本機是 JSON 陣列原順序 —— 會不一樣。"""
        cloud_data = run(self._data())
        for cloud_stock, local_stock in zip(cloud_data["stocks"], EXAMPLE["stocks"]):
            self.assertEqual(
                [lot["id"] for lot in cloud_stock["lots"]],
                [lot["id"] for lot in local_stock["lots"]],
                cloud_stock["symbol"],
            )

    def test_stock_order_is_preserved(self) -> None:
        cloud_data = run(self._data())
        self.assertEqual(
            [s["id"] for s in cloud_data["stocks"]], [s["id"] for s in EXAMPLE["stocks"]]
        )

    # ── 端點 ──────────────────────────────────────────────────────────

    def test_snapshot_requires_login(self) -> None:
        self.assertEqual(self.client.get("/api/snapshot").status_code, 401)
        self.assertEqual(self.client.get("/api/history").status_code, 401)
        self.assertEqual(self.client.get("/api/brokers").status_code, 401)

    def test_agent_token_cannot_read_the_snapshot(self) -> None:
        """權限矩陣：agent token 只能打 /api/agent/*。"""
        self.assertEqual(self.client.get("/api/snapshot", headers=AUTH).status_code, 401)

    def test_snapshot_has_the_same_shape_as_local(self) -> None:
        self.login()
        body = self.client.get("/api/snapshot").json()

        # 本機 _snapshot() 疊上去的四個區塊，一個都不能少
        for key in ("fx", "fees", "connection", "refreshSeconds"):
            self.assertIn(key, body, key)
        # compute() 產出的主要區塊
        for key in ("stocks", "cash", "totals", "allocation", "rebalance", "brokerAllocation"):
            self.assertIn(key, body, key)
        # 雲端才有的三個
        for key in ("version", "freshness", "capabilities"):
            self.assertIn(key, body, key)

        self.assertEqual(body["refreshSeconds"], 15)
        self.assertEqual(body["fx"]["source"], "online")
        self.assertEqual(body["fees"]["discount"], 0.35)
        self.assertFalse(body["capabilities"]["brokerActions"])
        self.assertTrue(body["capabilities"]["edit"])

    def test_snapshot_carries_rebalance_holdings(self) -> None:
        """逐檔再平衡建議是 compute() 算的，雲端要原樣帶出、跟本機一致。

        fixture：2330 3,000 股 × 1,085 = 3,255,000；現金 100,000 + 50,000 JPY × 0.21
        = 110,500；目標 80/20 → 台股減碼 562,600 → 562,600 / 1,085 = 518.5 → 518 股。
        """
        self.login()
        reb = self.client.get("/api/snapshot").json()["rebalance"]
        self.assertEqual(
            reb["holdings"],
            [
                {
                    "stockId": "stk-2330",
                    "symbol": "2330",
                    "name": "台積電",
                    "category": "stock",
                    "currency": "TWD",
                    "action": "reduce",
                    "shares": 518,
                    "price": 1085.0,
                    "amount": 562030.0,
                    "hasLivePrice": True,
                }
            ],
        )
        local = portfolio.compute(
            {**EXAMPLE, "targets": {"stock": 80, "cash": 20}},
            QUOTES,
            RATES,
            fee_table=fees.table({"twDiscount": 0.35, "twMinFee": 20}),
        )
        self.assertEqual(reb, local["rebalance"])

    def test_envelope_passes_through_unknown_keys(self) -> None:
        """本機哪天在 _snapshot() 多疊一個 key，雲端要自動就有。"""
        self.client.post(
            "/api/agent/state",
            headers=AUTH,
            json={
                "quotes": QUOTES,
                "envelope": {**ENVELOPE, "somethingNew": {"a": 1}},
                "ts": "2026-08-02T13:30:00+08:00",
            },
        )
        self.login()
        self.assertEqual(self.client.get("/api/snapshot").json()["somethingNew"], {"a": 1})

    def test_sparklines_ride_the_envelope(self) -> None:
        """個股 7 日走勢點只有本機記得住（price_history.py），跟著 envelope 搬。"""
        lines = {"2330": [1070.0, 1080.0, 1085.0]}
        self.client.post(
            "/api/agent/state",
            headers=AUTH,
            json={
                "quotes": QUOTES,
                "envelope": {**ENVELOPE, "sparklines": lines},
                "ts": "2026-08-02T13:30:00+08:00",
            },
        )
        self.login()
        self.assertEqual(self.client.get("/api/snapshot").json()["sparklines"], lines)

    def test_sparklines_default_to_empty_for_an_old_agent(self) -> None:
        """舊版本機不推 sparklines —— 形狀仍完整，空的就是「不畫線」。"""
        self.login()
        self.assertEqual(self.client.get("/api/snapshot").json()["sparklines"], {})

    def test_brokers_uses_the_shared_module(self) -> None:
        self.login()
        rows = self.client.get("/api/brokers").json()["suggestions"]
        codes = [r["code"] for r in rows]
        self.assertIn("fubon", codes)
        self.assertTrue(next(r for r in rows if r["code"] == "fubon")["hasApi"])
        self.assertTrue(next(r for r in rows if r["code"] == "sinopac")["hasApi"])
        self.assertFalse(next(r for r in rows if r["code"] == "cathay")["hasApi"])

    def test_works_before_the_agent_has_ever_pushed(self) -> None:
        """market_state 還是空的時候也要回得出完整形狀，不能讓前端炸在 undefined。"""
        reset_db()
        self.client.post(
            "/api/agent/import", headers=AUTH, json=with_import_version(self.client, {"portfolio": EXAMPLE})
        )
        self.login()
        body = self.client.get("/api/snapshot").json()
        self.assertEqual(body["freshness"]["basis"], "cost")
        self.assertEqual(body["freshness"]["agent"], "offline")
        self.assertIn("fx", body)
        self.assertEqual(body["sparklines"], {})
        self.assertGreater(body["totals"]["stockCostValue"], 0)


class HistoryEndpointTest(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)
        self.client.__enter__()
        reset_db()
        self.client.post("/api/agent/heartbeat", headers=AUTH)
        self.client.post(
            "/api/agent/history",
            headers=AUTH,
            json={
                "points": [
                    {"date": "2026-07-30", "ts": 1753800000, "source": "fubon", "total": 1000000},
                    {"date": "2026-07-31", "ts": 1753890000, "source": "fubon", "total": 1050000},
                    {"date": "2026-08-01", "ts": 1753980000, "source": "fubon", "total": 1100000},
                ]
            },
        )
        use_google(OWNER)
        self.client.get("/auth/callback", follow_redirects=False)

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)
        forget_google()

    def test_shape_matches_local_history_load(self) -> None:
        body = self.client.get("/api/history").json()
        self.assertEqual(
            set(body), {"points", "count", "firstDate", "lastDate", "change", "changePct"}
        )
        self.assertEqual(body["count"], 3)
        self.assertEqual(body["firstDate"], "2026-07-30")
        self.assertEqual(body["lastDate"], "2026-08-01")
        self.assertEqual(body["change"], 100000.0)
        self.assertEqual(body["changePct"], 10.0)

    def test_ts_comes_back_as_epoch_seconds(self) -> None:
        """本機寫的是 epoch 秒數，types.ts 也宣告成 number。"""
        point = self.client.get("/api/history").json()["points"][0]
        self.assertIsInstance(point["ts"], int)
        self.assertEqual(point["ts"], 1753800000)

    def test_days_filter(self) -> None:
        """`days` 是相對**現在**算的，所以測試資料也要相對現在產生。

        寫死日期會讓這支測試的結果隨真實時間漂移 —— 而且是在跨 UTC 午夜的那
        幾個小時才紅，最難重現的那一種。伺服器用 UTC 算截止日，這裡也用 UTC。
        """
        today = datetime.now(timezone.utc).date()
        reset_db()
        self.client.post("/api/agent/heartbeat", headers=AUTH)
        self.client.post(
            "/api/agent/history",
            headers=AUTH,
            json={
                "points": [
                    {"date": (today - timedelta(days=n)).isoformat(), "total": 1000}
                    for n in (5, 1, 0)
                ]
            },
        )
        use_google(OWNER)
        self.client.get("/auth/callback", follow_redirects=False)

        self.assertEqual(self.client.get("/api/history?days=2").json()["count"], 2)
        self.assertEqual(self.client.get("/api/history?days=0").json()["count"], 3)

    def test_liabilities_and_net_worth_round_trip(self) -> None:
        """本機 history.FIELDS 加的欄位，推上來要原樣拿得回去。

        少了 models.py 的欄位或 HISTORY_FIELDS 的對應，這裡就會是 None ——
        症狀是遠端的走勢圖沒有淨資產線，而本機那條好好的。
        """
        reset_db()
        self.client.post("/api/agent/heartbeat", headers=AUTH)
        self.client.post(
            "/api/agent/history",
            headers=AUTH,
            json={
                "points": [
                    {
                        "date": "2026-08-01",
                        "total": 1_000_000,
                        "liabilities": 250_000,
                        "netWorth": 750_000,
                    }
                ]
            },
        )
        use_google(OWNER)
        self.client.get("/auth/callback", follow_redirects=False)

        point = self.client.get("/api/history").json()["points"][0]
        self.assertEqual(point["liabilities"], 250_000.0)
        self.assertEqual(point["netWorth"], 750_000.0)

    def test_history_without_liabilities_comes_back_as_none(self) -> None:
        """**None 不能變成 0。** 補 0 會讓走勢圖畫出一段假的「負債從無到有」。"""
        point = self.client.get("/api/history").json()["points"][0]
        self.assertIsNone(point["liabilities"])
        self.assertIsNone(point["netWorth"])

    def test_empty_history_does_not_crash(self) -> None:
        reset_db()
        self.client.post("/api/agent/heartbeat", headers=AUTH)
        use_google(OWNER)
        self.client.get("/auth/callback", follow_redirects=False)
        body = self.client.get("/api/history").json()
        self.assertEqual(body["count"], 0)
        self.assertIsNone(body["change"])


class FreshnessTest(unittest.TestCase):
    """`freshness` 的判定不碰資料庫，直接測函式。"""

    NOW = datetime(2026, 8, 2, 6, 0, tzinfo=timezone.utc)  # 台灣時間 14:00，剛收盤

    class FakeState:
        def __init__(self, ts, seen, envelope):
            self.ts = ts
            self.agent_seen_at = seen
            self.envelope = envelope

    def state(self, *, seen_ago=timedelta(seconds=30), provider="fubon", source="online",
              rates=None):
        return self.FakeState(
            ts=self.NOW - timedelta(minutes=30),
            seen=self.NOW - seen_ago,
            envelope={
                "connection": {"activeProvider": provider},
                "fx": {"source": source, "rates": rates if rates is not None else RATES},
            },
        )

    def f(self, state, currencies=("TWD",)):
        return snapshot_api.freshness(state, list(currencies), self.NOW)

    def test_live(self) -> None:
        r = self.f(self.state())
        self.assertEqual((r["agent"], r["basis"], r["rates"]), ("online", "quote", "live"))

    def test_market_closed_is_not_a_warning(self) -> None:
        """收盤後報價停在 13:30，心跳還在跳 —— 顯示的是收盤價，不該警告。

        這正是不用布林 stale 的理由：報價「舊」在收盤後是正常的。
        """
        state = self.state()
        state.ts = self.NOW - timedelta(hours=20)
        r = self.f(state)
        self.assertEqual(r["agent"], "online")
        self.assertEqual(r["basis"], "quote")

    def test_agent_offline_after_two_minutes(self) -> None:
        self.assertEqual(self.f(self.state(seen_ago=timedelta(minutes=1, seconds=50)))["agent"],
                         "online")
        self.assertEqual(self.f(self.state(seen_ago=timedelta(minutes=2, seconds=1)))["agent"],
                         "offline")

    def test_cost_basis_when_no_quote_provider(self) -> None:
        """沒有行情來源時 compute() 會靜靜退回成本價 —— 這是最容易靜默出錯的地方。"""
        self.assertEqual(self.f(self.state(provider=""))["basis"], "cost")

    def test_fallback_rates(self) -> None:
        self.assertEqual(self.f(self.state(source="fallback"))["rates"], "fallback")

    def test_missing_currency_is_reported(self) -> None:
        """portfolio.py 對找不到的幣別會用 1.0 —— 10,000 USD 會變成 10,000 台幣。"""
        r = self.f(self.state(rates={"TWD": 1.0}), currencies=("TWD", "USD", "JPY"))
        self.assertEqual(r["rates"], "fallback")
        self.assertEqual(r["missingRates"], ["JPY", "USD"])

    def test_no_state_at_all(self) -> None:
        r = self.f(None)
        self.assertEqual((r["agent"], r["basis"], r["rates"]), ("offline", "cost", "fallback"))
        self.assertIsNone(r["quotesAt"])


class SchemaMigrationTest(unittest.TestCase):
    """確認 db._ADDED_COLUMNS 與 _ADDED_INDEXES 與 ORM 模型一致且遷移冪等。"""

    def test_added_columns_match_orm_metadata(self) -> None:
        from app.models import Base

        for table, column, _ddl in db._ADDED_COLUMNS:
            self.assertIn(table, Base.metadata.tables, f"未知資料表：{table}")
            cols = set(Base.metadata.tables[table].columns.keys())
            self.assertIn(column, cols, f"models.{table} 缺少 {column}")

    def test_ensure_columns_and_indexes_on_legacy_schema_is_idempotent(self) -> None:
        from sqlalchemy import create_engine, inspect, text

        eng = create_engine("sqlite:///:memory:")
        try:
            with eng.begin() as conn:
                # 模擬舊版資料表：刻意缺少 _ADDED_COLUMNS 中的欄位與 _ADDED_INDEXES 中的索引
                conn.execute(text("CREATE TABLE trade (id TEXT PRIMARY KEY, user_id INTEGER)"))
                conn.execute(text("CREATE TABLE lot (id TEXT PRIMARY KEY, stock_id TEXT)"))
                conn.execute(text("CREATE TABLE liability (id TEXT PRIMARY KEY, user_id INTEGER)"))
                conn.execute(text("CREATE TABLE history_point (id INTEGER PRIMARY KEY, user_id INTEGER)"))
                conn.execute(text("CREATE TABLE expense (id TEXT PRIMARY KEY, user_id INTEGER)"))
                conn.execute(text("CREATE TABLE cash_account (id TEXT PRIMARY KEY, user_id INTEGER)"))
                conn.execute(text("CREATE TABLE mobile_auth_code (code_hash TEXT PRIMARY KEY, expires_at TEXT)"))
                conn.execute(text("CREATE TABLE job (id TEXT PRIMARY KEY, user_id INTEGER, status TEXT, created_at TEXT)"))

                db._ensure_columns(conn)
                db._ensure_indexes(conn)
                # 第二次重跑必須冪等不噴錯
                db._ensure_columns(conn)
                db._ensure_indexes(conn)

                insp = inspect(conn)
                for table, column, _ddl in db._ADDED_COLUMNS:
                    col_names = {c["name"] for c in insp.get_columns(table)}
                    self.assertIn(column, col_names, f"{table}.{column} 未補上")
                for index_name, table, _cols in db._ADDED_INDEXES:
                    idx_names = {i["name"] for i in insp.get_indexes(table)}
                    self.assertIn(index_name, idx_names, f"{table} 缺少索引 {index_name}")
        finally:
            eng.dispose()


if __name__ == "__main__":
    unittest.main()
