"""雲端持股／現金／目標寫入 + version 樂觀鎖。

對齊本機 stocks / cash / targets CRUD；每筆 mutation 必帶 version。
"""

from __future__ import annotations

import unittest
from types import SimpleNamespace
from unittest import mock

from _testenv import AGENT_HEADERS, OWNER, forget_google, reset_db, use_google

from fastapi.testclient import TestClient  # noqa: E402

from app import db  # noqa: E402
from app.main import app  # noqa: E402


class WritesEndpointTest(unittest.TestCase):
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

    def version(self) -> int:
        return self.client.get("/api/snapshot").json()["version"]

    # ── auth ──────────────────────────────────────────────────────────

    def test_writes_require_login(self) -> None:
        self.assertEqual(
            self.client.post(
                "/api/stocks",
                json={"version": 1, "symbol": "2330", "lots": []},
            ).status_code,
            401,
        )
        self.assertEqual(
            self.client.post(
                "/api/cash",
                json={"version": 1, "institution": "銀行", "amount": 1},
            ).status_code,
            401,
        )
        self.assertEqual(
            self.client.post(
                "/api/targets",
                json={"version": 1, "stock": 80, "cash": 20},
            ).status_code,
            401,
        )
        self.assertEqual(
            self.client.post(
                "/api/portfolio/apply",
                json={"version": 1, "stocks": []},
            ).status_code,
            401,
        )

    def test_agent_token_can_write(self) -> None:
        """本機 proxy 用 agent token 寫入；必須與 session 同等可寫。"""
        r = self.client.post(
            "/api/stocks",
            headers=AGENT_HEADERS,
            json={
                "version": 1,
                "symbol": "2330",
                "name": "台積電",
                "market": "TSE",
                "lots": [{"shares": 1000, "cost": 500, "broker": "fubon"}],
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["version"], 2)
        self.assertEqual(len(r.json()["stocks"]), 1)

    # ── stocks ────────────────────────────────────────────────────────

    def test_create_stock_with_version(self) -> None:
        self.login()
        ver = self.version()
        r = self.client.post(
            "/api/stocks",
            json={
                "version": ver,
                "symbol": "2330",
                "name": "台積電",
                "market": "TSE",
                "lots": [{"shares": 1000, "cost": 500, "broker": "fubon"}],
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["version"], ver + 1)
        self.assertEqual(len(body["stocks"]), 1)
        stock = body["stocks"][0]
        self.assertEqual(stock["symbol"], "2330")
        self.assertEqual(stock["name"], "台積電")
        self.assertEqual(stock["market"], "TSE")
        self.assertEqual(len(stock["lots"]), 1)
        self.assertEqual(stock["lots"][0]["shares"], 1000)
        self.assertEqual(stock["lots"][0]["cost"], 500)
        self.assertEqual(stock["lots"][0]["broker"], "fubon")
        self.assertTrue(stock["id"].startswith("stk-"))
        self.assertTrue(stock["lots"][0]["id"].startswith("lot-"))

    def test_create_stock_requires_version(self) -> None:
        self.login()
        r = self.client.post(
            "/api/stocks",
            json={
                "symbol": "2330",
                "name": "台積電",
                "lots": [{"shares": 1000, "cost": 500}],
            },
        )
        self.assertIn(r.status_code, (400, 422))

    def test_create_stock_empty_symbol_400(self) -> None:
        self.login()
        r = self.client.post(
            "/api/stocks",
            json={"version": self.version(), "symbol": "  ", "lots": []},
        )
        self.assertEqual(r.status_code, 400)
        self.assertIn("代碼", r.json().get("detail", ""))

    def test_update_stock(self) -> None:
        self.login()
        created = self._create_stock()
        stock_id = created["stocks"][0]["id"]
        lot_id = created["stocks"][0]["lots"][0]["id"]
        ver = created["version"]

        r = self.client.put(
            f"/api/stocks/{stock_id}",
            json={
                "version": ver,
                "symbol": "2330",
                "name": "台積電-改",
                "market": "TSE",
                "dividends": 100,
                "lots": [
                    {
                        "id": lot_id,
                        "shares": 2000,
                        "cost": 510,
                        "broker": "sinopac",
                        "note": "加碼",
                    }
                ],
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["version"], ver + 1)
        stock = body["stocks"][0]
        self.assertEqual(stock["id"], stock_id)
        self.assertEqual(stock["name"], "台積電-改")
        self.assertEqual(stock["dividends"], 100)
        self.assertEqual(stock["lots"][0]["shares"], 2000)
        self.assertEqual(stock["lots"][0]["cost"], 510)
        self.assertEqual(stock["lots"][0]["broker"], "sinopac")
        self.assertEqual(stock["lots"][0]["note"], "加碼")

    def test_update_stock_missing_404(self) -> None:
        self.login()
        r = self.client.put(
            "/api/stocks/stk-nope",
            json={
                "version": self.version(),
                "symbol": "2330",
                "lots": [{"shares": 1, "cost": 1}],
            },
        )
        self.assertEqual(r.status_code, 404)

    def test_split_stock(self) -> None:
        self.login()
        created = self._create_stock()
        stock_id = created["stocks"][0]["id"]
        ver = created["version"]

        r = self.client.post(
            f"/api/stocks/{stock_id}/split",
            json={"version": ver, "ratioFrom": 1, "ratioTo": 8},
        )
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["version"], ver + 1)
        lot = body["stocks"][0]["lots"][0]
        self.assertEqual(lot["shares"], 8000)
        self.assertEqual(lot["cost"], 62.5)
        self.assertEqual(lot["broker"], "fubon")

    def test_split_stock_errors(self) -> None:
        self.login()
        created = self._create_stock()
        stock_id = created["stocks"][0]["id"]
        ver = created["version"]

        bad = self.client.post(
            f"/api/stocks/{stock_id}/split",
            json={"version": ver, "ratioFrom": 2, "ratioTo": 2},
        )
        self.assertEqual(bad.status_code, 400)
        missing = self.client.post(
            "/api/stocks/stk-nope/split",
            json={"version": ver, "ratioFrom": 1, "ratioTo": 2},
        )
        self.assertEqual(missing.status_code, 404)
        stale = self.client.post(
            f"/api/stocks/{stock_id}/split",
            json={"version": ver - 1, "ratioFrom": 1, "ratioTo": 2},
        )
        self.assertEqual(stale.status_code, 409)
        # 失敗的請求都沒動到資料
        self.assertEqual(self.version(), ver)

    def test_delete_stock(self) -> None:
        self.login()
        created = self._create_stock()
        stock_id = created["stocks"][0]["id"]
        ver = created["version"]

        r = self.client.request(
            "DELETE",
            f"/api/stocks/{stock_id}",
            json={"version": ver},
        )
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["version"], ver + 1)
        self.assertEqual(body["stocks"], [])

    def test_stock_version_conflict_409(self) -> None:
        self.login()
        r = self.client.post(
            "/api/stocks",
            json={
                "version": 999999,
                "symbol": "2330",
                "name": "台積電",
                "lots": [{"shares": 1000, "cost": 500}],
            },
        )
        self.assertEqual(r.status_code, 409)
        self.assertIn("重新整理", r.json().get("detail", ""))

    def test_stock_stale_version_after_bump_is_409(self) -> None:
        self.login()
        ver = self.version()
        first = self.client.post(
            "/api/stocks",
            json={
                "version": ver,
                "symbol": "2330",
                "name": "台積電",
                "lots": [{"shares": 1000, "cost": 500}],
            },
        )
        self.assertEqual(first.status_code, 200, first.text)
        second = self.client.post(
            "/api/stocks",
            json={
                "version": ver,
                "symbol": "0050",
                "name": "元大台灣50",
                "lots": [{"shares": 100, "cost": 100}],
            },
        )
        self.assertEqual(second.status_code, 409)
        snap = self.client.get("/api/snapshot").json()
        self.assertEqual({s["symbol"] for s in snap["stocks"]}, {"2330"})
        self.assertEqual(snap["version"], ver + 1)

    # ── cash ──────────────────────────────────────────────────────────

    def test_create_cash(self) -> None:
        self.login()
        ver = self.version()
        r = self.client.post(
            "/api/cash",
            json={
                "version": ver,
                "institution": "國泰世華",
                "currency": "TWD",
                "amount": 50000,
                "note": "活存",
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["version"], ver + 1)
        self.assertEqual(len(body["cash"]), 1)
        acct = body["cash"][0]
        self.assertEqual(acct["institution"], "國泰世華")
        self.assertEqual(acct["currency"], "TWD")
        self.assertEqual(acct["amount"], 50000)
        self.assertEqual(acct["note"], "活存")
        self.assertTrue(acct["id"].startswith("cash-"))

    def test_create_cash_empty_institution_400(self) -> None:
        self.login()
        r = self.client.post(
            "/api/cash",
            json={"version": self.version(), "institution": "", "amount": 1},
        )
        self.assertEqual(r.status_code, 400)

    def test_update_cash(self) -> None:
        self.login()
        created = self._create_cash()
        cash_id = created["cash"][0]["id"]
        ver = created["version"]
        r = self.client.put(
            f"/api/cash/{cash_id}",
            json={
                "version": ver,
                "institution": "玉山",
                "currency": "USD",
                "amount": 1000,
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["version"], ver + 1)
        self.assertEqual(body["cash"][0]["institution"], "玉山")
        self.assertEqual(body["cash"][0]["currency"], "USD")
        self.assertEqual(body["cash"][0]["amount"], 1000)

    def test_update_cash_missing_404(self) -> None:
        self.login()
        r = self.client.put(
            "/api/cash/cash-nope",
            json={
                "version": self.version(),
                "institution": "x",
                "amount": 1,
            },
        )
        self.assertEqual(r.status_code, 404)

    def test_delete_cash(self) -> None:
        self.login()
        created = self._create_cash()
        cash_id = created["cash"][0]["id"]
        ver = created["version"]
        r = self.client.request(
            "DELETE",
            f"/api/cash/{cash_id}",
            json={"version": ver},
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["version"], ver + 1)
        self.assertEqual(r.json()["cash"], [])

    def test_cash_version_conflict_409(self) -> None:
        self.login()
        r = self.client.post(
            "/api/cash",
            json={
                "version": 0,
                "institution": "銀行",
                "amount": 1,
            },
        )
        self.assertEqual(r.status_code, 409)
        self.assertIn("重新整理", r.json().get("detail", ""))

    # ── targets ───────────────────────────────────────────────────────

    def test_set_targets(self) -> None:
        """目標存在 rebalance.targets（compute 不回 top-level targets）。"""
        self.login()
        ver = self.version()
        r = self.client.post(
            "/api/targets",
            json={"version": ver, "stock": 70, "cash": 30},
        )
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["version"], ver + 1)
        # 總資產 0 時 rebalance.enabled=False，但 targets 數字仍要帶出
        t = body["rebalance"]["targets"]
        self.assertEqual(t["stock"], 70)
        self.assertEqual(t["cash"], 30)
        # 再讀一次確認已持久化
        again = self.client.get("/api/snapshot").json()
        self.assertEqual(again["rebalance"]["targets"]["stock"], 70)
        self.assertEqual(again["version"], ver + 1)

    def test_foreign_targets_and_holdings_survive(self) -> None:
        """schema 11：美股／加密貨幣目標要存得住；外幣持股以原幣記、分到自己的類別。"""
        self.login()
        r = self.client.post(
            "/api/targets",
            json={"version": self.version(), "stock": 50, "usStock": 20, "crypto": 10, "cash": 20},
        )
        self.assertEqual(r.status_code, 200, r.text)
        r = self.client.post(
            "/api/stocks",
            json={
                "version": self.version(),
                "symbol": "aapl",
                "name": "Apple",
                "market": "US",
                "lots": [{"shares": 10, "cost": 150}],
            },
        )
        self.assertEqual(r.status_code, 200, r.text)

        snap = self.client.get("/api/snapshot").json()
        self.assertEqual(
            snap["rebalance"]["targets"], {"stock": 50, "usStock": 20, "crypto": 10, "cash": 20}
        )
        row = snap["stocks"][0]
        self.assertEqual((row["symbol"], row["market"]), ("AAPL", "US"))
        self.assertEqual((row["category"], row["currency"]), ("usStock", "USD"))
        self.assertEqual(snap["totals"]["usStockMarketValue"], row["marketValue"])

    def test_set_targets_clamps(self) -> None:
        self.login()
        r = self.client.post(
            "/api/targets",
            json={"version": self.version(), "stock": 150, "cash": -5},
        )
        self.assertEqual(r.status_code, 200, r.text)
        t = r.json()["rebalance"]["targets"]
        self.assertEqual(t["stock"], 100)
        self.assertEqual(t["cash"], 0)

    def test_targets_version_conflict_409(self) -> None:
        self.login()
        r = self.client.post(
            "/api/targets",
            json={"version": 999, "stock": 50, "cash": 50},
        )
        self.assertEqual(r.status_code, 409)

    # ── cross-entity isolation ────────────────────────────────────────

    def test_stock_write_does_not_wipe_cash(self) -> None:
        self.login()
        cash = self._create_cash(amount=12345)
        cash_id = cash["cash"][0]["id"]
        stock = self._create_stock(version=cash["version"])
        self.assertEqual(len(stock["cash"]), 1)
        self.assertEqual(stock["cash"][0]["id"], cash_id)
        self.assertEqual(stock["cash"][0]["amount"], 12345)
        self.assertEqual(len(stock["stocks"]), 1)

    # ── portfolio apply（sync 整包寫入） ───────────────────────────────

    def test_apply_replaces_stocks_one_version_bump(self) -> None:
        """本機 sync 算完後整包替換持股；一次 version +1。"""
        self.login()
        cash = self._create_cash(amount=999)
        cash_id = cash["cash"][0]["id"]
        first = self._create_stock(version=cash["version"])
        # 再加一檔，之後 apply 會整包換成別的內容
        second = self.client.post(
            "/api/stocks",
            json={
                "version": first["version"],
                "symbol": "0050",
                "name": "元大台灣50",
                "market": "TSE",
                "lots": [{"shares": 100, "cost": 120, "broker": "fubon"}],
            },
        )
        self.assertEqual(second.status_code, 200, second.text)
        ver = second.json()["version"]

        r = self.client.post(
            "/api/portfolio/apply",
            json={
                "version": ver,
                "stocks": [
                    {
                        "id": "stk-sync1",
                        "symbol": "2330",
                        "name": "台積電",
                        "market": "TSE",
                        "dividends": 50,
                        "lots": [
                            {
                                "id": "lot-sync1",
                                "shares": 2000,
                                "cost": 510,
                                "broker": "sinopac",
                                "note": "券商同步",
                            }
                        ],
                    },
                    {
                        "id": "stk-sync2",
                        "symbol": "2317",
                        "name": "鴻海",
                        "market": "TSE",
                        "lots": [
                            {
                                "id": "lot-sync2",
                                "shares": 500,
                                "cost": 100,
                                "broker": "sinopac",
                            }
                        ],
                    },
                ],
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["version"], ver + 1)
        symbols = {s["symbol"] for s in body["stocks"]}
        self.assertEqual(symbols, {"2330", "2317"})
        by_sym = {s["symbol"]: s for s in body["stocks"]}
        self.assertEqual(by_sym["2330"]["id"], "stk-sync1")
        self.assertEqual(by_sym["2330"]["lots"][0]["shares"], 2000)
        self.assertEqual(by_sym["2330"]["lots"][0]["cost"], 510)
        self.assertEqual(by_sym["2330"]["lots"][0]["broker"], "sinopac")
        self.assertEqual(by_sym["2330"]["dividends"], 50)
        self.assertEqual(by_sym["2317"]["lots"][0]["shares"], 500)
        # 沒送 cash → 原現金保留
        self.assertEqual(len(body["cash"]), 1)
        self.assertEqual(body["cash"][0]["id"], cash_id)
        self.assertEqual(body["cash"][0]["amount"], 999)
        # 舊 0050 被整包拿掉
        self.assertNotIn("0050", symbols)

    def test_apply_with_cash_replaces_both(self) -> None:
        self.login()
        stock = self._create_stock()
        cash = self._create_cash(version=stock["version"], amount=100)
        ver = cash["version"]
        r = self.client.post(
            "/api/portfolio/apply",
            json={
                "version": ver,
                "stocks": [
                    {
                        "id": "stk-a",
                        "symbol": "0050",
                        "name": "元大台灣50",
                        "lots": [
                            {"id": "lot-a", "shares": 10, "cost": 100, "broker": "fubon"}
                        ],
                    }
                ],
                "cash": [
                    {
                        "id": "cash-new",
                        "institution": "玉山",
                        "currency": "TWD",
                        "amount": 777,
                    }
                ],
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["version"], ver + 1)
        self.assertEqual([s["symbol"] for s in body["stocks"]], ["0050"])
        self.assertEqual(len(body["cash"]), 1)
        self.assertEqual(body["cash"][0]["id"], "cash-new")
        self.assertEqual(body["cash"][0]["amount"], 777)

    def test_apply_empty_stocks_clears_holdings(self) -> None:
        self.login()
        created = self._create_stock()
        r = self.client.post(
            "/api/portfolio/apply",
            json={"version": created["version"], "stocks": []},
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["stocks"], [])
        self.assertEqual(r.json()["version"], created["version"] + 1)

    def test_apply_version_conflict_409(self) -> None:
        self.login()
        r = self.client.post(
            "/api/portfolio/apply",
            json={"version": 999999, "stocks": []},
        )
        self.assertEqual(r.status_code, 409)
        self.assertIn("重新整理", r.json().get("detail", ""))

    def test_apply_requires_version(self) -> None:
        self.login()
        r = self.client.post(
            "/api/portfolio/apply",
            json={"stocks": []},
        )
        self.assertIn(r.status_code, (400, 422))

    def test_apply_missing_stocks_400(self) -> None:
        self.login()
        r = self.client.post(
            "/api/portfolio/apply",
            json={"version": self.version()},
        )
        self.assertEqual(r.status_code, 400)
        self.assertIn("stocks", r.json().get("detail", ""))

    def test_apply_agent_token_can_write(self) -> None:
        """本機 sync apply proxy 走 agent token → /api/portfolio/apply。"""
        r = self.client.post(
            "/api/portfolio/apply",
            headers=AGENT_HEADERS,
            json={"version": 1, "stocks": []},
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["version"], 2)
        self.assertEqual(r.json()["stocks"], [])

    def test_apply_keeps_crypto_shares_to_eight_decimals(self) -> None:
        """幣安回 0.03575421 BTC；雲端欄位只留四位會變成 0.0358，市值跟著失真。"""
        r = self.client.post(
            "/api/portfolio/apply",
            headers=AGENT_HEADERS,
            json={
                "version": 1,
                "stocks": [
                    {
                        "id": "stk-btc",
                        "symbol": "BTC",
                        "name": "BTC",
                        "market": "CRYPTO",
                        "lots": [
                            {
                                "id": "lot-btc",
                                "shares": 0.03575421,
                                "cost": 82993.62,
                                "broker": "binance",
                                "note": "幣安現貨同步",
                            }
                        ],
                    }
                ],
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["stocks"][0]["lots"][0]["shares"], 0.03575421)

    # ── helpers ───────────────────────────────────────────────────────

    def _create_stock(self, *, version: int | None = None) -> dict:
        ver = self.version() if version is None else version
        r = self.client.post(
            "/api/stocks",
            json={
                "version": ver,
                "symbol": "2330",
                "name": "台積電",
                "market": "TSE",
                "lots": [{"shares": 1000, "cost": 500, "broker": "fubon"}],
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def _create_cash(self, *, amount: float = 50000, version: int | None = None) -> dict:
        ver = self.version() if version is None else version
        r = self.client.post(
            "/api/cash",
            json={
                "version": ver,
                "institution": "國泰世華",
                "currency": "TWD",
                "amount": amount,
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()



class WidenColumnsTest(unittest.TestCase):
    """既有 Postgres 的 `lot.shares` 要加寬成八位小數；create_all 不會 ALTER。"""

    def _run(self, dialect: str, scale: int | None) -> list[str]:
        executed: list[str] = []
        conn = SimpleNamespace(
            dialect=SimpleNamespace(name=dialect),
            execute=lambda stmt: executed.append(str(stmt)),
        )
        insp = mock.Mock()
        insp.get_table_names.return_value = ["lot"]
        insp.get_columns.return_value = [
            {"name": "shares", "type": SimpleNamespace(scale=scale)},
        ]
        with mock.patch("sqlalchemy.inspect", return_value=insp):
            db._widen_columns(conn)
        return executed

    def test_postgres_widens_four_decimal_shares(self) -> None:
        self.assertEqual(
            self._run("postgresql", 4),
            ["ALTER TABLE lot ALTER COLUMN shares TYPE NUMERIC(22,8)"],
        )

    def test_already_widened_is_noop(self) -> None:
        self.assertEqual(self._run("postgresql", 8), [])

    def test_sqlite_is_skipped(self) -> None:
        self.assertEqual(self._run("sqlite", 4), [])


if __name__ == "__main__":
    unittest.main()
