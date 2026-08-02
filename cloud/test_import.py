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
    def setUp(self) -> None:
        self.client = TestClient(app)
        self.client.__enter__()
        reset_db()

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)

    def push(self, portfolio=None, prune=False, history=None):
        body = {"portfolio": portfolio if portfolio is not None else PORTFOLIO, "prune": prune}
        if history is not None:
            body["history"] = {"points": history}
        r = self.client.post("/api/agent/import", headers=AUTH, json=body)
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
        self.assertEqual(after_first, self.export())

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
        self.assertEqual(out["targets"], {"stock": 80.0, "cash": 20.0})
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
        self.assertEqual(before, self.export())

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

    # ── 壞資料 ────────────────────────────────────────────────────────

    def test_missing_ids_are_rejected(self) -> None:
        """沒有 id 就無法冪等，寧可整包退回也不要每次都新增一份。"""
        bad = {"stocks": [{"symbol": "2330", "lots": []}], "cash": []}
        r = self.client.post("/api/agent/import", headers=AUTH,
                             json={"portfolio": bad})
        self.assertEqual(r.status_code, 400)
        self.assertEqual(self.export()["stocks"], [])

    def test_lot_without_id_is_rejected(self) -> None:
        bad = {
            "stocks": [{"id": "stk-1", "symbol": "2330", "lots": [{"shares": 1, "cost": 1}]}],
            "cash": [],
        }
        r = self.client.post("/api/agent/import", headers=AUTH, json={"portfolio": bad})
        self.assertEqual(r.status_code, 400)

    def test_session_cannot_import(self) -> None:
        """權限矩陣：遷移是 agent 的事，瀏覽器碰不到。"""
        self.assertEqual(
            self.client.post("/api/agent/import", json={"portfolio": PORTFOLIO}).status_code, 401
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
            "/api/agent/import", headers=AUTH, json={"portfolio": local}
        )
        self.assertEqual(r.status_code, 200, r.text)

        cloud = self.client.get("/api/agent/export", headers=AUTH).json()
        self.assertEqual(self.migrate.diff(local, cloud), [])

    def test_round_trip_is_stable_on_a_second_push(self) -> None:
        local = self.migrate.local_export()
        self.client.post("/api/agent/import", headers=AUTH, json={"portfolio": local})
        self.client.post("/api/agent/import", headers=AUTH, json={"portfolio": local})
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


if __name__ == "__main__":
    unittest.main()
