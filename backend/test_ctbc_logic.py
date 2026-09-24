"""ctbc_logic / card_sync_logic：解析與遮罩、卡片負債的比對與套用。"""

from __future__ import annotations

import copy
import json
import unittest

import card_sync_logic as cl
import ctbc_logic as tl

# 改寫自上游 selfcheck 的合成資料
DEPOSITS = {
    "rsData": {
        "twdAcctSummaryResponse": {
            "demDepBalSummaryResponse": {
                "infoList": [
                    {"accountId": "123456789012", "balance": "12,345", "availableBalance": "12,000", "acctType": "活期儲蓄存款", "accountNickName": "日常帳戶"},
                    {"accountId": "555566667777", "balance": "0", "acctType": "活期存款"},
                ]
            }
        }
    }
}
CARDS = {
    "rsData": {
        "cardDataList": [{"cardNo": "4111111111113108", "cardNoSuffixFour": "3108", "positiveOrAttached": "正卡", "cardName": "測試信用卡"}],
        "curDataList": [{"curName": "新臺幣", "curCode": "TWD"}],
        "billData": {
            "TWD": {
                "202606": {"summary": {"currPmtAmt": "1", "billAmt": "1", "pmtExpDt": "2026/07/05", "billDt": "2026/06/20"}},
                "202607": {
                    "summary": {"currPmtAmt": "8,000", "minPmtAmt": "800", "pmtExpDt": "2026/08/05", "billDt": "2026/07/20", "billAmt": "10,000", "pmtAmt": "2,000", "adjust": "0"},
                    "bills": [{"cardNo": "4111111111113108", "ntAmt": "350"}],
                },
            },
            "840": {"2026/07": {"billAmt": "120.5", "pmtAmt": "20.5", "adjust": "0", "pmtExpDt": "1150805"}},
        },
    }
}


class CtbcParseTest(unittest.TestCase):
    def test_deposits_masked_and_parsed(self) -> None:
        out = tl.deposit_accounts(DEPOSITS, "salt", "t")
        self.assertEqual(len(out), 2)
        self.assertEqual(out[0]["balance"], 12345.0)
        self.assertEqual(out[0]["available"], 12000.0)
        self.assertEqual(out[0]["label"], "中國信託 日常帳戶 …9012")
        self.assertTrue(out[0]["key"].startswith("ctbc:9012:TWD:"))
        self.assertEqual(out[1]["label"], "中國信託 活期存款 …7777")
        self.assertNotIn("123456789012", json.dumps(out, ensure_ascii=False))

    def test_deposit_shape_errors(self) -> None:
        with self.assertRaises(tl.CtbcProtocolError):
            tl.deposit_accounts({"rsData": {}}, "s", "t")
        with self.assertRaises(tl.CtbcProtocolError):
            tl.deposit_accounts({"rsData": {"twdAcctSummaryResponse": {"demDepBalSummaryResponse": {"infoList": [{"accountId": "1"}]}}}}, "s", "t")

    def test_cards_newest_period_per_currency_and_remaining_due(self) -> None:
        out = tl.credit_cards(CARDS, "t")
        by = {c["currency"]: c for c in out}
        twd = by["TWD"]
        self.assertEqual(twd["billingPeriod"], "2026-07")  # 取最新一期
        self.assertEqual(twd["remainingDue"], 8000.0)  # currPmtAmt 優先
        self.assertEqual(twd["statementAmount"], 10000.0)
        self.assertEqual(twd["minimumPayment"], 800.0)
        self.assertEqual(twd["paymentDueDate"], "2026-08-05")
        self.assertEqual(twd["cards"], ["3108"])
        self.assertEqual(twd["key"], "ctbc:card:TWD")
        usd = by["USD"]  # 840 → USD
        self.assertEqual(usd["remainingDue"], 100.0)  # billAmt − pmtAmt + adjust
        self.assertEqual(usd["paymentDueDate"], "2026-08-05")  # 民國 1150805
        self.assertNotIn("4111111111113108", json.dumps(out, ensure_ascii=False))

    def test_cards_shape_error(self) -> None:
        with self.assertRaises(tl.CtbcProtocolError):
            tl.credit_cards({"rsData": {}}, "t")

    def test_number_parsing(self) -> None:
        self.assertEqual(tl.number("(1,000)"), -1000.0)
        self.assertIsNone(tl.number("N/A"))
        self.assertEqual(tl.normalize_date("2026.08.05"), "2026-08-05")
        self.assertIsNone(tl.normalize_date("x"))


CARD = {"key": "ctbc:card:TWD", "label": "中國信託信用卡", "currency": "TWD", "remainingDue": 8000.0, "statementAmount": 10000.0, "minimumPayment": 800.0, "paymentDueDate": "2026-08-05", "billingPeriod": "2026-07"}
LIAS = [
    {"id": "lia-a", "kind": "card", "institution": "中信卡", "currency": "TWD", "balance": 5000.0, "rate": 0, "monthlyPayment": 0, "termMonths": 0, "dueDay": 0, "cashId": "cash-1", "dueAckDate": "", "note": "n"},
    {"id": "lia-loan", "kind": "loan", "institution": "房貸", "currency": "TWD", "balance": 1000000.0, "rate": 2, "monthlyPayment": 20000, "termMonths": 120, "dueDay": 15, "cashId": "", "dueAckDate": "", "note": ""},
]
LINK = {"lia-a": {"source": "ctbc", "key": CARD["key"], "label": CARD["label"], "state": "active"}}


class CardPlanTest(unittest.TestCase):
    def test_update_and_candidates_only_cards(self) -> None:
        plan = cl.build_card_plan("ctbc", [CARD], LIAS, {})
        self.assertEqual(plan["items"][0]["action"], "unbound")
        self.assertEqual([c["id"] for c in plan["candidates"][CARD["key"]]], ["lia-a"])  # 貸款不是候選
        plan2 = cl.build_card_plan("ctbc", [CARD], LIAS, LINK)
        self.assertEqual(plan2["items"][0]["action"], "update")
        self.assertEqual(plan2["items"][0]["diff"], 3000.0)
        self.assertEqual(plan2["recommended"], [CARD["key"]])

    def test_source_missing_and_link_missing(self) -> None:
        plan = cl.build_card_plan("ctbc", [], LIAS, LINK)
        self.assertEqual(plan["items"][0]["action"], "source-missing")
        plan2 = cl.build_card_plan("ctbc", [CARD], LIAS[1:], LINK)
        self.assertEqual(plan2["items"][0]["action"], "link-missing")


class CardApplyTest(unittest.TestCase):
    def _data(self):
        return {"stocks": [], "cash": [], "liabilities": copy.deepcopy(LIAS)}

    def test_update_sets_balance_and_due_day_only_when_unset(self) -> None:
        data = self._data()
        out = cl.apply_card_plan_to_data(data, "ctbc", [CARD], [CARD["key"]], LINK)
        row = data["liabilities"][0]
        self.assertEqual(row["balance"], 8000.0)
        self.assertEqual(row["dueDay"], 5)  # 原本 0 → 帶入
        self.assertEqual(row["cashId"], "cash-1")  # 其他欄位不動
        self.assertEqual(row["note"], "n")
        self.assertEqual(data["liabilities"][1], LIAS[1])
        self.assertEqual(out["updated"][0]["before"], 5000.0)
        # 已設 dueDay 的不覆寫
        data2 = self._data()
        data2["liabilities"][0]["dueDay"] = 20
        cl.apply_card_plan_to_data(data2, "ctbc", [CARD], [CARD["key"]], LINK)
        self.assertEqual(data2["liabilities"][0]["dueDay"], 20)

    def test_create_new_card_liability(self) -> None:
        data = self._data()
        out = cl.apply_card_plan_to_data(data, "ctbc", [CARD], [CARD["key"]], {}, creates={CARD["key"]: {"id": "lia-new"}})
        new = data["liabilities"][-1]
        self.assertEqual(new["kind"], "card")
        self.assertEqual(new["institution"], "中國信託信用卡")
        self.assertEqual(new["balance"], 8000.0)
        self.assertEqual(new["dueDay"], 5)
        self.assertEqual(new["cashId"], "")
        self.assertEqual(out["created"][0]["liabilityId"], "lia-new")

    def test_rejects_binding_to_loan_or_missing(self) -> None:
        with self.assertRaises(ValueError):
            cl.apply_card_plan_to_data(self._data(), "ctbc", [CARD], [CARD["key"]], {}, binds={CARD["key"]: "lia-loan"})
        with self.assertRaises(ValueError):
            cl.apply_card_plan_to_data(self._data(), "ctbc", [], [CARD["key"]], LINK)
        data = self._data()
        with self.assertRaises(ValueError):
            cl.apply_card_plan_to_data(data, "ctbc", [{**CARD, "remainingDue": None}], [CARD["key"]], LINK)
        self.assertEqual(data["liabilities"][0]["balance"], 5000.0)


class CardBoundElsewhereTest(unittest.TestCase):
    def test_card_bound_to_another_bank_is_not_a_candidate_nor_bindable(self) -> None:
        plan = cl.build_card_plan("esun", [{**CARD, "key": "esun:card:TWD"}], LIAS, {}, bound_elsewhere={"lia-a"})
        self.assertNotIn("lia-a", {c["id"] for c in plan["candidates"]["esun:card:TWD"]})
        with self.assertRaisesRegex(ValueError, "已綁定到其他來源"):
            cl.apply_card_plan_to_data(
                {"liabilities": copy.deepcopy(LIAS)}, "esun", [{**CARD, "key": "esun:card:TWD"}], ["esun:card:TWD"], {},
                binds={"esun:card:TWD": "lia-a"}, bound_elsewhere={"lia-a"},
            )


if __name__ == "__main__":
    unittest.main()
