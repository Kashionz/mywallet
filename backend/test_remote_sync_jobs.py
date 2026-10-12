"""遠端同步只搬意圖，所有券商／銀行 I/O 都使用替身。"""
import unittest
from unittest import mock

import jobs
import runtime
from remote_sync_contract import clean_payload
from routers import cashsync, epassbook, providers, system, ledger


class RemoteSyncTest(unittest.TestCase):
    def test_credentials_binding_and_removal_are_rejected_locally(self):
        for field, value in (("password", "placeholder"), ("otp", "000000"),
                             ("binds", {"k": "id"}), ("creates", {"k": {}}),
                             ("removeSymbols", ["2330"])):
            with self.subTest(field=field), self.assertRaises(ValueError):
                jobs.run("cash.apply", {"source": "esun", "keys": ["k"], "version": 5, field: value})

    def test_bank_plan_does_not_login_or_query(self):
        with mock.patch.object(runtime, "cloud_write_version", return_value=5), \
             mock.patch.object(cashsync, "cash_sync_plan", return_value={"ok": False, "errorCode": "ESUN_NEEDS_QUERY"}) as plan, \
             mock.patch.object(runtime, "bank_query") as login:
            result = jobs.run("cash.plan", {"source": "esun"})
        plan.assert_called_once_with("esun")
        login.assert_not_called()
        self.assertEqual(result["errorCode"], "ESUN_NEEDS_QUERY")

    def test_stale_version_cannot_apply(self):
        with mock.patch.object(runtime, "cloud_write_version", return_value=6), \
             mock.patch.object(cashsync, "cash_sync_apply") as apply:
            with self.assertRaisesRegex(jobs.JobFailed, "資料已變更"):
                jobs.run("cash.apply", {"source": "tdcc", "keys": ["k"], "version": 5})
        apply.assert_not_called()

    def test_apply_only_returns_summary_not_snapshot(self):
        with mock.patch.object(runtime, "cloud_write_version", return_value=5), \
             mock.patch.object(cashsync, "cash_sync_apply", return_value={"cashSyncResult": {"count": 1}, "stocks": ["private"], "version": 6}) as apply:
            result = jobs.run("cash.apply", {"source": "sinopac", "keys": ["k"], "version": 5})
        self.assertNotIn("stocks", result)
        self.assertNotIn("amount", apply.call_args.args[1])
        self.assertEqual(result["cashSyncResult"]["count"], 1)

    def test_tdcc_reconcile_never_connects(self):
        with mock.patch.object(epassbook, "tdcc_reconcile", return_value={"ok": True}) as read, \
             mock.patch.object(epassbook, "tdcc_connect") as connect:
            jobs.run("tdcc.reconcile", {})
        read.assert_called_once()
        connect.assert_not_called()

    def test_binance_removals_never_leave_plan(self):
        with mock.patch.object(runtime, "cloud_write_version", return_value=5), \
             mock.patch.object(providers, "binance_plan", return_value={"items": [], "removable": ["BTC"]}):
            self.assertEqual(jobs.run("binance.plan", {})["removable"], [])
        with self.assertRaises(ValueError):
            clean_payload("binance.apply", {"symbols": ["BTC"], "version": 1, "costs": {"BTC": float("nan")}})

    def test_plan_version_is_captured_before_query(self):
        def query(source):
            current.return_value = 6  # 查詢期間另一台裝置修改資料
            return {"ok": True, "items": []}
        with mock.patch.object(runtime, "cloud_write_version", return_value=5) as current, \
             mock.patch.object(cashsync, "cash_sync_plan", side_effect=query):
            self.assertEqual(jobs.run("cash.plan", {"source": "esun"})["version"], 5)

    def test_refresh_and_deals_use_existing_handlers(self):
        with mock.patch.object(system, "refresh") as refresh:
            self.assertTrue(jobs.run("quotes.refresh", {})["ok"])
        refresh.assert_called_once()
        with mock.patch.object(ledger, "sync_sinopac_deals", return_value={"added": 2, "deals": ["private"]}):
            self.assertEqual(jobs.run("deals.sync", {}), {"added": 2})


if __name__ == "__main__":
    unittest.main()
