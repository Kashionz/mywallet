"""routers/cashsync：plan 只讀、apply 在本機重查、雲端寫入形狀、409/502 的綁定處置。

跟 test_cloud_proxy 一樣：patch 一律打在 `runtime` 上，直接呼叫 handler 函式。
"""

from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi import HTTPException

import dividends
import fx_transfers
import liabilities
import portfolio
import runtime
import source_links
import trades
from routers import cash as cash_api
from routers import cashsync as api

KEY = "sinopac:settlement:TWD"
ACCOUNTS = [
    {"key": KEY, "label": "永豐證券交割戶", "currency": "TWD", "balance": 150000.0, "available": None, "asOf": "x"}
]
SEED = {
    "version": 5,
    "stocks": [{"id": "stk-1", "symbol": "2330", "name": "台積電", "market": "TSE", "dividends": 0, "lots": []}],
    "cash": [
        {"id": "cash-a", "institution": "永豐交割", "currency": "TWD", "amount": 100000.0, "note": ""},
        {"id": "cash-b", "institution": "中信活存", "currency": "TWD", "amount": 50000.0, "note": "手動"},
    ],
    "liabilities": [],
    "targets": {"stock": 0, "cash": 0},
}


class Off:
    cloud_ready = False
    cloud_enabled = False


class Ready:
    cloud_ready = True
    cloud_enabled = True
    cloud_base_url = "https://cloud.example"
    cloud_agent_token = "tok"


class _Base(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self._saved = (
            portfolio.DATA_PATH,
            portfolio.BACKUP_DIR,
            source_links.DATA_PATH,
            source_links.LOG_PATH,
            trades.DATA_PATH,
            fx_transfers.DATA_PATH,
            dividends.DATA_PATH,
            liabilities.DATA_PATH,
            runtime.CFG,
        )
        portfolio.DATA_PATH = root / "portfolio.json"
        portfolio.BACKUP_DIR = root / "backups"
        source_links._reset_for_tests(root)
        trades.DATA_PATH = root / "trades.jsonl"
        fx_transfers.DATA_PATH = root / "fx.jsonl"
        dividends.DATA_PATH = root / "div.jsonl"
        liabilities.DATA_PATH = root / "rep.jsonl"
        portfolio.DATA_PATH.write_text(json.dumps(SEED), encoding="utf-8")
        runtime.CFG = Off()  # type: ignore[assignment]

        self._patches = [
            mock.patch.object(runtime, "cash_source_accounts", return_value=copy.deepcopy(ACCOUNTS)),
            mock.patch.object(runtime, "rates", return_value={"rates": {"TWD": 1.0, "USD": 32.0}, "source": "online"}),
            mock.patch.object(runtime, "snapshot", side_effect=lambda: {"cash": portfolio.load()["cash"], "version": 1}),
        ]
        for p in self._patches:
            p.start()

    def tearDown(self) -> None:
        for p in self._patches:
            p.stop()
        (
            portfolio.DATA_PATH,
            portfolio.BACKUP_DIR,
            source_links.DATA_PATH,
            source_links.LOG_PATH,
            trades.DATA_PATH,
            fx_transfers.DATA_PATH,
            dividends.DATA_PATH,
            liabilities.DATA_PATH,
            runtime.CFG,
        ) = self._saved
        self._tmp.cleanup()


class PlanTest(_Base):
    def test_unknown_source_404(self) -> None:
        with self.assertRaises(HTTPException) as ctx:
            api.cash_sync_plan("nope")
        self.assertEqual(ctx.exception.status_code, 404)

    def test_plan_is_read_only(self) -> None:
        before = portfolio.DATA_PATH.read_text(encoding="utf-8")
        plan = api.cash_sync_plan("sinopac")
        self.assertTrue(plan["ok"])
        self.assertEqual(plan["items"][0]["action"], "unbound")
        self.assertEqual(portfolio.DATA_PATH.read_text(encoding="utf-8"), before)

    def test_source_error_returns_ok_false_not_zero(self) -> None:
        with mock.patch.object(
            runtime, "cash_source_accounts", side_effect=runtime.CashSourceError("永豐回報：查詢失敗")
        ):
            plan = api.cash_sync_plan("sinopac")
        self.assertFalse(plan["ok"])
        self.assertIn("查詢失敗", plan["error"])
        self.assertEqual(plan["items"], [])

    def test_recent_ledger_flag_from_trades(self) -> None:
        source_links.bind("cash-a", "sinopac", KEY, "永豐", state="active")
        from datetime import date

        trades.DATA_PATH.write_text(
            json.dumps({"id": "trd-1", "date": date.today().isoformat(), "cashId": "cash-a"}) + "\n",
            encoding="utf-8",
        )
        plan = api.cash_sync_plan("sinopac")
        self.assertEqual(plan["items"][0]["action"], "update")
        self.assertTrue(plan["items"][0]["recentLedger"])
        self.assertEqual(plan["recommended"], [])


class ApplyLocalTest(_Base):
    def test_requires_keys(self) -> None:
        with self.assertRaises(HTTPException) as ctx:
            api.cash_sync_apply("sinopac", {"keys": []})
        self.assertEqual(ctx.exception.status_code, 400)

    def test_bind_and_apply_ignores_client_amount(self) -> None:
        snap = api.cash_sync_apply(
            "sinopac", {"keys": [KEY], "binds": {KEY: "cash-a"}, "amount": 1.0}
        )
        data = portfolio.load()
        self.assertEqual(data["cash"][0]["amount"], 150000.0)  # 重查的值，不是 body 的 1.0
        self.assertEqual(data["cash"][0]["id"], "cash-a")
        self.assertEqual(data["cash"][1], SEED["cash"][1])
        self.assertEqual(data["stocks"], SEED["stocks"])
        self.assertEqual(snap["cashSyncResult"]["count"], 1)
        ln = source_links.load()["cash"]["cash-a"]
        self.assertEqual(ln["state"], "active")
        self.assertEqual(ln["lastAppliedAmount"], 150000.0)
        log = source_links.read_log()
        self.assertEqual((log[0]["before"], log[0]["after"]), (100000.0, 150000.0))

    def test_create_new_row(self) -> None:
        snap = api.cash_sync_apply("sinopac", {"keys": [KEY], "creates": {KEY: {"institution": ""}}})
        data = portfolio.load()
        self.assertEqual(len(data["cash"]), 3)
        new = data["cash"][-1]
        self.assertTrue(new["id"].startswith("cash-"))
        self.assertEqual(new["institution"], "永豐證券交割戶")  # 空白 → 來源 label
        self.assertEqual(new["amount"], 150000.0)
        self.assertEqual(source_links.load()["cash"][new["id"]]["state"], "active")
        self.assertTrue(snap["cashSyncResult"]["created"])

    def test_bad_bind_is_400_and_nothing_written(self) -> None:
        before = portfolio.DATA_PATH.read_text(encoding="utf-8")
        with self.assertRaises(HTTPException) as ctx:
            api.cash_sync_apply("sinopac", {"keys": [KEY], "binds": {KEY: "cash-zzz"}})
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertEqual(portfolio.DATA_PATH.read_text(encoding="utf-8"), before)
        self.assertEqual(source_links.load()["cash"], {})

    def test_row_bound_to_another_source_is_not_offered_and_bind_is_400(self) -> None:
        # 實際踩到的：永豐已綁 cash-a，集保的候選卻列出它，選了在寫綁定時丟未處理的 ValueError
        source_links.bind("cash-a", "sinopac", KEY, "永豐", state="active")
        tkey = "tdcc:013:6064:TWD:17ac"
        tdcc = [{**ACCOUNTS[0], "key": tkey, "label": "國泰世華銀行交割戶 …6064"}]
        before = portfolio.DATA_PATH.read_text(encoding="utf-8")
        with mock.patch.object(runtime, "cash_source_accounts", return_value=copy.deepcopy(tdcc)):
            plan = api.cash_sync_plan("tdcc")
            self.assertEqual({c["id"] for c in plan["candidates"][tkey]}, {"cash-b"})
            with self.assertRaises(HTTPException) as ctx:
                api.cash_sync_apply("tdcc", {"keys": [tkey], "binds": {tkey: "cash-a"}})
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertEqual(portfolio.DATA_PATH.read_text(encoding="utf-8"), before)
        self.assertEqual(source_links.load()["cash"]["cash-a"]["source"], "sinopac")

    def test_source_failure_on_apply_is_502(self) -> None:
        with mock.patch.object(runtime, "cash_source_accounts", side_effect=runtime.CashSourceError("斷線")):
            with self.assertRaises(HTTPException) as ctx:
                api.cash_sync_apply("sinopac", {"keys": [KEY], "binds": {KEY: "cash-a"}})
        self.assertEqual(ctx.exception.status_code, 502)

    def test_unlink_and_delete_cash_unlinks(self) -> None:
        source_links.bind("cash-a", "sinopac", KEY, "永豐", state="active")
        api.cash_sync_unlink("cash-a")
        self.assertEqual(source_links.load()["cash"], {})
        source_links.bind("cash-a", "sinopac", KEY, "永豐", state="active")
        cash_api.delete_cash("cash-a", None)
        self.assertEqual(source_links.load()["cash"], {})
        self.assertEqual([c["id"] for c in portfolio.load()["cash"]], ["cash-b"])

    def test_ignore(self) -> None:
        api.cash_sync_ignore("sinopac", {"key": KEY})
        self.assertEqual(api.cash_sync_plan("sinopac")["items"][0]["action"], "ignored")
        api.cash_sync_ignore("sinopac", {"key": KEY, "ignored": False})
        self.assertEqual(api.cash_sync_plan("sinopac")["items"][0]["action"], "unbound")


class ApplyCloudTest(_Base):
    def setUp(self) -> None:
        super().setUp()
        runtime.CFG = Ready()  # type: ignore[assignment]

    def test_cloud_payload_shape_and_single_bump(self) -> None:
        with mock.patch.object(runtime, "cloud_write", return_value={"version": 6}) as write, mock.patch.object(
            runtime, "refresh_cache_after_cloud_write"
        ) as refresh:
            api.cash_sync_apply("sinopac", {"keys": [KEY], "binds": {KEY: "cash-a"}, "version": 5})
        self.assertEqual(write.call_count, 1)
        path, method, body = write.call_args[0]
        self.assertEqual((path, method), ("/api/portfolio/apply", "POST"))
        self.assertEqual(body["version"], 5)
        self.assertEqual(body["stocks"], SEED["stocks"])  # 原樣
        self.assertEqual(len(body["cash"]), 2)  # 完整陣列，不是只送目標列
        self.assertEqual(body["cash"][0]["amount"], 150000.0)
        self.assertEqual(body["cash"][1], SEED["cash"][1])
        refresh.assert_called_once()
        # 本機檔案沒被直接改（快取由 refresh 對齊，這裡 mock 掉了）
        self.assertEqual(portfolio.load()["cash"][0]["amount"], 100000.0)
        self.assertEqual(source_links.load()["cash"]["cash-a"]["state"], "active")

    def test_409_rolls_back_pending_link(self) -> None:
        with mock.patch.object(runtime, "cloud_write", side_effect=HTTPException(status_code=409, detail="衝突")):
            with self.assertRaises(HTTPException) as ctx:
                api.cash_sync_apply("sinopac", {"keys": [KEY], "binds": {KEY: "cash-a"}})
        self.assertEqual(ctx.exception.status_code, 409)
        self.assertEqual(source_links.load()["cash"], {})
        self.assertEqual(portfolio.load()["cash"][0]["amount"], 100000.0)

    def test_502_keeps_link_as_unknown(self) -> None:
        with mock.patch.object(runtime, "cloud_write", side_effect=HTTPException(status_code=502, detail="連不上雲端")):
            with self.assertRaises(HTTPException):
                api.cash_sync_apply("sinopac", {"keys": [KEY], "creates": {KEY: {"institution": "新列"}}})
        links = source_links.load()["cash"]
        self.assertEqual(len(links), 1)
        self.assertEqual(next(iter(links.values()))["state"], "unknown")
        # 下一次 plan 時列若還不存在，綁定仍在（不會再提供「新增一列」造成重複）
        plan = api.cash_sync_plan("sinopac")
        self.assertEqual(plan["items"][0]["action"], "link-missing")

    def test_pull_failure_after_write_marks_unknown(self) -> None:
        with mock.patch.object(runtime, "cloud_write", return_value={"version": 6}), mock.patch.object(
            runtime,
            "refresh_cache_after_cloud_write",
            side_effect=HTTPException(status_code=502, detail="雲端寫入成功但無法更新本機快取"),
        ):
            with self.assertRaises(HTTPException):
                api.cash_sync_apply("sinopac", {"keys": [KEY], "binds": {KEY: "cash-a"}})
        self.assertEqual(source_links.load()["cash"]["cash-a"]["state"], "unknown")

    def test_blank_institution_blocked_before_cloud(self) -> None:
        data = portfolio.load()
        data["cash"][1]["institution"] = ""
        portfolio.save(data)
        with mock.patch.object(runtime, "cloud_write") as write:
            with self.assertRaises(HTTPException) as ctx:
                api.cash_sync_apply("sinopac", {"keys": [KEY], "binds": {KEY: "cash-a"}})
        self.assertEqual(ctx.exception.status_code, 400)
        write.assert_not_called()


class BrokerCashSourceTest(unittest.TestCase):
    """券商交割戶（永豐、富邦）走同一條：要登入、失敗就 raise，絕不回 0。"""

    def _accounts(self, name: str, balance: dict, logged_in: bool = True):
        client = mock.Mock()
        client.bank_balance.return_value = balance
        with mock.patch.object(runtime, "ensure_account_login", return_value=logged_in), mock.patch.object(
            runtime, "account_client", return_value=client
        ):
            return runtime.cash_source_accounts(name)

    def test_fubon_settlement_account(self) -> None:
        rows = self._accounts("fubon", {"ok": True, "currency": "TWD", "amount": 153000.0, "available": 150000.0})
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(row["key"], "fubon:settlement:TWD")
        self.assertEqual(row["label"], "富邦證券交割戶")
        self.assertEqual((row["balance"], row["available"], row["currency"]), (153000.0, 150000.0, "TWD"))

    def test_sinopac_key_is_unchanged(self) -> None:
        rows = self._accounts("sinopac", {"ok": True, "currency": "TWD", "amount": 1.0})
        self.assertEqual(rows[0]["key"], KEY)
        self.assertIsNone(rows[0]["available"])

    def test_not_logged_in_raises(self) -> None:
        with self.assertRaises(runtime.CashSourceError) as ctx:
            self._accounts("fubon", {"ok": True, "amount": 1.0}, logged_in=False)
        self.assertIn("富邦尚未登入", str(ctx.exception))

    def test_failed_balance_raises_instead_of_zero(self) -> None:
        with self.assertRaises(runtime.CashSourceError) as ctx:
            self._accounts("fubon", {"ok": False, "error": "富邦回報：系統維護中"})
        self.assertEqual(str(ctx.exception), "富邦回報：系統維護中")

    def test_one_shared_list_with_the_remote_contract(self) -> None:
        import remote_sync_contract

        self.assertIs(runtime.CASH_SOURCES, remote_sync_contract.CASH_SOURCES)
        self.assertIn("fubon", runtime.CASH_SOURCES)
        self.assertEqual(set(runtime.CASH_SOURCE_LABELS), set(runtime.CASH_SOURCES))


if __name__ == "__main__":
    unittest.main()
