"""玉山新版網銀：解析（不當 0、外幣多幣別、卡片剩餘應繳是估計）與連線流程
（重複登入要使用者確認、拒絕登入不重送、信用卡查不到不擋存款）。

瀏覽器驅動（esun_portal）不在這裡跑：換成假的 session、RUN 直接呼叫。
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
import card_transactions
import expenses
import esun
import esun_logic as el
import esun_portal as ep
import runtime
import secret_store
import source_links
from bank_common import BankUserError

TW = {
    "demandDeptAcc": "0808123456789012",
    "accountAlias": "薪轉",
    "twCurrInfo": {"realBalance": "12,345"},
    "twAccountList": [
        {"accountNo": "0808123456789012", "accountAlias": "薪轉"},
        {"accountNo": "0808999988887777", "accountAlias": "存錢"},
    ],
}
TW2 = {"demandDeptAcc": "0808999988887777", "twCurrInfo": {"realBalance": 500}, "twAccountList": TW["twAccountList"]}
FR = {
    "demandDeptAcc": "0808555566664656",
    "currInfoList": [{"currency": "USD", "totalAmount": "1,234.56"}, {"currency": "jpy", "totalAmount": "10000"}],
    "frAccountList": [{"accountNo": "0808555566664656", "accountAlias": "外幣"}],
}
OVERVIEW = {
    "currentStatement": [{"currency": "TWD", "totalAmountDue": "6,000", "minimumAmountDue": "600"}],
    "currentStatementPaymentDueDate": "2026/10/15",
    "nextStatement": [{"currency": "TWD", "unpostedAmount": "1,500"}],
}
BILL = {
    "billDate": "2026/09/28",
    "paymentDueDate": "2026/10/15",
    "isBillPaidShow": "N",
    "billTotalInfoList": [{"billTotalCurrency": "TWD", "billTotalAmount": "6000"}],
    "minimumPaymentInfoList": [{"minimumPaymentAmount": "600"}],
}


class LogicTest(unittest.TestCase):
    def test_deposits_tw_and_fr(self) -> None:
        rows = el.deposit_accounts([TW, TW2], [FR], "salt", "t")
        self.assertEqual([(r["currency"], r["balance"], r["last4"]) for r in rows], [
            ("TWD", 12345.0, "9012"), ("TWD", 500.0, "7777"), ("USD", 1234.56, "4656"), ("JPY", 10000.0, "4656"),
        ])
        self.assertEqual(rows[0]["label"], "玉山銀行 薪轉 …9012")
        self.assertEqual(rows[1]["label"], "玉山銀行 存錢 …7777")
        self.assertEqual(rows[2]["label"], "玉山銀行 外幣 …4656（USD）")
        self.assertIsNone(rows[0]["available"])
        # 完整帳號不出現在任何欄位
        self.assertNotIn("0808123456789012", json.dumps(rows))

    def test_key_is_the_same_as_the_old_site(self) -> None:
        # 改接新版前後，同一個帳號＋幣別的 key 不變：已經綁好的現金列不必重綁
        self.assertEqual(el.account_key("0808123456789012", "TWD", "salt"), el.deposit_accounts([TW], [], "salt", "t")[0]["key"])

    def test_missing_balance_is_an_error_not_zero(self) -> None:
        with self.assertRaises(el.EsunProtocolError):
            el.deposit_accounts([{**TW, "twCurrInfo": {}}], [], "s", "t")
        with self.assertRaises(el.EsunProtocolError):
            el.deposit_accounts([], [{**FR, "currInfoList": [{"currency": "USD"}]}], "s", "t")
        with self.assertRaises(el.EsunProtocolError):
            el.deposit_accounts([{**TW, "demandDeptAcc": ""}], [], "s", "t")

    def test_empty_foreign_account_is_not_fabricated(self) -> None:
        self.assertEqual(el.deposit_accounts([], [{**FR, "currInfoList": []}], "s", "t"), [])

    def test_card_unpaid_statement_is_the_remaining_due(self) -> None:
        [card] = el.credit_cards(OVERVIEW, BILL, "202609", ["4311********1204"], "t")
        self.assertEqual(card["statementAmount"], 6000.0)
        self.assertEqual(card["remainingDue"], 6000.0)
        self.assertTrue(card["remainingDueEstimated"])
        self.assertEqual(card["minimumPayment"], 600.0)
        self.assertEqual(card["paymentDueDate"], "2026-10-15")
        self.assertEqual(card["statementClosingDate"], "2026-09-28")
        self.assertEqual(card["billingPeriod"], "2026-09")
        self.assertEqual(card["outstanding"], 7500.0)
        self.assertEqual(card["cards"], ["1204"])

    def test_real_bill_shape_yyyymmdd(self) -> None:
        bill = {**BILL, "billDate": "20260918", "paymentDueDate": "20261008", "isBillPaidShow": False}
        [card] = el.credit_cards(None, bill, "202609", [], "t")
        self.assertEqual((card["paymentDueDate"], card["statementClosingDate"]), ("2026-10-08", "2026-09-18"))
        self.assertEqual(card["remainingDue"], 6000.0)

    def test_card_paid_off_is_zero_and_works_without_overview(self) -> None:
        [card] = el.credit_cards(None, {**BILL, "isBillPaidShow": "Y"}, "11509", [], "t")
        self.assertEqual(card["remainingDue"], 0.0)
        self.assertEqual(card["billingPeriod"], "2026-09")  # 民國期別

    def test_no_bill_at_all_is_no_card(self) -> None:
        self.assertEqual(el.credit_cards(None, None, None, [], "t"), [])

    def test_overview_unposted_problem_names_fields_not_values(self) -> None:
        self.assertIsNone(el.overview_unposted_problem(OVERVIEW, None))
        self.assertIn("沒有回應（TIMEOUT）", el.overview_unposted_problem(None, "TIMEOUT"))
        why = el.overview_unposted_problem({"currentStatement": [], "cardList": [{"x": 1}]}, None)
        self.assertIn("nextStatement", why)
        self.assertIn("cardList", why)
        why2 = el.overview_unposted_problem({"nextStatement": [{"currency": "TWD", "amount": "123"}]}, None)
        self.assertIn("unpostedAmount", why2)
        self.assertNotIn("123", why2)

    def test_shape_keeps_no_values(self) -> None:
        out = el.shape({"billDate": "2026/09/28", "amt": 6000, "cardNo": "4311********1204", "name": "玉山", "list": [{"a": 1}, {"a": 2}]})
        self.assertEqual(out["billDate"], "9999/99/99")
        self.assertEqual(out["amt"], "num")
        self.assertEqual(out["cardNo"], "9999********9999")
        self.assertEqual(out["name"], "字字")
        self.assertEqual(out["list"], [{"a": "num"}, "×2"])
        self.assertNotIn("2026", json.dumps(out))

    def test_dates(self) -> None:
        self.assertEqual(el.portal_date("1151015"), "2026-10-15")
        self.assertEqual(el.portal_date("20261008"), "2026-10-08")  # 帳單摘要實際的格式
        self.assertEqual(el.portal_date("01151015"), "2026-10-15")  # 民國 8 碼（前面補 0）不能被當成西元
        self.assertEqual(el.portal_date("2026-10-05"), "2026-10-05")
        self.assertIsNone(el.portal_date(""))


class FakeSession:
    """代替 esun_portal.PortalSession：依設定回應，記錄每個動作。"""

    def __init__(self, *, login: Any = "ok", confirm: Any = "ok", deposits: Any = None, cards: Any = None, open_error: Any = None) -> None:
        self.calls: list[str] = []
        self._login, self._confirm = login, confirm
        self._deposits = deposits if deposits is not None else {"tw": [TW], "fr": [FR], "frError": None}
        self._cards = cards if cards is not None else {"overview": OVERVIEW, "bill": BILL, "period": "202609", "cardNos": []}
        self._open_error = open_error
        self.typed_password: str | None = None
        self.closed = False

    @staticmethod
    def _out(value: Any) -> Any:
        if isinstance(value, BaseException):
            raise value
        return value

    def open(self) -> dict[str, Any]:
        self.calls.append("open")
        if self._open_error:
            raise self._open_error
        return {"onPortal": True, "missing": []}

    def login(self, user_id: str, account: str, password: str) -> str:
        self.calls.append("login")
        self.typed_password = password
        return self._out(self._login)

    def confirm(self) -> str:
        self.calls.append("confirm")
        return self._out(self._confirm)

    def deposits(self) -> Any:
        self.calls.append("deposits")
        return self._out(self._deposits)

    def cards(self) -> Any:
        self.calls.append("cards")
        return self._out(self._cards)

    def close(self) -> None:
        self.calls.append("close")
        self.closed = True


class ConnectorTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.conn = esun._reset_for_tests(Path(self._tmp.name))
        secret_store.use_backend(secret_store.MemoryBackend())
        self.sessions: list[FakeSession] = []
        self.next: dict[str, Any] = {}
        test = self

        def factory() -> FakeSession:
            s = FakeSession(**test.next)
            test.sessions.append(s)
            return s

        self._patches = [
            mock.patch.object(esun, "SESSION_FACTORY", factory),
            mock.patch.object(esun, "RUN", lambda fn: fn()),
            mock.patch.object(ep, "available", lambda: True),
            mock.patch.object(ep, "edge_path", lambda: "edge.exe"),
        ]
        for p in self._patches:
            p.start()

    def tearDown(self) -> None:
        for p in self._patches:
            p.stop()
        self.conn._drop_pending()
        esun.CONNECTOR = esun.EsunConnector()
        secret_store.use_backend(None)
        secret_store._backend_resolved = False
        self._tmp.cleanup()

    def fetch(self, pw: str = "secret-pw", **kw: Any) -> dict[str, Any]:
        kw.setdefault("user_id", "a123456789")
        kw.setdefault("account", "user01")
        return self.conn.fetch(pw, salt="s", **kw)

    def test_success_snapshot_closes_browser_and_never_stores_password(self) -> None:
        snap = self.fetch()
        self.assertEqual(len(snap["accounts"]), 3)
        self.assertEqual(snap["cards"][0]["remainingDue"], 6000.0)
        self.assertIsNone(snap["cardsError"])
        self.assertIn(esun.CARDS_ESTIMATE_NOTE, snap["notes"])
        self.assertEqual(snap["cards"][0]["unpostedAmount"], 1500.0)
        self.assertFalse(any("下期未入帳" in n for n in snap["notes"]))
        diag = self.conn.state.load()["diag"]
        self.assertEqual(diag["bill"]["billDate"], "9999/99/99")
        self.assertTrue(diag["parsed"]["paymentDueDate"])
        self.assertNotIn("6000", json.dumps(diag))
        self.assertEqual(self.sessions[0].calls, ["open", "login", "deposits", "cards", "close"])
        self.assertIs(self.conn.snapshot(), snap)
        self.assertEqual(secret_store.get(esun.IDENTITY_KEY), {"userId": "A123456789", "account": "user01"})
        self.assertNotIn("secret-pw", json.dumps(secret_store._backend.items if hasattr(secret_store._backend, "items") else {}, default=str))

    def test_duplicate_login_waits_for_the_user_then_confirms_on_the_same_page(self) -> None:
        self.next = {"login": ep.ConfirmRequired("9005", "", "登入")}
        with self.assertRaises(BankUserError) as ctx:
            self.fetch()
        self.assertEqual(ctx.exception.code, "ESUN_CONFIRM_REQUIRED")
        first = self.sessions[0]
        self.assertFalse(first.closed)  # 瀏覽器留著等確認
        self.assertNotIn("confirm", first.calls)  # 沒有自動按
        self.assertEqual(self.conn.status()["pendingConfirm"], "duplicate-login")
        # 使用者按「確認並繼續」：不必再輸入密碼、不開新的瀏覽器
        snap = self.conn.fetch("", confirm=True, salt="s")
        self.assertEqual(len(self.sessions), 1)
        self.assertEqual(first.calls, ["open", "login", "confirm", "deposits", "cards", "close"])
        self.assertEqual(len(snap["accounts"]), 3)
        self.assertIsNone(self.conn.status()["pendingConfirm"])

    def test_confirm_after_the_browser_expired_asks_to_start_over(self) -> None:
        self.next = {"login": ep.ConfirmRequired("9005", "", "登入")}
        with self.assertRaises(BankUserError):
            self.fetch()
        self.conn._pending = (self.conn._pending[0], time.time() - 1)  # type: ignore[index]
        with self.assertRaises(BankUserError) as ctx:
            self.conn.fetch("", confirm=True, salt="s")
        self.assertEqual(ctx.exception.code, "ESUN_NEEDS_QUERY")
        self.assertTrue(self.sessions[0].closed)
        self.assertNotIn("confirm", self.sessions[0].calls)

    def test_rejected_login_is_reported_and_never_resent(self) -> None:
        self.next = {"login": ep.LoginRejected("1234", "密碼錯誤", "登入")}
        with self.assertRaises(BankUserError) as ctx:
            self.fetch()
        self.assertEqual(ctx.exception.code, "ESUN_LOGIN_REJECTED")
        self.assertIn("1234", str(ctx.exception))
        self.assertIn("密碼錯誤", str(ctx.exception))
        self.assertIn("不會自動重送", str(ctx.exception))
        self.assertEqual(self.sessions[0].calls.count("login"), 1)
        self.assertTrue(self.sessions[0].closed)

    def test_verification_page_after_login(self) -> None:
        self.next = {"login": ep.VerificationRequired("VERIFY", "請輸入簡訊驗證碼", "登入")}
        with self.assertRaises(BankUserError) as ctx:
            self.fetch()
        self.assertEqual(ctx.exception.code, "ESUN_VERIFICATION")
        self.assertIn("簡訊驗證碼", str(ctx.exception))

    def test_login_page_changed_stops_before_typing_without_pausing(self) -> None:
        self.next = {"open_error": ep.PortalError("SITE_CHANGED", "缺 input[name=\"id\"]", "開啟登入頁")}
        with self.assertRaises(BankUserError) as ctx:
            self.fetch()
        self.assertEqual(ctx.exception.code, "SITE_CHANGED")
        self.assertIn("沒有送出你的帳號密碼", str(ctx.exception))
        self.assertIsNone(self.sessions[0].typed_password)
        # 登入頁壞掉不暫停：沒輸入任何東西，下次查詢開頁時再檢查一次
        self.assertFalse(self.conn.status()["broken"])
        with self.assertRaises(BankUserError) as again:
            self.conn.snapshot()
        self.assertEqual(again.exception.code, "ESUN_NEEDS_QUERY")

    def test_missing_overview_is_explained(self) -> None:
        self.next = {"cards": {"overview": None, "overviewError": "9999：系統忙碌", "bill": BILL, "period": "202609", "cardNos": []}}
        snap = self.fetch()
        self.assertIsNone(snap["cards"][0]["unpostedAmount"])
        self.assertTrue(any("下期未入帳" in n and "9999" in n for n in snap["notes"]))

    def test_card_failure_keeps_deposits(self) -> None:
        self.next = {"cards": ep.PortalError("TIMEOUT", "信用卡網站沒有準備好", "查信用卡帳單")}
        snap = self.fetch()
        self.assertEqual(len(snap["accounts"]), 3)
        self.assertIsNone(snap["cards"])
        self.assertIn("存款照常更新", snap["cardsError"])
        # 卡在哪一步要講出來，不能只有 TIMEOUT
        self.assertIn("信用卡網站沒有準備好", snap["cardsError"])

    def test_deposit_failure_fails_the_whole_query(self) -> None:
        self.next = {"deposits": ep.PortalError("9999", "", "查台幣存款")}
        with self.assertRaises(BankUserError) as ctx:
            self.fetch()
        self.assertIn("查台幣存款", str(ctx.exception))
        self.assertIsNone(self.conn._snapshot)

    def test_foreign_deposits_unavailable_is_said(self) -> None:
        self.next = {"deposits": {"tw": [TW], "fr": [], "frError": "8001"}}
        snap = self.fetch()
        self.assertEqual([a["currency"] for a in snap["accounts"]], ["TWD"])
        self.assertTrue(any("外幣存款這次查不到" in n for n in snap["notes"]))

    # 同步畫面一打開就會問 snapshot()：「還沒查過」跟「查過但過期」要講不同的話
    def test_first_time_without_identity_asks_for_everything(self) -> None:
        with self.assertRaises(BankUserError) as ctx:
            self.conn.snapshot()
        self.assertEqual(ctx.exception.code, "ESUN_NEEDS_IDENTITY")
        self.assertNotIn("過期", str(ctx.exception))

    def test_first_time_with_identity_asks_for_password_not_expired(self) -> None:
        secret_store.put(esun.IDENTITY_KEY, {"userId": "A123456789", "account": "user01"})
        with self.assertRaises(BankUserError) as ctx:
            self.conn.snapshot()
        self.assertEqual(ctx.exception.code, "ESUN_NEEDS_QUERY")
        self.assertNotIn("過期", str(ctx.exception))

    def test_stale_snapshot_says_expired(self) -> None:
        self.conn._snapshot = {"fetchedAt": time.time() - bank_common.SNAPSHOT_TTL - 1, "accounts": [], "cards": []}
        with self.assertRaises(BankUserError) as ctx:
            self.conn.snapshot()
        self.assertIn("過期", str(ctx.exception))


class PortalHelpersTest(unittest.TestCase):
    def test_mask_hides_id_numbers(self) -> None:
        self.assertEqual(ep.mask("A123456789 登入失敗"), "A1******89 登入失敗")

    def test_whitelist_blocks_other_paths(self) -> None:
        s = ep.PortalSession()
        with self.assertRaises(ep.PortalError) as ctx:
            s.portal("mib-xyz-portal/transfer/doTransfer", {})
        self.assertEqual(ctx.exception.code, "FORBIDDEN_PATH")


HISTORY_PAGE = {
    "rtnCode": "S",
    "cursor": 0,
    "transList": [
        {
            "year": "115",
            "month": "1",
            "transDetailList": [
                {"merchantName": "全聯福利中心", "transMonthDay": "0105", "postingMonthDay": "0107", "paymentAmount": "1,280", "paymentCurrency": "TWD", "cardNo": "4311********1204", "status": "Y"},
                # 1 月帳單裡的 12/30：是前一年
                {"merchantName": "AMAZON", "transTime": "12/30 21:05:11", "postingMonthDay": "0102", "paymentAmount": 3200, "paymentCurrency": "TWD", "transCurrency": "USD", "transAmount": 99.5, "cardNo": "4311********1204"},
                {"merchantName": "退貨", "transMonthDay": "0106", "paymentAmount": 500, "positiveTrans": False},
                {"merchantName": "壞資料", "transMonthDay": "0106"},
            ],
        }
    ],
}
REALTIME = {
    "rtnCode": "S",
    "transList": [
        {
            "transDetailList": [
                {"merchantName": "LINEPAY*咖啡", "transTime": "01/20 08:15:00", "amount": 85, "cardNo": "4311********1204"},
                # 已經在明細裡了（即時紀錄用的是支付通道名稱）：不重複
                {"merchantName": "PXPAY*全聯", "transMonthDay": "0105", "amount": 1280},
            ]
        }
    ],
}


class TransactionsLogicTest(unittest.TestCase):
    def test_history_and_realtime_merge_newest_first(self) -> None:
        items = el.card_transactions([HISTORY_PAGE], REALTIME, "2026-01-21")
        self.assertEqual(
            [(i["date"], i["merchant"], i["amount"], i["status"]) for i in items],
            [
                ("2026-01-20", "LINEPAY*咖啡", 85.0, "unposted"),
                ("2026-01-06", "退貨", -500.0, "posted"),
                ("2026-01-05", "全聯福利中心", 1280.0, "posted"),
                ("2025-12-30", "AMAZON", 3200.0, "posted"),
            ],
        )
        amazon = items[3]
        self.assertEqual((amazon["foreignAmount"], amazon["foreignCurrency"]), (99.5, "USD"))
        self.assertEqual(amazon["postingDate"], "2026-01-02")
        self.assertEqual(amazon["time"], "21:05")
        self.assertEqual(amazon["card"], "1204")
        self.assertIsNone(items[0]["postingDate"])
        self.assertEqual(len({i["id"] for i in items}), 4)

    def test_realtime_without_year_is_never_in_the_future(self) -> None:
        body = {"transList": [{"transDetailList": [{"merchantName": "x", "transMonthDay": "1231", "amount": 1}]}]}
        [item] = el.card_transactions(None, body, "2026-01-02")
        self.assertEqual(item["date"], "2025-12-31")

    def test_realtime_matches_posted_one_to_one(self) -> None:
        page = {"transList": [{"year": "2026", "month": "1", "transDetailList": [{"merchantName": "販賣機", "transMonthDay": "0105", "paymentAmount": 20}]}]}
        rt = {"transList": [{"transDetailList": [{"merchantName": "x", "transMonthDay": "0105", "amount": 20}] * 2}]}
        items = el.card_transactions([page], rt, "2026-01-21")
        self.assertEqual(sorted(i["status"] for i in items), ["posted", "unposted"])

    def test_authorization_matches_a_later_posting(self) -> None:
        # 實測：9/11 授權的 5,190 在 9/17 入帳；授權 9/20 的 3,200 還沒入帳
        page = {"transList": [{"year": "2026", "month": "9", "transDetailList": [
            {"merchantName": "特店A", "transMonthDay": "0917", "paymentAmount": 5190},
            {"merchantName": "特店B", "transMonthDay": "0930", "paymentAmount": 100},
        ]}]}
        rt = {"transList": [{"transDetailList": [
            {"merchantName": "LINEPAY*A", "transMonthDay": "0911", "amount": 5190},
            {"merchantName": "X", "transMonthDay": "0920", "amount": 3200},
            # 入帳比授權早不可能是同一筆；晚超過 10 天也不算
            {"merchantName": "Y", "transMonthDay": "0918", "amount": 100},
        ]}]}
        items = el.card_transactions([page], rt, "2026-10-01")
        un = sorted((i["date"], i["amount"]) for i in items if i["status"] == "unposted")
        self.assertEqual(un, [("2026-09-18", 100.0), ("2026-09-20", 3200.0)])

    def test_unbilled_list_replaces_realtime_authorizations(self) -> None:
        unbilled = {"transList": [{"year": "2026", "month": "09", "transDetailList": [
            {"merchantName": "特店C", "transMonthDay": "0922", "paymentAmount": 1200, "paymentCurrency": "TWD", "cardNo": "4311-xxxx-xxxx-1271"},
            {"merchantName": "退款", "transMonthDay": "0924", "paymentAmount": -350, "paymentCurrency": "TWD"},
        ]}]}
        items = el.card_transactions([HISTORY_PAGE], REALTIME, "2026-09-25", unbilled)
        un = sorted((i["date"], i["amount"], i["card"]) for i in items if i["status"] == "unposted")
        self.assertEqual(un, [("2026-09-22", 1200.0, "1271"), ("2026-09-24", -350.0, None)])
        # 授權紀錄（LINEPAY*咖啡）不再出現
        self.assertFalse(any(i["merchant"] == "LINEPAY*咖啡" for i in items))

    def test_unbilled_repeated_month_group_counts_once(self) -> None:
        # 實測：未入帳刷卡明細把 9 月那組列了兩遍；分期（原始消費月）只有一份
        sep = {"year": "2026", "month": "09", "transDetailList": [
            {"merchantName": "A", "transMonthDay": "0920", "paymentAmount": 3200},
            {"merchantName": "B", "transMonthDay": "0921", "paymentAmount": 350},
            {"merchantName": "B", "transMonthDay": "0921", "paymentAmount": 350},  # 同組內重複：真的兩筆
        ]}
        inst = {"year": "2026", "month": "06", "transDetailList": [{"merchantName": "帳單消費分期", "transMonthDay": "0625", "paymentAmount": 7355}]}
        unbilled = {"transList": [sep, inst, dict(sep)]}
        items = el.card_transactions(None, None, "2026-09-25", unbilled)
        self.assertEqual(sorted(i["amount"] for i in items), [350.0, 350.0, 3200.0, 7355.0])
        self.assertTrue(all("_group" not in i for i in items))

    def test_unbilled_group_concatenated_twice_is_halved(self) -> None:
        # 實測：9 月分組 = 同一份列串接兩遍（350 元 4 列 = 實際 2 筆）
        once = [
            {"merchantName": "A", "transMonthDay": "0920", "paymentAmount": 3200},
            {"merchantName": "B", "transMonthDay": "0923", "paymentAmount": 350},
            {"merchantName": "B", "transMonthDay": "0923", "paymentAmount": 350},
        ]
        unbilled = {"transList": [{"year": "2026", "month": "09", "transDetailList": once + once}]}
        items = el.card_transactions(None, None, "2026-09-25", unbilled)
        self.assertEqual(sorted(i["amount"] for i in items), [350.0, 350.0, 3200.0])
        # 有一種是奇數次：不是串接兩遍，原樣保留
        odd = {"transList": [{"year": "2026", "month": "09", "transDetailList": once + once[:2]}]}
        self.assertEqual(len(el.card_transactions(None, None, "2026-09-25", odd)), 5)

    def test_history_unposted_rows_are_not_counted_again_when_unbilled_is_there(self) -> None:
        # 2026-09 實測：近一年明細也列出還沒入帳的 9 月消費（statusName 未入帳），未入帳刷卡明細
        # 是同一批再加分期款。兩邊都算的話 9 月每筆算兩次（47,309 vs 玉山 App 的 35,193）
        sep = [
            {"merchantName": "A", "transMonthDay": "0920", "paymentAmount": 3200},
            {"merchantName": "B", "transMonthDay": "0923", "paymentAmount": 350},
            {"merchantName": "B", "transMonthDay": "0923", "paymentAmount": 350},  # 真的刷兩次
        ]
        history = [{"transList": [{"year": "2026", "month": "09", "transDetailList": [
            *[{**r, "statusName": "未入帳", "positiveTrans": True} for r in sep],
            {"merchantName": "C", "transMonthDay": "0905", "paymentAmount": 500, "postingMonthDay": "0908", "positiveTrans": True},
        ]}]}]
        unbilled = {"transList": [
            {"year": "2026", "month": "09", "transDetailList": [dict(r) for r in sep]},
            {"year": "2026", "month": "06", "transDetailList": [{"merchantName": "帳單消費分期", "transMonthDay": "0625", "paymentAmount": 7355}]},
        ]}
        items = el.card_transactions(history, None, "2026-09-25", unbilled)
        unposted = sorted(i["amount"] for i in items if i["status"] == "unposted")
        self.assertEqual(unposted, [350.0, 350.0, 3200.0, 7355.0])
        # 已入帳的照舊
        self.assertEqual([i["amount"] for i in items if i["status"] == "posted"], [500.0])

    def test_unbilled_structure_has_codes_not_values(self) -> None:
        a = {"merchantName": "某某超商", "transMonthDay": "0920", "paymentAmount": 3200, "cardNo": "4311-XXXX-XXXX-1271"}
        b = {"merchantName": "帳單消費分期", "transMonthDay": "0625", "paymentAmount": 7355, "cardNo": "4311-XXXX-XXXX-1271"}
        body = {"transList": [{"year": "2026", "month": "09", "transDetailList": [a, b, dict(a)]}, {"year": "2026", "month": "06", "transDetailList": [dict(b)]}]}
        got = el.unbilled_structure(body)
        self.assertEqual(got, [
            {"year": "2026", "month": "09", "rows": ["k0", "k1", "k0"], "rowMonths": [9, 6, 9]},
            {"year": "2026", "month": "06", "rows": ["k1"], "rowMonths": [6]},
        ])
        text = repr(got)
        for secret in ("3200", "7355", "某某超商", "分期", "1271"):
            self.assertNotIn(secret, text)
        self.assertEqual(el.unbilled_structure(None), [])

    def test_identical_purchases_keep_both(self) -> None:
        row = {"merchantName": "販賣機", "transMonthDay": "0105", "paymentAmount": 20}
        page = {"transList": [{"year": "2026", "month": "1", "transDetailList": [row, dict(row)]}]}
        items = el.card_transactions([page], None, "2026-01-21")
        self.assertEqual(len(items), 2)
        self.assertNotEqual(items[0]["id"], items[1]["id"])


class TransactionsConnectorTest(ConnectorTest):
    def test_snapshot_carries_transactions_keyed_by_card(self) -> None:
        self.next = {"cards": {"overview": OVERVIEW, "bill": BILL, "period": "202609", "cardNos": [], "history": [HISTORY_PAGE], "realtime": REALTIME, "txErrors": []}}
        snap = self.fetch()
        entry = snap["cardTransactions"]["esun:card:TWD"]
        self.assertFalse(entry["partial"])
        self.assertEqual(len(entry["items"]), 4)

    def test_unbilled_feed_is_recorded(self) -> None:
        unbilled = {"transList": [{"year": "2026", "month": "9", "transDetailList": [{"merchantName": "C", "transMonthDay": "0922", "paymentAmount": 1200}]}]}
        self.next = {"cards": {"overview": OVERVIEW, "bill": BILL, "period": "202609", "cardNos": [], "history": [HISTORY_PAGE], "realtime": REALTIME, "txErrors": [], "unbilled": {"path": "creditUnposted/getDetailResult", "body": unbilled}}}
        entry = self.fetch()["cardTransactions"]["esun:card:TWD"]
        self.assertEqual(entry["unpostedFeed"], "unbilled")
        self.assertEqual([i["amount"] for i in entry["items"] if i["status"] == "unposted"], [1200.0])

    def test_partial_transactions_are_said(self) -> None:
        self.next = {"cards": {"overview": OVERVIEW, "bill": BILL, "period": "202609", "cardNos": [], "history": [HISTORY_PAGE], "realtime": None, "txErrors": ["未入帳消費（TIMEOUT）"]}}
        snap = self.fetch()
        self.assertTrue(snap["cardTransactions"]["esun:card:TWD"]["partial"])
        self.assertTrue(any("刷卡明細這次沒抓完整" in n for n in snap["notes"]))
        self.assertEqual(snap["cards"][0]["remainingDue"], 6000.0)

    def test_no_transactions_fetched_keeps_nothing(self) -> None:
        self.next = {"cards": {"overview": OVERVIEW, "bill": BILL, "period": "202609", "cardNos": [], "history": None, "realtime": None, "txErrors": ["近一年明細（TIMEOUT）", "未入帳消費（TIMEOUT）"]}}
        self.assertEqual(self.fetch()["cardTransactions"], {})


class TransactionsStoreTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self._paths = (card_transactions.DATA_PATH, source_links.DATA_PATH, source_links.LOG_PATH)
        card_transactions._reset_for_tests(root)
        source_links._reset_for_tests(root)
        # 不能讀到真的收支（runtime 會拿它比對「已匯入」與「可能重複」）
        self._exp = mock.patch.object(expenses, "DATA_PATH", root / "expenses.jsonl")
        self._exp.start()

    def tearDown(self) -> None:
        self._exp.stop()
        card_transactions.DATA_PATH, source_links.DATA_PATH, source_links.LOG_PATH = self._paths
        self._tmp.cleanup()

    def test_bound_card_liability_reads_the_saved_list(self) -> None:
        source_links.bind("lia-1", "esun", "esun:card:TWD", "玉山銀行信用卡", state="active", kind="liabilities")
        self.assertEqual(runtime.card_transactions_for("lia-1")["items"], [])  # 還沒查過
        card_transactions.save_snapshot("esun", {"esun:card:TWD": {"items": [{"id": "tx-1"}], "partial": True}}, 123.0)
        got = runtime.card_transactions_for("lia-1")
        self.assertEqual((got["linked"], got["supported"], got["partial"], got["fetchedAt"]), (True, True, True, 123.0))
        self.assertEqual([i["id"] for i in got["items"]], ["tx-1"])
        # 下一次查詢沒抓到明細：保留上次的
        card_transactions.save_snapshot("esun", {})
        self.assertEqual([i["id"] for i in runtime.card_transactions_for("lia-1")["items"]], ["tx-1"])

    def _seed(self) -> None:
        source_links.bind("lia-1", "esun", "esun:card:TWD", "玉山銀行信用卡", state="active", kind="liabilities")
        items = el.card_transactions([HISTORY_PAGE], REALTIME, "2026-01-21")
        card_transactions.save_snapshot("esun", {"esun:card:TWD": {"items": items, "partial": False}}, 100.0)
        self.ids = {i["merchant"]: i["id"] for i in items}

    def _local(self):
        exp_path = Path(self._tmp.name) / "expenses.jsonl"
        return (
            mock.patch.object(expenses, "DATA_PATH", exp_path),
            mock.patch.object(runtime, "CFG", mock.Mock(cloud_ready=False)),
        )

    def test_import_posted_rows_once_and_remember(self) -> None:
        self._seed()
        p1, p2 = self._local()
        with p1, p2:
            res = runtime.import_card_transactions(
                "lia-1", {"ids": list(self.ids.values()), "category": "餐飲聚會"}
            )
            # 只有已入帳且金額 > 0 的兩筆（全聯、AMAZON）；退款與未入帳略過
            self.assertEqual((res["ok"], res["imported"], res["skipped"]), (True, 2, 2))
            rows = expenses._read_lines()
            self.assertEqual(sorted(r["title"] for r in rows), ["AMAZON", "全聯福利中心"])
            amazon = next(r for r in rows if r["title"] == "AMAZON")
            self.assertEqual((amazon["date"], amazon["amount"], amazon["category"]), ("2025-12-30", 3200.0, "餐飲聚會"))
            self.assertIn("USD 99.50", amazon["note"])
            state = {i["merchant"]: i for i in runtime.card_transactions_for("lia-1")["items"]}
            self.assertTrue(state["AMAZON"]["imported"])
            self.assertEqual(state["退貨"]["blocked"], "退款不匯入")
            self.assertEqual(state["LINEPAY*咖啡"]["blocked"], "未入帳，入帳後再匯入")
            # 再按一次：不會重複
            again = runtime.import_card_transactions("lia-1", {"ids": list(self.ids.values())})
            self.assertEqual(again["imported"], 0)
            self.assertEqual(len(expenses._read_lines()), 2)
            # 下一次查詢換新明細，已匯入仍記得
            items = el.card_transactions([HISTORY_PAGE], None, "2026-01-21")
            card_transactions.save_snapshot("esun", {"esun:card:TWD": {"items": items, "partial": False}})
            self.assertTrue({i["merchant"]: i for i in runtime.card_transactions_for("lia-1")["items"]}["AMAZON"]["imported"])
            # 那筆消費刪掉之後就又可以匯入
            expenses.delete(amazon["id"])
            self.assertFalse({i["merchant"]: i for i in runtime.card_transactions_for("lia-1")["items"]}["AMAZON"]["imported"])

    def test_manual_expense_with_same_day_and_amount_is_flagged(self) -> None:
        self._seed()
        p1, p2 = self._local()
        with p1, p2:
            expenses.record({"date": "2026-01-05", "title": "買菜", "amount": 1280})
            state = {i["merchant"]: i for i in runtime.card_transactions_for("lia-1")["items"]}
            self.assertTrue(state["全聯福利中心"]["possibleDuplicate"])
            self.assertFalse(state["AMAZON"]["possibleDuplicate"])

    def test_cloud_failure_midway_keeps_what_was_written(self) -> None:
        self._seed()
        calls = []

        def write(path, method, body):
            calls.append(body["title"])
            if len(calls) == 2:
                raise runtime.HTTPException(status_code=502, detail="連不上雲端")
            return {"expense": {"id": "exp-1", "date": body["date"], "title": body["title"], "amount": body["amount"]}}

        exp_path = Path(self._tmp.name) / "expenses.jsonl"
        with mock.patch.object(expenses, "DATA_PATH", exp_path),              mock.patch.object(runtime, "CFG", mock.Mock(cloud_ready=True)),              mock.patch.object(runtime, "cloud_write", write),              mock.patch.object(runtime.AGENT, "pull_now", lambda: None):
            res = runtime.import_card_transactions("lia-1", {"ids": list(self.ids.values())})
        self.assertEqual((res["ok"], res["imported"], res["remaining"]), (False, 1, 1))
        self.assertIn("連不上雲端", res["error"])
        self.assertEqual(len(card_transactions.for_key("esun:card:TWD")["imported"]), 1)

    def test_unbound_liability(self) -> None:
        got = runtime.card_transactions_for("lia-x")
        self.assertFalse(got["linked"])
        self.assertEqual(got["items"], [])


if __name__ == "__main__":
    unittest.main()
