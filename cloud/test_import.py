"""遷移的測試：python -m unittest test_import -v

兩件事要釘死：

1. **`--push` 永遠不刪東西**，跑幾次都安全、結果一樣。
2. **只有 `--prune` 會刪**，而且刪的是差集、不是整份重來。

這是照 `sync.py` 的既有原則（CLAUDE.md 規則 3：移除走獨立參數）。這個專案被
靜默覆蓋咬過一次 —— 009816 從 7000 股被改成 335 股。

順帶測 `cloud_migrate.diff()`：它是 `--check` 的全部，而 `--check` 是「匯入後
數字與本機一致」這句話唯一的機器判定。
"""

from __future__ import annotations

from _testenv import with_import_version

import unittest

from _testenv import AGENT_HEADERS as AUTH
from _testenv import reset_db, run

from fastapi.testclient import TestClient  # noqa: E402

from app import db  # noqa: E402
from app.main import app  # noqa: E402

PORTFOLIO = {
    "stocks": [
        {
            "id": "stk-2330",
            "symbol": "2330",
            "name": "台積電",
            "market": "TSE",
            "dividends": 0,
            "lots": [
                {"id": "lot-a", "shares": 2000, "cost": 900, "broker": "fubon", "note": "2 張"},
                {"id": "lot-b", "shares": 1000, "cost": 880, "broker": "", "note": ""},
            ],
        },
        {
            "id": "stk-0050",
            "symbol": "0050",
            "name": "元大台灣50",
            "market": "TSE",
            "dividends": 1200,
            "lots": [{"id": "lot-c", "shares": 500, "cost": 190, "broker": "sinopac", "note": ""}],
        },
    ],
    "cash": [
        {"id": "cash-twd", "institution": "某某銀行", "currency": "TWD", "amount": 100000,
         "note": ""},
    ],
    "targets": {"stock": 80, "cash": 20},
}


class ImportTest(unittest.TestCase):
    def test_import_rejects_stale_and_missing_versions(self):
        self.push()
        before = self.export()
        for extra, status in (({}, 400), ({"version": before["version"] - 1}, 409)):
            response = self.client.post("/api/agent/import", headers=AUTH,
                json={"portfolio": {"stocks": [], "cash": []}, "prune": True, **extra})
            self.assertEqual(response.status_code, status, response.text)
            self.assertEqual(self.export(), before)

    def test_import_invalidates_preexisting_client_version(self):
        from _testenv import OWNER, use_google
        use_google(OWNER)
        self.client.get("/auth/callback", follow_redirects=False)
        version = self.client.get("/api/snapshot").json()["version"]
        self.push()
        response = self.client.post("/api/targets", json={"version": version, "stock": 0, "cash": 100})
        self.assertEqual(response.status_code, 409, response.text)
        self.assertEqual(self.export()["targets"]["stock"], 80)

    def setUp(self) -> None:
        self.client = TestClient(app)
        self.client.__enter__()
        reset_db()

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)

    def push(
        self, portfolio=None, prune=False, history=None, trades=None, expenses=None,
        expense_categories=None,
    ):
        body = {"portfolio": portfolio if portfolio is not None else PORTFOLIO, "prune": prune}
        if history is not None:
            body["history"] = {"points": history}
        if trades is not None:
            body["trades"] = trades
        if expenses is not None:
            body["expenses"] = expenses
        if expense_categories is not None:
            body["expenseCategories"] = expense_categories
        r = self.client.post("/api/agent/import", headers=AUTH, json=with_import_version(self.client, body))
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def export(self):
        r = self.client.get("/api/agent/export", headers=AUTH)
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    # ── 冪等 ──────────────────────────────────────────────────────────

    def test_push_is_idempotent(self) -> None:
        first = self.push()
        after_first = self.export()
        second = self.push()
        self.assertEqual(first["stocks"], second["stocks"])
        after_second = self.export()
        self.assertEqual(after_second.pop("version"), after_first.pop("version") + 1)
        self.assertEqual(after_first, after_second)

    def test_ids_are_reused_verbatim(self) -> None:
        """stk- / lot- / cash- 的 id 原樣沿用，所以重跑才會是冪等的。"""
        self.push()
        out = self.export()
        self.assertEqual([s["id"] for s in out["stocks"]], ["stk-2330", "stk-0050"])
        self.assertEqual([lot["id"] for lot in out["stocks"][0]["lots"]], ["lot-a", "lot-b"])
        self.assertEqual([c["id"] for c in out["cash"]], ["cash-twd"])

    def test_round_trip_preserves_every_field(self) -> None:
        self.push()
        out = self.export()
        self.assertEqual(out["targets"], {"stock": 80.0, "usStock": 0.0, "crypto": 0.0, "cash": 20.0})
        stock = out["stocks"][1]
        self.assertEqual(stock["symbol"], "0050")
        self.assertEqual(stock["dividends"], 1200.0)
        lot = out["stocks"][0]["lots"][0]
        self.assertEqual((lot["shares"], lot["cost"], lot["broker"], lot["note"]),
                         (2000.0, 900.0, "fubon", "2 張"))

    def test_untagged_broker_stays_empty(self) -> None:
        """空字串＝未指定，同步時會被保護不動。不能被填成別的東西。"""
        self.push()
        self.assertEqual(self.export()["stocks"][0]["lots"][1]["broker"], "")

    def test_stock_order_is_preserved(self) -> None:
        self.push()
        self.assertEqual([s["sortOrder"] for s in self.export()["stocks"]], [0, 1])

    # ── push 不刪東西 ─────────────────────────────────────────────────

    def test_push_never_removes_a_stock(self) -> None:
        self.push()
        smaller = {**PORTFOLIO, "stocks": PORTFOLIO["stocks"][:1]}
        result = self.push(smaller)
        self.assertEqual(result["removed"], {"stocks": 0, "lots": 0, "cash": 0})
        self.assertEqual(len(self.export()["stocks"]), 2)  # 0050 還在

    def test_push_never_removes_a_lot(self) -> None:
        """本機刪掉一批（例如同步後合併），不帶 --prune 的話雲端保留。"""
        self.push()
        trimmed = {
            **PORTFOLIO,
            "stocks": [
                {**PORTFOLIO["stocks"][0], "lots": PORTFOLIO["stocks"][0]["lots"][:1]},
                PORTFOLIO["stocks"][1],
            ],
        }
        self.push(trimmed)
        self.assertEqual(len(self.export()["stocks"][0]["lots"]), 2)

    def test_push_never_removes_cash(self) -> None:
        self.push()
        self.push({**PORTFOLIO, "cash": []})
        self.assertEqual(len(self.export()["cash"]), 1)

    # ── prune 才刪 ────────────────────────────────────────────────────

    def test_prune_removes_the_difference(self) -> None:
        self.push()
        smaller = {**PORTFOLIO, "stocks": PORTFOLIO["stocks"][:1], "cash": []}
        result = self.push(smaller, prune=True)
        self.assertEqual(result["removed"]["stocks"], 1)
        self.assertEqual(result["removed"]["cash"], 1)

        out = self.export()
        self.assertEqual([s["id"] for s in out["stocks"]], ["stk-2330"])
        self.assertEqual(out["cash"], [])

    def test_prune_removes_orphan_lots_but_keeps_the_stock(self) -> None:
        self.push()
        trimmed = {
            **PORTFOLIO,
            "stocks": [
                {**PORTFOLIO["stocks"][0], "lots": PORTFOLIO["stocks"][0]["lots"][:1]},
                PORTFOLIO["stocks"][1],
            ],
        }
        self.push(trimmed, prune=True)
        out = self.export()
        self.assertEqual(len(out["stocks"]), 2)
        self.assertEqual([lot["id"] for lot in out["stocks"][0]["lots"]], ["lot-a"])

    def test_prune_on_identical_data_removes_nothing(self) -> None:
        """一致的時候 --prune 必須是不動作，不能變成「刪光重建」。"""
        self.push()
        before = self.export()
        result = self.push(prune=True)
        self.assertEqual(result["removed"], {"stocks": 0, "lots": 0, "cash": 0})
        after = self.export()
        self.assertEqual(after.pop("version"), before.pop("version") + 1)
        self.assertEqual(before, after)

    # ── 歷史 ──────────────────────────────────────────────────────────

    def test_history_rides_along_in_the_same_call(self) -> None:
        result = self.push(history=[
            {"date": "2026-07-30", "total": 1000000, "source": "fubon"},
            {"date": "2026-07-31", "total": 1050000, "source": "fubon"},
        ])
        self.assertEqual(result["history"], {"created": 2, "updated": 0})
        summary = self.export()["history"]
        self.assertEqual(summary["count"], 2)
        self.assertEqual(summary["firstDate"], "2026-07-30")

    def test_history_import_is_idempotent(self) -> None:
        points = [{"date": "2026-07-30", "total": 1000000}]
        self.push(history=points)
        second = self.push(history=points)
        self.assertEqual(second["history"], {"created": 0, "updated": 1})
        self.assertEqual(self.export()["history"]["count"], 1)

    # ── 交易（只寫列，不 re-apply 持倉）────────────────────────────────

    def test_trades_import_is_idempotent_and_does_not_mutate_holdings(self) -> None:
        """兩筆交易匯入兩次仍兩列；持股不重複套用，整包匯入各遞增版本一次。"""
        self.push()
        before = self.export()
        version_before = before["version"]
        holdings_before = [
            (s["id"], [(lot["id"], lot["shares"], lot["cost"]) for lot in s["lots"]])
            for s in before["stocks"]
        ]

        trades = [
            {
                "id": "trd-import-1",
                "ts": 1754000000,
                "date": "2026-08-01",
                "side": "buy",
                "symbol": "2330",
                "name": "台積電",
                "shares": 1000,
                "price": 100.0,
                "amount": 100000.0,
                "fee": 49.88,
                "tax": 0.0,
                "net": 100049.88,
                "broker": "fubon",
                "note": "",
                "stockId": "stk-2330",
                "lotId": "lot-a",
                "costBasis": None,
                "realized": None,
            },
            {
                "id": "trd-import-2",
                "ts": 1754000100,
                "date": "2026-08-01",
                "side": "sell",
                "symbol": "0050",
                "name": "元大台灣50",
                "shares": 100,
                "price": 200.0,
                "amount": 20000.0,
                "fee": 20.0,
                "tax": 20.0,
                "net": 19960.0,
                "broker": "sinopac",
                "note": "記帳遷移",
                "stockId": "stk-0050",
                "lotId": "lot-c",
                "costBasis": 19000.0,
                "realized": 960.0,
            },
        ]

        first = self.push(trades=trades)
        self.assertEqual(first["trades"], {"created": 2, "updated": 0})

        second = self.push(trades=trades)
        self.assertEqual(second["trades"], {"created": 0, "updated": 2})

        after = self.export()
        self.assertEqual(len(after["trades"]), 2)
        by_id = {t["id"]: t for t in after["trades"]}
        self.assertEqual(set(by_id), {"trd-import-1", "trd-import-2"})
        self.assertEqual(by_id["trd-import-1"]["side"], "buy")
        self.assertEqual(by_id["trd-import-2"]["realized"], 960.0)
        self.assertEqual(by_id["trd-import-2"]["lotId"], "lot-c")

        holdings_after = [
            (s["id"], [(lot["id"], lot["shares"], lot["cost"]) for lot in s["lots"]])
            for s in after["stocks"]
        ]
        self.assertEqual(holdings_after, holdings_before)
        self.assertEqual(after["version"], version_before + 2)

    def test_trades_missing_id_is_rejected(self) -> None:
        self.push()
        r = self.client.post(
            "/api/agent/import",
            headers=AUTH,
            json=with_import_version(self.client, {
                "portfolio": PORTFOLIO,
                "trades": [{"date": "2026-08-01", "side": "buy", "symbol": "2330"}],
            }),
        )
        self.assertEqual(r.status_code, 400)
        self.assertEqual(self.export()["trades"], [])

    def test_omit_trades_key_leaves_existing_trades(self) -> None:
        """沒帶 trades 鍵時不動既有交易列（跟 history 一樣）。"""
        self.push(trades=[{
            "id": "trd-keep",
            "ts": 1754000000,
            "date": "2026-08-01",
            "side": "buy",
            "symbol": "2330",
            "name": "",
            "shares": 1,
            "price": 1,
            "amount": 1,
            "fee": 0,
            "tax": 0,
            "net": 1,
            "broker": "",
            "note": "",
            "stockId": "",
            "lotId": "",
        }])
        self.push()  # 沒 trades 鍵
        self.assertEqual([t["id"] for t in self.export()["trades"]], ["trd-keep"])

    def test_expenses_import_is_idempotent_and_bumps_portfolio_version(self) -> None:
        self.push()
        version = self.export()["version"]
        rows = [{
            "id": "exp-import-1",
            "ts": 1789948800,
            "kind": "expense",
            "date": "2026-09-21",
            "title": "日本機票",
            "category": "旅遊",
            "merchant": "航空公司",
            "currency": "TWD",
            "amount": 32000,
            "note": "",
        }]
        first = self.push(expenses=rows)
        self.assertEqual(first["expenses"], {"created": 1, "updated": 0})
        second = self.push(expenses=rows)
        self.assertEqual(second["expenses"], {"created": 0, "updated": 1})
        exported = self.export()
        self.assertEqual(exported["expenses"], rows)
        self.assertEqual(exported["version"], version + 2)

    def test_expense_categories_round_trip_including_empty_list(self) -> None:
        self.push(expense_categories=["3C 家電", "攝影器材"])
        self.assertEqual(
            self.export()["expenseCategories"], ["3C 家電", "攝影器材"]
        )
        self.push(expense_categories=[])
        self.assertEqual(self.export()["expenseCategories"], [])

    # ── 壞資料 ────────────────────────────────────────────────────────

    def test_missing_ids_are_rejected(self) -> None:
        """沒有 id 就無法冪等，寧可整包退回也不要每次都新增一份。"""
        bad = {"stocks": [{"symbol": "2330", "lots": []}], "cash": []}
        r = self.client.post("/api/agent/import", headers=AUTH,
                             json=with_import_version(self.client, {"portfolio": bad}))
        self.assertEqual(r.status_code, 400)
        self.assertEqual(self.export()["stocks"], [])

    def test_lot_without_id_is_rejected(self) -> None:
        bad = {
            "stocks": [{"id": "stk-1", "symbol": "2330", "lots": [{"shares": 1, "cost": 1}]}],
            "cash": [],
        }
        r = self.client.post("/api/agent/import", headers=AUTH, json=with_import_version(self.client, {"portfolio": bad}))
        self.assertEqual(r.status_code, 400)

    def test_session_cannot_import(self) -> None:
        """權限矩陣：遷移是 agent 的事，瀏覽器碰不到。"""
        self.assertEqual(
            self.client.post("/api/agent/import", json=with_import_version(self.client, {"portfolio": PORTFOLIO})).status_code, 401
        )
        self.assertEqual(self.client.get("/api/agent/export").status_code, 401)


class RoundTripTest(unittest.TestCase):
    """整條遷移路徑：本機檔案 → 匯入 → 匯出 → `diff()` 乾淨。

    只少了 HTTP 傳輸那一段。用 `portfolio.example.json` 當來源，因為真正的
    `portfolio.json` 被 .gitignore 擋著，開發沙盒裡看不到。

    這支測試就是「匯入後數字與本機一致」那句話的機器判定 —— 而且它是確定性的，
    不像比對市值那樣會隨報價漂移。
    """

    def setUp(self) -> None:
        import sys
        from pathlib import Path

        repo = Path(__file__).resolve().parent.parent
        sys.path.insert(0, str(repo / "backend" / "tools"))
        import cloud_migrate  # noqa: E402
        import portfolio  # noqa: E402

        self.migrate = cloud_migrate
        self.portfolio = portfolio
        self._real_path = portfolio.DATA_PATH
        portfolio.DATA_PATH = repo / "backend" / "data" / "portfolio.example.json"

        self.client = TestClient(app)
        self.client.__enter__()
        reset_db()

    def tearDown(self) -> None:
        self.portfolio.DATA_PATH = self._real_path
        self.client.__exit__(None, None, None)

    def test_local_file_survives_the_round_trip(self) -> None:
        local = self.migrate.local_export()
        self.assertTrue(local["stocks"], "example 檔案應該有持股，測試才有意義")

        r = self.client.post(
            "/api/agent/import", headers=AUTH, json=with_import_version(self.client, {"portfolio": local})
        )
        self.assertEqual(r.status_code, 200, r.text)

        cloud = self.client.get("/api/agent/export", headers=AUTH).json()
        self.assertEqual(self.migrate.diff(local, cloud), [])

    def test_round_trip_is_stable_on_a_second_push(self) -> None:
        local = self.migrate.local_export()
        self.client.post("/api/agent/import", headers=AUTH, json=with_import_version(self.client, {"portfolio": local}))
        self.client.post("/api/agent/import", headers=AUTH, json=with_import_version(self.client, {"portfolio": local}))
        cloud = self.client.get("/api/agent/export", headers=AUTH).json()
        self.assertEqual(self.migrate.diff(local, cloud), [])


class DiffTest(unittest.TestCase):
    """`cloud_migrate.diff()` —— `--check` 的全部。"""

    @classmethod
    def setUpClass(cls) -> None:
        import sys
        from pathlib import Path

        sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend" / "tools"))
        import cloud_migrate  # noqa: E402

        cls.diff = staticmethod(cloud_migrate.diff)

    def local(self):
        return {
            "stocks": [
                {
                    "id": "stk-1", "symbol": "2330", "name": "台積電", "market": "TSE",
                    "dividends": 0.0, "sortOrder": 0,
                    "lots": [
                        {"id": "lot-a", "shares": 2000.0, "cost": 900.0, "broker": "fubon",
                         "note": ""},
                        {"id": "lot-b", "shares": 1000.0, "cost": 880.0, "broker": "",
                         "note": ""},
                    ],
                }
            ],
            "cash": [{"id": "cash-1", "institution": "銀行", "currency": "TWD",
                      "amount": 100000.0, "note": ""}],
            "targets": {"stock": 80.0, "cash": 20.0},
        }

    def test_identical_is_clean(self) -> None:
        self.assertEqual(self.diff(self.local(), self.local()), [])

    def test_swapped_shares_are_caught(self) -> None:
        """兩批股數互換、總數相同 —— 比 totals 抓不到，逐筆比抓得到。

        這就是不用「比市值」當驗收標準的具體代價。
        """
        cloud = self.local()
        cloud["stocks"][0]["lots"][0]["shares"] = 1000.0
        cloud["stocks"][0]["lots"][1]["shares"] = 2000.0
        problems = self.diff(self.local(), cloud)
        self.assertEqual(len(problems), 2)
        self.assertIn("shares", problems[0])

    def test_extra_on_cloud_mentions_prune(self) -> None:
        cloud = self.local()
        cloud["stocks"].append({"id": "stk-2", "symbol": "0050", "name": "", "market": "TSE",
                                "dividends": 0.0, "sortOrder": 1, "lots": []})
        problems = self.diff(self.local(), cloud)
        self.assertEqual(len(problems), 1)
        self.assertIn("--prune", problems[0])

    def test_missing_on_cloud_does_not_mention_prune(self) -> None:
        cloud = self.local()
        cloud["stocks"] = []
        problems = self.diff(self.local(), cloud)
        self.assertIn("雲端缺少", problems[0])
        self.assertNotIn("--prune", problems[0])

    def test_broker_tag_difference_is_caught(self) -> None:
        """broker 是整個多券商設計的支點，搬錯了同步會亂。"""
        cloud = self.local()
        cloud["stocks"][0]["lots"][1]["broker"] = "sinopac"
        self.assertIn("broker", self.diff(self.local(), cloud)[0])

    def test_targets_difference_is_caught(self) -> None:
        cloud = self.local()
        cloud["targets"] = {"stock": 70.0, "cash": 30.0}
        self.assertEqual(len(self.diff(self.local(), cloud)), 2)

    def test_order_difference_is_caught(self) -> None:
        cloud = self.local()
        cloud["stocks"][0]["sortOrder"] = 5
        self.assertIn("sortOrder", self.diff(self.local(), cloud)[0])

    def test_trade_difference_is_caught_when_both_have_trades(self) -> None:
        local = self.local()
        local["trades"] = [{
            "id": "trd-1", "side": "buy", "symbol": "2330", "name": "",
            "shares": 1000.0, "price": 100.0, "amount": 100000.0, "fee": 0.0,
            "tax": 0.0, "net": 100000.0, "broker": "", "note": "",
            "stockId": "", "lotId": "", "date": "2026-08-01", "ts": 1754000000,
            "costBasis": None, "realized": None,
        }]
        cloud = self.local()
        cloud["trades"] = [{
            **local["trades"][0],
            "shares": 500.0,
        }]
        problems = self.diff(local, cloud)
        self.assertTrue(any("trd-1" in p and "shares" in p for p in problems))


class FullMigrationRegressionTest(unittest.TestCase):
    """確認 import_all 處理負債、定期定額、股息、換匯時不會遮蔽版本遞增且欄位完整保留。"""

    def setUp(self) -> None:
        self.client = TestClient(app)
        self.client.__enter__()
        reset_db()

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)

    def test_import_liabilities_dividends_fx_and_bumps_version(self) -> None:
        first_body = {
            "portfolio": {
                **PORTFOLIO,
                "liabilities": [
                    {
                        "id": "lia-1",
                        "institution": "某某銀行房貸",
                        "kind": "loan",
                        "currency": "TWD",
                        "balance": 500000,
                        "monthlyPayment": 12000,
                        "interestRate": 2.1,
                        "dueDay": 15,
                        "termMonths": 240,
                        "note": "房貸",
                    }
                ],
            },
            "trades": [
                {
                    "id": "trd-dca-1",
                    "ts": 1754000100,
                    "date": "2026-08-05",
                    "side": "buy",
                    "symbol": "0050",
                    "name": "元大台灣50",
                    "shares": 100,
                    "price": 190,
                    "amount": 19000,
                    "fee": 1,
                    "tax": 0,
                    "net": 19001,
                    "broker": "fubon",
                    "note": "定投",
                    "stockId": "stk-0050",
                    "lotId": "lot-c",
                    "cashId": "cash-twd",
                    "dca": True,
                }
            ],
            "dividends": [
                {
                    "id": "div-1",
                    "ts": 1754000200,
                    "date": "2026-08-10",
                    "symbol": "0050",
                    "name": "元大台灣50",
                    "stockId": "stk-0050",
                    "amount": 1200,
                    "fee": 10,
                    "net": 1190,
                    "cashId": "cash-twd",
                    "cashName": "某某銀行",
                    "note": "季配息",
                }
            ],
            "fxTransfers": [
                {
                    "id": "fx-1",
                    "ts": 1754000300,
                    "date": "2026-08-12",
                    "fromCashId": "cash-twd",
                    "toCashId": "cash-twd",
                    "fromName": "某某銀行",
                    "toName": "某某銀行",
                    "fromCurrency": "TWD",
                    "toCurrency": "TWD",
                    "fromAmount": 10000,
                    "toAmount": 10000,
                    "rate": 1.0,
                    "fee": 0,
                    "note": "同幣互轉",
                }
            ],
        }
        r1 = self.client.post(
            "/api/agent/import", headers=AUTH, json=with_import_version(self.client, first_body)
        )
        self.assertEqual(r1.status_code, 200, r1.text)
        res1 = r1.json()
        self.assertEqual(res1["dividends"], {"created": 1, "updated": 0})
        self.assertEqual(res1["fxTransfers"], {"created": 1, "updated": 0})
        self.assertGreaterEqual(res1.get("schemaVersion", 0), 18)

        out1 = self.client.get("/api/agent/export", headers=AUTH).json()
        self.assertEqual(out1["version"], 2)
        self.assertEqual(out1["liabilities"][0]["termMonths"], 240)
        self.assertTrue(out1["trades"][0]["dca"])
        self.assertEqual(out1["trades"][0]["cashId"], "cash-twd")
        self.assertEqual(len(out1["dividends"]), 1)
        self.assertEqual(out1["dividends"][0]["id"], "div-1")
        self.assertEqual(len(out1["fxTransfers"]), 1)
        self.assertEqual(out1["fxTransfers"][0]["id"], "fx-1")

        # 帶正確版本再匯入一次，版本必須再遞增為 3（不會被 lia_row 遮蔽）
        r2 = self.client.post(
            "/api/agent/import", headers=AUTH, json=with_import_version(self.client, first_body)
        )
        self.assertEqual(r2.status_code, 200, r2.text)
        out2 = self.client.get("/api/agent/export", headers=AUTH).json()
        self.assertEqual(out2["version"], 3)


if __name__ == "__main__":
    unittest.main()
