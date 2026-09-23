"""tdcc_logic：TSP006 解析與遮罩。輸出裡不能有完整帳號；形狀不符要丟錯不回 0。"""

from __future__ import annotations

import json
import unittest

import tdcc_logic as tl

PAYLOAD = {
    "tspAccountInfos": [
        {
            "bankId": "013",
            "tspAccount": [
                {"accountNo": "123456789012", "accountType": "1", "currency": "TWD", "balanceAmt": "1,234,567", "availableBalance": "1,200,000", "isShow": True},
                {"accountNo": "123456789012", "accountType": "1", "currency": "USD", "balanceAmt": "12.34", "isShow": True},
                {"accountNo": "999999999999", "currency": "TWD", "balanceAmt": "5", "isShow": False},
            ],
        },
        {"bankId": "807", "tspAccount": [{"accountNo": "000998877", "currency": "TWD", "balanceAmt": "0"}]},
    ]
}


class Tsp006Test(unittest.TestCase):
    def test_parses_masks_and_keeps_decimals(self) -> None:
        out = tl.settlement_accounts(PAYLOAD, "salt", "2026-09-23T00:00:00+00:00")
        self.assertEqual(len(out), 3)  # isShow=false 的不列
        twd = out[0]
        self.assertEqual(twd["bankName"], "國泰世華銀行")
        self.assertEqual(twd["last4"], "9012")
        self.assertEqual(twd["balance"], 1234567.0)
        self.assertEqual(twd["available"], 1200000.0)
        self.assertTrue(twd["key"].startswith("tdcc:013:9012:TWD:"))
        self.assertEqual(twd["label"], "國泰世華銀行交割戶 …9012")
        usd = out[1]
        self.assertEqual(usd["balance"], 12.34)
        self.assertIsNone(usd["available"])
        self.assertEqual(usd["label"], "國泰世華銀行交割戶 …9012（USD）")
        self.assertEqual(out[2]["bankName"], "永豐銀行")
        self.assertEqual(out[2]["balance"], 0.0)
        dumped = json.dumps(out, ensure_ascii=False)
        self.assertNotIn("123456789012", dumped)
        self.assertNotIn("000998877", dumped)

    def test_key_is_stable_and_distinguishes_same_last4(self) -> None:
        a = tl.account_key("013", "111100001234", "TWD", "s")
        b = tl.account_key("013", "222200001234", "TWD", "s")
        self.assertNotEqual(a, b)
        self.assertEqual(a, tl.account_key("013", "111100001234", "TWD", "s"))
        self.assertNotEqual(a, tl.account_key("013", "111100001234", "TWD", "other-salt"))

    def test_shape_errors_raise(self) -> None:
        with self.assertRaises(tl.TdccProtocolError):
            tl.settlement_accounts({}, "s", "t")
        with self.assertRaises(tl.TdccProtocolError):
            tl.settlement_accounts({"tspAccountInfos": [{"bankId": "013", "tspAccount": [{"accountNo": "1", "currency": "TWD"}]}]}, "s", "t")
        with self.assertRaises(tl.TdccProtocolError):
            tl.settlement_accounts({"tspAccountInfos": [{"bankId": "013", "tspAccount": [{"accountNo": "1", "currency": "TWD", "balanceAmt": "N/A"}]}]}, "s", "t")

    def test_number_parsing(self) -> None:
        self.assertEqual(tl.parse_number("1,000.50"), 1000.5)
        self.assertEqual(tl.parse_number(7), 7.0)
        self.assertIsNone(tl.parse_optional_number(""))
        with self.assertRaises(tl.TdccProtocolError):
            tl.parse_number("")

    def test_otp_flags(self) -> None:
        self.assertTrue(tl.login_needs_otp({"isDiffDevice": "Y"}))
        self.assertTrue(tl.login_needs_otp({"isEmailValid": "N"}))
        self.assertFalse(tl.login_needs_otp({"isDiffDevice": "N", "isEmailValid": "Y"}))
        self.assertTrue(tl.otp_needs_sms({"isMobileValid": "N"}))
        self.assertFalse(tl.otp_needs_sms({}))

    def test_unknown_bank_code_label(self) -> None:
        self.assertEqual(tl.bank_name("999"), "銀行代碼 999")


if __name__ == "__main__":
    unittest.main()
