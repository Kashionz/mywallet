"""routers/cashsync 的直連銀行路徑（用玉山當來源、connector 換成假的）：query 走快照、
plan 帶信用卡、apply 同時寫現金與卡片負債；信用卡查不到時活存照常。"""

from __future__ import annotations

import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from fastapi import HTTPException

import dividends
from bank_common import BankUserError
import fx_transfers
import liabilities
import portfolio
import runtime
import secret_store
import source_links
import trades
from routers import cashsync as api
from routers import debt as debt_api

ACCT_KEY = "esun:9012:TWD:abcd"
CARD_KEY = "esun:card:TWD"
SNAP = {
    "accounts": [{"key": ACCT_KEY, "label": "玉山銀行 薪轉 …9012", "currency": "TWD", "balance": 12345.0, "available": None, "asOf": "t"}],
    "cards": [{"key": CARD_KEY, "label": "玉山銀行信用卡", "currency": "TWD", "remainingDue": 8000.0, "statementAmount": 10000.0, "minimumPayment": 800.0, "paymentDueDate": "2026-08-05", "billingPeriod": "2026-07"}],
    "fetchedAt": time.time(),
}
SEED = {
    "version": 3,
    "stocks": [],
    "cash": [{"id": "cash-a", "institution": "玉山活存", "currency": "TWD", "amount": 100.0, "note": ""}],
    "liabilities": [{"id": "lia-a", "kind": "card", "institution": "玉山卡", "currency": "TWD", "balance": 5000.0, "rate": 0, "monthlyPayment": 0, "termMonths": 0, "dueDay": 0, "cashId": "", "dueAckDate": "", "note": ""}],
    "targets": {"stock": 0, "cash": 0},
}


class Off:
    cloud_ready = False


class Ready:
    cloud_ready = True
    cloud_base_url = "https://cloud.example"
    cloud_agent_token = "tok"


class FakeConnector:
    """取代 esun.EsunConnector：不連線，fetch 直接放快照。"""

    def __init__(self) -> None:
        self.snap = None
        self.fetch_calls: list[dict] = []
        self.fail: BankUserError | None = None

    def fetch(self, password, *, user_id=None, account=None, confirm=False, salt, otp_channel=None, otp=None, trust_device=False):
        self.fetch_calls.append(
            {"password": password, "userId": user_id, "account": account, "confirm": confirm, "otpChannel": otp_channel, "otp": otp, "trustDevice": trust_device}
        )
        if self.fail:
            raise self.fail
        self.snap = dict(SNAP)
        return self.snap

    def snapshot(self):
        if not self.snap:
            raise BankUserError("玉山的查詢結果已過期，請重新輸入密碼查詢", 428, "ESUN_NEEDS_QUERY")
        return self.snap

    def status(self):
        return {"configured": True, "snapshotFresh": bool(self.snap)}

    def forget(self):
        self.snap = None
        return {"configured": False}


class _Base(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self._saved = (portfolio.DATA_PATH, portfolio.BACKUP_DIR, source_links.DATA_PATH, source_links.LOG_PATH, trades.DATA_PATH, fx_transfers.DATA_PATH, dividends.DATA_PATH, liabilities.DATA_PATH, runtime.CFG)
        portfolio.DATA_PATH = root / "portfolio.json"
        portfolio.BACKUP_DIR = root / "backups"
        source_links._reset_for_tests(root)
        trades.DATA_PATH = root / "trades.jsonl"
        fx_transfers.DATA_PATH = root / "fx.jsonl"
        dividends.DATA_PATH = root / "div.jsonl"
        liabilities.DATA_PATH = root / "rep.jsonl"
        portfolio.DATA_PATH.write_text(json.dumps(SEED), encoding="utf-8")
        runtime.CFG = Off()  # type: ignore[assignment]
        self.conn = FakeConnector()
        self._patches = [
            mock.patch.object(runtime, "bank_connector", return_value=self.conn),
            mock.patch.object(runtime, "rates", return_value={"rates": {"TWD": 1.0}, "source": "online"}),
            mock.patch.object(runtime, "snapshot", side_effect=lambda: {"cash": portfolio.load()["cash"], "liabilities": portfolio.load()["liabilities"]}),
        ]
        for p in self._patches:
            p.start()

    def tearDown(self) -> None:
        for p in self._patches:
            p.stop()
        (portfolio.DATA_PATH, portfolio.BACKUP_DIR, source_links.DATA_PATH, source_links.LOG_PATH, trades.DATA_PATH, fx_transfers.DATA_PATH, dividends.DATA_PATH, liabilities.DATA_PATH, runtime.CFG) = self._saved
        self._tmp.cleanup()


class QueryPlanTest(_Base):
    def test_plan_without_snapshot_asks_for_query(self) -> None:
        plan = api.cash_sync_plan("esun")
        self.assertFalse(plan["ok"])
        self.assertEqual(plan["errorCode"], "ESUN_NEEDS_QUERY")
        self.assertTrue(plan["needsCredentials"])

    def test_query_then_plan_has_cash_and_cards(self) -> None:
        plan = api.cash_sync_query("esun", {"password": "pw", "userId": "a123456789", "account": "u1"})
        self.assertTrue(plan["ok"])
        self.assertEqual(self.conn.fetch_calls[0]["password"], "pw")
        self.assertEqual(plan["items"][0]["action"], "unbound")
        self.assertEqual(plan["cards"]["items"][0]["action"], "unbound")
        self.assertEqual([c["id"] for c in plan["cards"]["candidates"][CARD_KEY]], ["lia-a"])
        # 之後的 GET plan 用快照，不再登入
        plan2 = api.cash_sync_plan("esun")
        self.assertTrue(plan2["ok"])
        self.assertEqual(len(self.conn.fetch_calls), 1)

    def test_query_confirm_required_is_200_with_code(self) -> None:
        self.conn.fail = BankUserError("另一個裝置登入中，要繼續嗎？", 409, "ESUN_CONFIRM_REQUIRED", {"confirmKind": "duplicate-login"})
        plan = api.cash_sync_query("esun", {"password": "pw"})
        self.assertFalse(plan["ok"])
        self.assertEqual(plan["errorCode"], "ESUN_CONFIRM_REQUIRED")
        self.conn.fail = None
        plan2 = api.cash_sync_query("esun", {"password": "pw", "confirm": True})
        self.assertTrue(plan2["ok"])
        self.assertTrue(self.conn.fetch_calls[-1]["confirm"])


class OtpRoundTest(_Base):
    """國泰的 OTP：需要使用者處理的狀態回 200 + ok:false，寄送方式等附加資訊放 errorExtra。"""

    def test_otp_codes_are_user_steps_with_extra(self) -> None:
        self.conn.fail = BankUserError("國泰簡訊驗證碼已寄出，請輸入驗證碼", 428, "CATHAY_OTP_REQUIRED", {"otpChannel": "sms"})
        plan = api.cash_sync_query("esun", {"otpChannel": "sms"})
        self.assertFalse(plan["ok"])
        self.assertEqual(plan["errorCode"], "CATHAY_OTP_REQUIRED")
        self.assertEqual(plan["errorExtra"], {"otpChannel": "sms"})
        self.assertEqual(self.conn.fetch_calls[-1]["otpChannel"], "sms")
        for code in ("CATHAY_OTP_CHANNEL", "CATHAY_OTP_INVALID"):
            self.conn.fail = BankUserError("x", 428, code)
            self.assertEqual(api.cash_sync_query("esun", {"password": "pw"})["errorCode"], code)

    def test_otp_and_trust_choice_are_passed_through(self) -> None:
        self.conn.fail = None
        api.cash_sync_query("esun", {"otp": "AB-123456", "trustDevice": True})
        call = self.conn.fetch_calls[-1]
        self.assertEqual((call["otp"], call["trustDevice"]), ("AB-123456", True))


class ApplyLocalTest(_Base):
    def test_apply_cash_and_card_together(self) -> None:
        api.cash_sync_query("esun", {"password": "pw"})
        snap = api.cash_sync_apply("esun", {"keys": [ACCT_KEY], "binds": {ACCT_KEY: "cash-a"}, "cardKeys": [CARD_KEY], "cardBinds": {CARD_KEY: "lia-a"}})
        data = portfolio.load()
        self.assertEqual(data["cash"][0]["amount"], 12345.0)
        lia = data["liabilities"][0]
        self.assertEqual(lia["balance"], 8000.0)
        self.assertEqual(lia["dueDay"], 5)
        self.assertEqual(lia["institution"], "玉山卡")
        self.assertEqual(snap["cardSyncResult"]["count"], 1)
        self.assertEqual(source_links.load()["liabilities"]["lia-a"]["state"], "active")
        log = source_links.read_log()
        self.assertTrue(any(r.get("liabilityId") == "lia-a" and r["after"] == 8000.0 for r in log))

    def test_bank_due_date_is_remembered_for_bound_cards(self) -> None:
        api.cash_sync_query("esun", {"password": "pw"})
        api.cash_sync_apply("esun", {"cardKeys": [CARD_KEY], "cardBinds": {CARD_KEY: "lia-a"}})
        self.assertEqual(source_links.due_dates(), {"lia-a": "2026-08-05"})
        # 之後的 plan（金額一樣、沒有套用）也會更新截止日
        self.conn.snap = {**SNAP, "cards": [{**SNAP["cards"][0], "paymentDueDate": "2026-09-05"}]}
        api.cash_sync_plan("esun")
        self.assertEqual(source_links.due_dates(), {"lia-a": "2026-09-05"})

    def test_next_period_unposted_prefers_the_bank_figure(self) -> None:
        import card_transactions

        patch = mock.patch.object(card_transactions, "DATA_PATH", Path(self._tmp.name) / "card_transactions.json")
        patch.start()
        self.addCleanup(patch.stop)
        api.cash_sync_query("esun", {"password": "pw"})
        api.cash_sync_apply("esun", {"cardKeys": [CARD_KEY], "cardBinds": {CARD_KEY: "lia-a"}})
        lia = {"id": "lia-a", "kind": "card"}
        # 網銀沒給、也沒有明細：不給數字（不當 0）
        self.assertIsNone(runtime._with_bank_card(lia, source_links.card_meta()["lia-a"])["bankCard"]["unposted"])
        # 只有明細：用未入帳明細加總，標成 transactions
        card_transactions.save_snapshot(
            "esun",
            {CARD_KEY: {"items": [
                {"id": "a", "status": "unposted", "amount": 100.0, "currency": "TWD"},
                {"id": "b", "status": "unposted", "amount": 50.5, "currency": "TWD"},
                {"id": "c", "status": "posted", "amount": 999.0, "currency": "TWD"},
            ], "partial": False}},
            123.0,
        )
        bc = runtime._with_bank_card(lia, source_links.card_meta()["lia-a"])["bankCard"]
        self.assertEqual((bc["unposted"], bc["unpostedSource"], bc["unpostedAsOf"]), (150.5, "transactions", 123.0))
        # 知道本期結帳日也一樣全部加總
        source_links.note_card_meta({"lia-a": {"statementClosingDate": "2026-09-18"}})
        card_transactions.save_snapshot(
            "esun",
            {CARD_KEY: {"items": [
                {"id": "a", "status": "unposted", "amount": 100.0, "currency": "TWD", "date": "2026-09-05"},
                {"id": "b", "status": "unposted", "amount": 50.5, "currency": "TWD", "date": "2026-09-18"},
                {"id": "c", "status": "unposted", "amount": 30.0, "currency": "TWD", "date": "2026-09-20"},
            ], "partial": False}},
            123.0,
        )
        bc = runtime._with_bank_card(lia, source_links.card_meta()["lia-a"])["bankCard"]
        # 即時紀錄的日期是授權日，不拿結帳日過濾（結帳前刷、結帳後入帳的算下期）
        self.assertEqual(bc["unposted"], 180.5)
        # 網銀有自己的數字：以它為準
        self.conn.snap = {**SNAP, "cards": [{**SNAP["cards"][0], "unpostedAmount": 45218.0}]}
        api.cash_sync_plan("esun")
        out = runtime._with_bank_card(lia, source_links.card_meta()["lia-a"])
        self.assertEqual((out["bankCard"]["unposted"], out["bankCard"]["unpostedSource"]), (45218.0, "bank"))
        self.assertEqual(out["bankDueDate"], "2026-08-05")

    def test_card_only_apply_and_create(self) -> None:
        api.cash_sync_query("esun", {"password": "pw"})
        api.cash_sync_apply("esun", {"cardKeys": [CARD_KEY], "cardCreates": {CARD_KEY: {}}})
        lias = portfolio.load()["liabilities"]
        self.assertEqual(len(lias), 2)
        self.assertEqual(lias[-1]["institution"], "玉山銀行信用卡")
        self.assertEqual(lias[-1]["kind"], "card")
        self.assertEqual(portfolio.load()["cash"][0]["amount"], 100.0)  # 現金沒動

    def test_apply_without_snapshot_is_428(self) -> None:
        with self.assertRaises(HTTPException) as ctx:
            api.cash_sync_apply("esun", {"cardKeys": [CARD_KEY], "cardBinds": {CARD_KEY: "lia-a"}})
        self.assertEqual(ctx.exception.status_code, 428)

    def test_delete_liability_unlinks(self) -> None:
        source_links.bind("lia-a", "esun", CARD_KEY, "x", state="active", kind="liabilities")
        debt_api.delete_liability("lia-a", None)
        self.assertEqual(source_links.load()["liabilities"], {})
        api.card_sync_unlink("nope")  # 不存在也不炸


class ApplyCloudTest(_Base):
    def setUp(self) -> None:
        super().setUp()
        runtime.CFG = Ready()  # type: ignore[assignment]
        api.cash_sync_query("esun", {"password": "pw"})

    def test_cards_go_through_liability_put_with_fresh_version(self) -> None:
        with mock.patch.object(runtime, "cloud_write", return_value={"version": 9}) as write, mock.patch.object(runtime, "refresh_cache_after_cloud_write"), mock.patch.object(runtime, "cloud_write_version", return_value=8):
            api.cash_sync_apply("esun", {"keys": [ACCT_KEY], "binds": {ACCT_KEY: "cash-a"}, "cardKeys": [CARD_KEY], "cardBinds": {CARD_KEY: "lia-a"}, "version": 3})
        paths = [c[0][0] for c in write.call_args_list]
        self.assertEqual(paths, ["/api/portfolio/apply", "/api/liabilities/lia-a"])
        put_body = write.call_args_list[1][0][2]
        self.assertEqual(put_body["balance"], 8000.0)
        self.assertEqual(put_body["version"], 8)  # 現金寫入之後重新取的 version
        self.assertEqual(put_body["kind"], "card")
        self.assertEqual(source_links.load()["liabilities"]["lia-a"]["state"], "active")

    def test_card_409_rolls_back_new_link(self) -> None:
        with mock.patch.object(runtime, "cloud_write", side_effect=HTTPException(status_code=409, detail="衝突")), mock.patch.object(runtime, "cloud_write_version", return_value=8):
            with self.assertRaises(HTTPException):
                api.cash_sync_apply("esun", {"cardKeys": [CARD_KEY], "cardBinds": {CARD_KEY: "lia-a"}})
        self.assertEqual(source_links.load()["liabilities"], {})


class PlanWithoutCardsTest(_Base):
    """快照裡的信用卡是 None：plan 照常比對活存，卡片那一段換成 cardsError。"""

    def test_plan_ok_without_cards(self) -> None:
        self.conn.snap = {**SNAP, "cards": None, "cardsError": "這次查不到玉山信用卡帳單（TIMEOUT）"}
        plan = api.cash_sync_plan("esun")
        self.assertTrue(plan["ok"])
        self.assertTrue(plan["items"])
        self.assertNotIn("cards", plan)
        self.assertIn("TIMEOUT", plan["cardsError"])

    def test_snapshot_notes_reach_the_plan(self) -> None:
        self.conn.snap = {**SNAP, "notes": ["本期剩餘應繳是估計"]}
        self.assertEqual(api.cash_sync_plan("esun")["notes"], ["本期剩餘應繳是估計"])
        self.conn.snap = dict(SNAP)
        self.assertNotIn("notes", api.cash_sync_plan("esun"))


if __name__ == "__main__":
    unittest.main()
