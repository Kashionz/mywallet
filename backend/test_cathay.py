"""國泰世華：解析（不當 0、只有台幣、卡片合成一張）與連線流程（OTP 三回合、信任裝置
只在使用者勾了才加、拒絕登入不重送、查完一定登出）。

瀏覽器驅動（cathay_portal）不在這裡跑：換成假的 session、RUN 直接呼叫。
"""

from __future__ import annotations

import json
import tempfile
import time
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

import bank_common
import cathay
import cathay_logic as cl
import cathay_portal as cp
import secret_store
from bank_common import BankUserError

ROWS = [
    {"acctNo": "123456789012", "typeName": "● 活期儲蓄存款", "amounts": ["$12,345", "$12,000"]},
    {"acctNo": "987654321098", "typeName": "活期存款", "amounts": ["$500"]},
]
OVERVIEW_TEXT = (
    "信用卡帳單總覽\n國泰世華 CUBE 卡 VISA\n卡片末四碼：1234\n卡片末四碼：5678\n永久信用額度 TWD 200,000\n"
    "剩餘可用額度 TWD 150,000\n本期應繳金額 TWD 8,888\n繳款截止日 2026/10/15"
)
BILLS = [{"billDate": "2026-09-28", "twdAmount": 9000, "usdAmount": None, "billStatus": "N"}, {"billDate": "2026-08-28", "twdAmount": 5000}]
DETAILS = [
    {
        "billDate": "2026-09-28",
        "sections": [
            {"detailType": "LastBillAmount", "tradeData": [{"consumeDate": "2026/08/28", "transDesc": "上期應繳", "amount": 5000}]},
            {
                "detailType": "Consume",
                "tradeData": [
                    {"consumeDate": "2026/09/20", "transDesc": "全聯福利中心", "amount": 1280, "currency": "TWD"},
                    {"consumeDate": "2026-09-21T12:34:00", "transDesc": "UBER EATS", "amount": 300},
                    {"consumeDate": "2026/09/22", "transDesc": "退貨", "amount": -200},
                    {"consumeDate": "2026/09/23", "transDesc": "零元", "amount": 0},
                ],
            },
        ],
    }
]


class LogicTest(unittest.TestCase):
    def test_deposits_twd_masked(self) -> None:
        rows = cl.deposit_accounts(ROWS, "salt", "t")
        self.assertEqual([(r["label"], r["balance"], r["available"]) for r in rows], [
            ("國泰世華 活期儲蓄存款 …9012", 12345.0, 12000.0),
            ("國泰世華 活期存款 …1098", 500.0, None),
        ])
        self.assertTrue(all(r["currency"] == "TWD" and r["key"].startswith("cathay:") for r in rows))
        self.assertNotIn("123456789012", json.dumps(rows))

    def test_missing_balance_is_an_error_not_zero(self) -> None:
        with self.assertRaises(cl.CathayProtocolError):
            cl.deposit_accounts([{"acctNo": "123456789012", "amounts": []}], "s", "t")
        with self.assertRaises(cl.CathayProtocolError):
            cl.deposit_accounts([{"acctNo": "12", "amounts": ["$1"]}], "s", "t")

    def test_overview_and_card(self) -> None:
        ov = cl.parse_overview(OVERVIEW_TEXT)
        self.assertEqual(ov["cards"], ["1234", "5678"])
        self.assertEqual((ov["unpaid"], ov["paymentDueDate"], ov["creditLimit"], ov["availableCredit"]), (8888.0, "2026-10-15", 200000.0, 150000.0))
        [card] = cl.credit_cards(ov, BILLS, "t")
        self.assertEqual(card["key"], "cathay:card:TWD")
        self.assertEqual((card["remainingDue"], card["remainingDueEstimated"], card["statementAmount"]), (8888.0, False, 9000.0))
        self.assertEqual((card["billingPeriod"], card["statementClosingDate"]), ("2026-09", "2026-09-28"))

    def test_paid_off_is_zero(self) -> None:
        ov = cl.parse_overview("卡片末四碼：1234\n本期無需繳費")
        [card] = cl.credit_cards(ov, BILLS, "t")
        self.assertEqual((card["remainingDue"], card["paidOff"]), (0.0, True))

    def test_unreadable_due_falls_back_to_bill_as_estimate_then_errors(self) -> None:
        ov = cl.parse_overview("卡片末四碼：1234")
        [card] = cl.credit_cards(ov, BILLS, "t")
        self.assertEqual((card["remainingDue"], card["remainingDueEstimated"]), (9000.0, True))
        with self.assertRaises(cl.CathayProtocolError):
            cl.credit_cards(ov, [], "t")

    def test_no_card(self) -> None:
        self.assertEqual(cl.credit_cards(cl.parse_overview("您目前沒有信用卡"), None, "t"), [])

    def test_transactions(self) -> None:
        items = cl.card_transactions(DETAILS)
        self.assertEqual([(i["date"], i["merchant"], i["amount"]) for i in items], [
            ("2026-09-22", "退貨", -200.0),
            ("2026-09-21", "UBER EATS", 300.0),
            ("2026-09-20", "全聯福利中心", 1280.0),
        ])
        self.assertTrue(all(i["status"] == "posted" for i in items))
        self.assertEqual(items[1]["time"], "12:34")
        self.assertEqual(len({i["id"] for i in items}), 3)


class PortalHelpersTest(unittest.TestCase):
    def test_authenticated_urls(self) -> None:
        for url in ("https://www.cathaybk.com.tw/OnlineBanking/", "https://www.cathaybk.com.tw/MyBank/Quicklinks/Home"):
            self.assertTrue(cp.is_authenticated_url(url), url)
        self.assertFalse(cp.is_authenticated_url("https://www.cathaybk.com.tw/MyBank/"))

    def test_desktop_user_agent_is_not_headless(self) -> None:
        ua = cp.desktop_user_agent("140.0.3485.54")
        self.assertNotIn("Headless", ua)
        self.assertIn("Edg/140.0.3485.54", ua)
        self.assertIn("Chrome/140.0.0.0", ua)

    def test_otp_format(self) -> None:
        self.assertEqual(cp.normalize_otp("abcd-123456"), "123456")
        self.assertEqual(cp.normalize_otp(" 1234 "), "1234")
        self.assertIsNone(cp.normalize_otp("12ab"))


class FakeSession:
    def __init__(self, *, login: Any = "ok", otp: Any = None, deposits: Any = None, cards: Any = None, open_error: Any = None) -> None:
        self.calls: list[str] = []
        self._login = login
        self._otp = otp if otp is not None else [{"deviceCookie": {"value": "dev-1"}}]
        self._deposits = deposits if deposits is not None else ROWS
        self._cards = cards if cards is not None else {"overviewText": OVERVIEW_TEXT, "bills": BILLS, "details": DETAILS, "detailErrors": 0}
        self._open_error = open_error
        self.opened_with: Any = "unset"
        self.typed_password: str | None = None
        self.trust: list[bool] = []

    @staticmethod
    def _out(value: Any) -> Any:
        if isinstance(value, BaseException):
            raise value
        return value

    def open(self, device=None):
        self.calls.append("open")
        self.opened_with = device
        if self._open_error:
            raise self._open_error
        return {}

    def login(self, user_id, account, password):
        self.calls.append("login")
        self.typed_password = password
        return self._out(self._login)

    def send_otp(self, channel):
        self.calls.append(f"send:{channel}")

    def submit_otp(self, code, trust):
        self.calls.append(f"otp:{code}")
        self.trust.append(trust)
        nxt = self._otp.pop(0) if len(self._otp) > 1 else self._otp[0]
        return self._out(nxt)

    def deposits(self):
        self.calls.append("deposits")
        return self._out(self._deposits)

    def cards(self):
        self.calls.append("cards")
        return self._out(self._cards)

    def logout(self):
        self.calls.append("logout")

    def close(self):
        self.calls.append("close")


class ConnectorTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.conn = cathay._reset_for_tests(Path(self._tmp.name))
        secret_store.use_backend(secret_store.MemoryBackend())
        self.sessions: list[FakeSession] = []
        self.next: dict[str, Any] = {}
        test = self

        def factory() -> FakeSession:
            s = FakeSession(**test.next)
            test.sessions.append(s)
            return s

        self._patches = [
            mock.patch.object(cathay, "SESSION_FACTORY", factory),
            mock.patch.object(cathay, "RUN", lambda fn: fn()),
            mock.patch.object(cp, "available", lambda: True),
            mock.patch.object(cp, "edge_path", lambda: "edge.exe"),
        ]
        for p in self._patches:
            p.start()

    def tearDown(self) -> None:
        for p in self._patches:
            p.stop()
        self.conn._drop_pending()
        cathay.CONNECTOR = cathay.CathayConnector()
        secret_store.use_backend(None)
        secret_store._backend_resolved = False
        self._tmp.cleanup()

    def fetch(self, pw: str = "secret-pw", **kw: Any) -> dict[str, Any]:
        kw.setdefault("user_id", "a123456789")
        kw.setdefault("account", "user01")
        return self.conn.fetch(pw, salt="s", **kw)

    def step(self, **kw: Any) -> dict[str, Any]:
        return self.conn.fetch("", salt="s", **kw)

    def test_trusted_login_collects_logs_out_and_closes(self) -> None:
        snap = self.fetch()
        s = self.sessions[0]
        self.assertEqual(s.calls, ["open", "login", "deposits", "cards", "logout", "close"])
        self.assertEqual(len(snap["accounts"]), 2)
        self.assertEqual(snap["cards"][0]["remainingDue"], 8888.0)
        self.assertEqual(len(snap["cardTransactions"]["cathay:card:TWD"]["items"]), 3)
        self.assertIn(cathay.UNPOSTED_NOTE, snap["notes"])
        self.assertEqual(secret_store.get(cathay.IDENTITY_KEY), {"userId": "A123456789", "account": "user01"})

    def test_otp_three_rounds_with_trust(self) -> None:
        self.next = {"login": cp.OtpRequired("OTP", "要驗證碼")}
        with self.assertRaises(BankUserError) as c1:
            self.fetch()
        self.assertEqual(c1.exception.code, "CATHAY_OTP_CHANNEL")
        s = self.sessions[0]
        self.assertNotIn("close", s.calls)  # 瀏覽器留著
        with self.assertRaises(BankUserError) as c2:
            self.step(otp_channel="sms")
        self.assertEqual((c2.exception.code, c2.exception.extra), ("CATHAY_OTP_REQUIRED", {"otpChannel": "sms", "otpPrefix": None}))
        snap = self.step(otp="AB-123456", trust_device=True)
        self.assertEqual(len(self.sessions), 1)  # 同一個瀏覽器，沒有再輸入密碼
        self.assertEqual(s.calls, ["open", "login", "send:sms", "otp:AB-123456", "deposits", "cards", "logout", "close"])
        self.assertEqual(s.trust, [True])
        self.assertEqual(secret_store.get(cathay.DEVICE_KEY), {"value": "dev-1"})
        self.assertTrue(snap["accounts"])
        # 下次登入把信任裝置 cookie 放回去
        self.next = {}
        self.fetch()
        self.assertEqual(self.sessions[1].opened_with, {"value": "dev-1"})

    def test_declining_trust_stores_nothing(self) -> None:
        self.next = {"login": cp.OtpRequired("OTP", "要驗證碼"), "otp": [{"deviceCookie": None}]}
        with self.assertRaises(BankUserError):
            self.fetch()
        with self.assertRaises(BankUserError):
            self.step(otp_channel="email")
        self.step(otp="123456", trust_device=False)
        self.assertEqual(self.sessions[0].trust, [False])
        self.assertIsNone(secret_store.get(cathay.DEVICE_KEY))

    def test_wrong_otp_keeps_the_browser_for_another_try(self) -> None:
        self.next = {"login": cp.OtpRequired("OTP", "要驗證碼"), "otp": [cp.OtpInvalid("INVALID", "驗證碼錯誤"), {"deviceCookie": None}]}
        with self.assertRaises(BankUserError):
            self.fetch()
        with self.assertRaises(BankUserError):
            self.step(otp_channel="sms")
        with self.assertRaises(BankUserError) as bad:
            self.step(otp="111111")
        self.assertEqual(bad.exception.code, "CATHAY_OTP_INVALID")
        self.assertNotIn("close", self.sessions[0].calls)
        snap = self.step(otp="222222")
        self.assertTrue(snap["accounts"])

    def test_otp_cap_closes_browser_and_persists_cooldown(self) -> None:
        self.next = {"login": cp.OtpRequired("OTP", "要驗證碼"), "otp": [cp.OtpInvalid("INVALID", "錯誤")] * 3}
        with self.assertRaises(BankUserError): self.fetch()
        with self.assertRaises(BankUserError): self.step(otp_channel="sms")
        for _ in range(3):
            with self.assertRaises(BankUserError): self.step(otp="000000", trust_device=True)
        session = self.sessions[0]
        self.assertEqual(session.calls.count("otp:000000"), 3)
        self.assertIn("close", session.calls)
        self.assertIsNone(secret_store.get(cathay.DEVICE_KEY))
        fresh = cathay.CathayConnector()
        fresh.state = self.conn.state
        for connector in (self.conn, fresh):
            with self.assertRaises(BankUserError) as error:
                connector.fetch("placeholder-password", user_id="A123456789", account="placeholder", salt="s")
            self.assertEqual(error.exception.status, 429)
        self.assertEqual(len(self.sessions), 1)

    def test_otp_after_the_browser_expired_starts_over(self) -> None:
        self.next = {"login": cp.OtpRequired("OTP", "要驗證碼")}
        with self.assertRaises(BankUserError):
            self.fetch()
        session, _, phase, channel = self.conn._pending  # type: ignore[misc]
        self.conn._pending = (session, time.time() - 1, phase, channel)
        with self.assertRaises(BankUserError) as ctx:
            self.step(otp_channel="sms")
        self.assertEqual(ctx.exception.code, "CATHAY_NEEDS_QUERY")
        self.assertIn("close", self.sessions[0].calls)

    def test_rejected_login_is_never_resent(self) -> None:
        self.next = {"login": cp.LoginRejected("REJECTED", "密碼錯誤")}
        with self.assertRaises(BankUserError) as ctx:
            self.fetch()
        self.assertEqual(ctx.exception.code, "CATHAY_LOGIN_REJECTED")
        self.assertIn("不會自動重送", str(ctx.exception))
        self.assertEqual(self.sessions[0].calls.count("login"), 1)
        self.assertIn("close", self.sessions[0].calls)

    def test_two_step_upgrade_prompt_is_left_to_the_user(self) -> None:
        self.next = {"login": cp.VerificationRequired("TWO_STEP", "國泰要求先啟用「登入兩步驟驗證」", "登入")}
        with self.assertRaises(BankUserError) as ctx:
            self.fetch()
        self.assertEqual(ctx.exception.code, "CATHAY_VERIFICATION")
        self.assertIn("兩步驟驗證", str(ctx.exception))
        self.assertIn("close", self.sessions[0].calls)
        self.assertFalse(self.conn.status()["broken"])  # 不是改版，完成設定後直接可以再查

    def test_changed_login_page_stops_without_typing_but_does_not_pause(self) -> None:
        self.next = {"open_error": cp.PortalError("SITE_CHANGED", "缺 #CustID", cp.STEP_LOGIN_PAGE)}
        with self.assertRaises(BankUserError) as ctx:
            self.fetch()
        self.assertIn("沒有送出你的帳號密碼", str(ctx.exception))
        self.assertIsNone(self.sessions[0].typed_password)
        # 登入頁還沒輸入任何東西：不暫停，下次查詢再檢查一次
        self.assertFalse(self.conn.status()["broken"])
        self.next = {}
        snap = self.fetch()
        self.assertEqual(len(snap["accounts"]), 2)
        self.assertFalse(self.conn.state.load()["broken"])

    def test_login_page_timeout_is_not_a_site_change(self) -> None:
        self.next = {"open_error": cp.PortalError("TIMEOUT", "國泰網銀登入頁載入逾時，請稍後再試", cp.STEP_LOGIN_PAGE)}
        with self.assertRaises(BankUserError) as ctx:
            self.fetch()
        self.assertEqual(ctx.exception.code, "TIMEOUT")
        self.assertNotIn("暫停", str(ctx.exception))
        self.assertFalse(self.conn.state.load()["broken"])

    def test_changed_data_page_after_login_pauses_then_retries_after_cooldown(self) -> None:
        self.next = {"deposits": [{"acctNo": "123456789012", "amounts": []}]}  # 讀得到帳號、讀不到餘額
        with self.assertRaises(BankUserError) as ctx:
            self.fetch()
        self.assertIn("已暫停連線", str(ctx.exception))
        self.assertTrue(self.conn.status()["broken"])
        self.next = {}
        with self.assertRaises(BankUserError) as again:
            self.fetch()
        self.assertEqual(again.exception.code, "BROKEN")
        self.assertEqual(len(self.sessions), 1)  # 暫停期間不開瀏覽器、不送帳密
        st = self.conn.state.load()
        st["brokenAt"] = time.time() - bank_common.BROKEN_COOLDOWN - 1
        self.conn.state.save(st)
        self.assertFalse(self.conn.status()["broken"])
        self.assertEqual(len(self.fetch()["accounts"]), 2)

    def test_unrecognised_otp_page_does_not_pause_and_records_shape(self) -> None:
        self.next = {"login": cp.OtpRequired("OTP", "要驗證碼", "登入")}
        with self.assertRaises(BankUserError):
            self.fetch()
        diag = {"path": "/MyBank/", "buttons": [{"tag": "button", "text": "寄到x@x"}]}
        err = cp.PortalError("SITE_CHANGED", "找不到「寄到Email」的按鈕", "寄驗證碼", diag)
        with mock.patch.object(FakeSession, "send_otp", side_effect=err):
            with self.assertRaises(BankUserError) as ctx:
                self.step(otp_channel="email")
        msg = str(ctx.exception)
        self.assertIn("找不到「寄到Email」的按鈕", msg)
        self.assertIn("重新查詢", msg)
        self.assertNotIn("暫停", msg)
        self.assertNotIn("（國泰", msg)  # 不再把同一句話套兩層括號
        self.assertFalse(self.conn.status()["broken"])
        st = self.conn.state.load()
        self.assertEqual(st["diag"]["step"], "寄驗證碼")
        self.assertEqual(st["diag"]["buttons"][0]["text"], "寄到x@x")
        self.next = {}
        self.assertEqual(len(self.fetch()["accounts"]), 2)  # 馬上可以再試

    def test_otp_sent_without_visible_input_still_waits_for_the_code(self) -> None:
        self.next = {"login": cp.OtpRequired("OTP", "要驗證碼", "登入")}
        with self.assertRaises(BankUserError):
            self.fetch()
        with mock.patch.object(FakeSession, "send_otp", return_value={"inputSeen": False, "diag": {"path": "/x"}}):
            with self.assertRaises(BankUserError) as ctx:
                self.step(otp_channel="email")
        self.assertEqual(ctx.exception.code, "CATHAY_OTP_REQUIRED")
        self.assertIn("收到驗證碼的話照樣輸入", str(ctx.exception))
        self.assertEqual(self.conn.status()["pendingOtp"], "code")  # 瀏覽器還開著，那封信沒作廢
        self.assertNotIn("close", self.sessions[0].calls)
        self.assertEqual(self.conn.state.load()["diag"]["step"], "寄驗證碼後沒有輸入欄")
        snap = self.step(otp="123456")
        self.assertEqual(len(snap["accounts"]), 2)

    def test_raw_browser_error_is_explained_not_unexpected(self) -> None:
        class TimeoutError(Exception):  # 模擬 Playwright 的例外（名字一樣、不是我們的類別）
            pass

        self.next = {"login": cp.OtpRequired("OTP", "要驗證碼", "登入"), "otp": [TimeoutError('Page.fill: Timeout 30000ms exceeded.\nCall log: <input value="">')]}
        with self.assertRaises(BankUserError):
            self.fetch()
        with self.assertRaises(BankUserError):
            self.step(otp_channel="email")
        with self.assertRaises(BankUserError) as ctx:
            self.step(otp="123456")
        self.assertEqual(ctx.exception.code, "BROWSER")
        self.assertIn("TimeoutError: Page.fill", str(ctx.exception))
        self.assertNotIn("Call log", str(ctx.exception))  # 只留第一行，不帶頁面 HTML
        self.assertIn("close", self.sessions[0].calls)

    def test_page_prefix_is_passed_to_the_ui_and_kept_on_retry(self) -> None:
        self.next = {"login": cp.OtpRequired("OTP", "要驗證碼", "登入"), "otp": [cp.OtpInvalid("INVALID", "驗證碼錯誤"), {"deviceCookie": None}]}
        with self.assertRaises(BankUserError):
            self.fetch()
        with mock.patch.object(FakeSession, "send_otp", return_value={"inputSeen": True, "prefix": "QWER"}):
            with self.assertRaises(BankUserError) as sent:
                self.step(otp_channel="email")
        self.assertEqual(sent.exception.extra, {"otpChannel": "email", "otpPrefix": "QWER"})
        self.assertIn("QWER", str(sent.exception))
        self.sessions[0].otp_prefix = "QWER"
        with self.assertRaises(BankUserError) as wrong:
            self.step(otp="111111")
        self.assertEqual(wrong.exception.extra["otpPrefix"], "QWER")

    def test_forget_clears_pause(self) -> None:
        self.conn.state.record_error("SITE_CHANGED", "x", broken=True, stage="驗證碼")
        self.assertTrue(self.conn.status()["broken"])
        self.assertFalse(self.conn.forget()["broken"])

    def test_old_state_file_pause_is_lifted_by_protocol_bump(self) -> None:
        self.conn.state.path.write_text(json.dumps({"broken": True, "protocolRev": 1, "lastErrorAt": time.time()}), encoding="utf-8")
        self.assertFalse(self.conn.status()["broken"])

    def test_deposit_failure_fails_the_query(self) -> None:
        self.next = {"deposits": cp.PortalError("NO_DEPOSITS", "存款總覽頁找不到任何帳號", "查存款")}
        with self.assertRaises(BankUserError) as ctx:
            self.fetch()
        self.assertIn("查存款", str(ctx.exception))
        self.assertIn("logout", self.sessions[0].calls)

    def test_card_failure_keeps_deposits(self) -> None:
        self.next = {"cards": cp.PortalError("NO_JWT", "國泰的信用卡帳單 API 沒有回應資料", "查信用卡帳單")}
        snap = self.fetch()
        self.assertEqual(len(snap["accounts"]), 2)
        self.assertIsNone(snap["cards"])
        self.assertIn("存款照常更新", snap["cardsError"])

    def test_no_card_means_no_card_liability(self) -> None:
        self.next = {"cards": {"overviewText": "查無信用卡", "bills": None, "details": None, "detailErrors": 0}}
        snap = self.fetch()
        self.assertEqual(snap["cards"], [])
        self.assertEqual(snap["cardTransactions"], {})

    def test_switching_identity_drops_the_trusted_device(self) -> None:
        secret_store.put(cathay.IDENTITY_KEY, {"userId": "A123456789", "account": "user01"})
        secret_store.put(cathay.DEVICE_KEY, {"value": "dev-old"})
        self.fetch(user_id="B123456789", account="other")
        self.assertIsNone(self.sessions[0].opened_with)

    def test_first_time_snapshot_asks_for_identity(self) -> None:
        with self.assertRaises(BankUserError) as ctx:
            self.conn.snapshot()
        self.assertEqual(ctx.exception.code, "CATHAY_NEEDS_IDENTITY")
        self.assertNotIn("過期", str(ctx.exception))

    def test_forget_clears_identity_and_device(self) -> None:
        self.fetch()
        secret_store.put(cathay.DEVICE_KEY, {"value": "dev-1"})
        self.conn.forget()
        self.assertIsNone(secret_store.get(cathay.IDENTITY_KEY))
        self.assertIsNone(secret_store.get(cathay.DEVICE_KEY))


if __name__ == "__main__":
    unittest.main()
