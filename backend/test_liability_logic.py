import unittest
from datetime import date

import liability_logic as L


def _data():
    return {
        "cash": [
            {"id": "cash-twd", "institution": "台銀", "currency": "TWD", "amount": 100000.0},
            {"id": "cash-jpy", "institution": "國泰", "currency": "JPY", "amount": 500000.0},
        ],
        "liabilities": [
            {
                "id": "lia-home",
                "kind": "loan",
                "institution": "房貸",
                "currency": "TWD",
                "balance": 3000000.0,
                "rate": 2.1,
                "monthlyPayment": 20000.0,
                "dueDay": 10,
                "cashId": "cash-twd",
                "note": "",
            },
            {
                "id": "lia-card",
                "kind": "card",
                "institution": "國泰 CUBE 卡",
                "currency": "TWD",
                "balance": 8000.0,
                "rate": 0.0,
                "monthlyPayment": 0.0,
                "dueDay": 15,
                "cashId": "cash-twd",
                "note": "",
            },
        ],
    }


def _ids():
    seq = iter(range(1, 99))
    return lambda prefix: f"{prefix}-{next(seq):04d}"


class TestParse(unittest.TestCase):
    def test_principal_is_amount_minus_interest(self):
        p = L.parse(
            {"liabilityId": "lia-home", "cashId": "cash-twd", "amount": 20000, "interest": 5250}
        )
        self.assertEqual(p["principal"], 14750.0)

    def test_interest_defaults_to_zero(self):
        p = L.parse({"liabilityId": "lia-card", "cashId": "cash-twd", "amount": 8000})
        self.assertEqual(p["interest"], 0.0)
        self.assertEqual(p["principal"], 8000.0)

    def test_interest_may_not_exceed_amount(self):
        with self.assertRaises(L.LiabilityError):
            L.parse({"liabilityId": "lia-home", "amount": 100, "interest": 101})

    def test_negative_interest_rejected(self):
        with self.assertRaises(L.LiabilityError):
            L.parse({"liabilityId": "lia-home", "amount": 100, "interest": -1})

    def test_amount_must_be_positive(self):
        with self.assertRaises(L.LiabilityError):
            L.parse({"liabilityId": "lia-home", "amount": 0})

    def test_liability_required(self):
        with self.assertRaises(L.LiabilityError):
            L.parse({"amount": 100})

    def test_bad_date_rejected(self):
        with self.assertRaises(L.LiabilityError):
            L.parse({"liabilityId": "lia-home", "amount": 100, "date": "2026/08/04"})


class TestApply(unittest.TestCase):
    def test_cash_down_and_balance_down(self):
        d = _data()
        out = L.apply_to_data(
            d,
            {
                "liabilityId": "lia-home",
                "cashId": "cash-twd",
                "amount": 20000,
                "interest": 5250,
                "date": "2026-08-10",
            },
            new_id=_ids(),
        )
        self.assertEqual(d["cash"][0]["amount"], 80000.0)
        self.assertEqual(d["liabilities"][0]["balance"], 2985250.0)
        row = out["repayment"]
        self.assertEqual(row["principal"], 14750.0)
        self.assertEqual(row["liabilityName"], "房貸")
        self.assertEqual(row["cashInstitution"], "台銀")
        self.assertEqual(row["currency"], "TWD")

    def test_empty_cash_id_leaves_cash_alone(self):
        d = _data()
        L.apply_to_data(
            d,
            {"liabilityId": "lia-card", "cashId": "", "amount": 8000},
            new_id=_ids(),
        )
        self.assertEqual(d["cash"][0]["amount"], 100000.0)
        self.assertEqual(d["liabilities"][1]["balance"], 0.0)

    def test_currency_mismatch_rejected(self):
        d = _data()
        with self.assertRaises(L.LiabilityError):
            L.apply_to_data(
                d,
                {"liabilityId": "lia-home", "cashId": "cash-jpy", "amount": 100},
                new_id=_ids(),
            )

    def test_insufficient_cash_rejected(self):
        d = _data()
        with self.assertRaises(L.LiabilityError):
            L.apply_to_data(
                d,
                {"liabilityId": "lia-home", "cashId": "cash-twd", "amount": 100001},
                new_id=_ids(),
            )

    def test_principal_over_balance_rejected(self):
        d = _data()
        with self.assertRaises(L.LiabilityError):
            L.apply_to_data(
                d,
                {"liabilityId": "lia-card", "cashId": "cash-twd", "amount": 9000},
                new_id=_ids(),
            )

    def test_interest_only_payment_keeps_balance(self):
        d = _data()
        L.apply_to_data(
            d,
            {"liabilityId": "lia-home", "cashId": "cash-twd", "amount": 5000, "interest": 5000},
            new_id=_ids(),
        )
        self.assertEqual(d["liabilities"][0]["balance"], 3000000.0)
        self.assertEqual(d["cash"][0]["amount"], 95000.0)

    def test_unknown_liability_rejected(self):
        with self.assertRaises(L.LiabilityError):
            L.apply_to_data(_data(), {"liabilityId": "nope", "amount": 100}, new_id=_ids())

    def test_unknown_cash_rejected(self):
        with self.assertRaises(L.LiabilityError):
            L.apply_to_data(
                _data(),
                {"liabilityId": "lia-home", "cashId": "nope", "amount": 100},
                new_id=_ids(),
            )


class TestPreview(unittest.TestCase):
    def test_preview_does_not_mutate(self):
        d = _data()
        out = L.preview_from_data(
            d, {"liabilityId": "lia-home", "cashId": "cash-twd", "amount": 20000, "interest": 5250}
        )
        self.assertEqual(d["cash"][0]["amount"], 100000.0)
        self.assertEqual(d["liabilities"][0]["balance"], 3000000.0)
        self.assertEqual(out["principal"], 14750.0)
        self.assertEqual(out["cashAfter"], 80000.0)
        self.assertEqual(out["balanceAfter"], 2985250.0)
        self.assertEqual(out["warning"], "")

    def test_preview_warns_on_insufficient_cash(self):
        out = L.preview_from_data(
            _data(), {"liabilityId": "lia-home", "cashId": "cash-twd", "amount": 100001}
        )
        self.assertIn("餘額不足", out["warning"])

    def test_preview_warns_on_currency_mismatch(self):
        out = L.preview_from_data(
            _data(), {"liabilityId": "lia-home", "cashId": "cash-jpy", "amount": 100}
        )
        self.assertIn("幣別", out["warning"])


class TestReverseAndReplace(unittest.TestCase):
    def test_reverse_restores_both_sides(self):
        d = _data()
        out = L.apply_to_data(
            d,
            {"liabilityId": "lia-home", "cashId": "cash-twd", "amount": 20000, "interest": 5250},
            new_id=_ids(),
        )
        L.reverse_repayment(d, out["repayment"])
        self.assertEqual(d["cash"][0]["amount"], 100000.0)
        self.assertEqual(d["liabilities"][0]["balance"], 3000000.0)

    def test_replace_keeps_id_and_applies_new_numbers(self):
        d = _data()
        first = L.apply_to_data(
            d,
            {"liabilityId": "lia-home", "cashId": "cash-twd", "amount": 20000, "interest": 5250},
            new_id=_ids(),
        )
        out = L.replace_repayment(
            d,
            first["repayment"],
            {"liabilityId": "lia-home", "cashId": "cash-twd", "amount": 30000, "interest": 5000},
            new_id=_ids(),
        )
        self.assertEqual(out["repayment"]["id"], first["repayment"]["id"])
        self.assertEqual(d["cash"][0]["amount"], 70000.0)
        self.assertEqual(d["liabilities"][0]["balance"], 2975000.0)

    def test_reverse_fails_when_liability_gone(self):
        d = _data()
        out = L.apply_to_data(
            d, {"liabilityId": "lia-card", "cashId": "cash-twd", "amount": 8000}, new_id=_ids()
        )
        d["liabilities"] = [l for l in d["liabilities"] if l["id"] != "lia-card"]
        with self.assertRaises(L.LiabilityError):
            L.reverse_repayment(d, out["repayment"])


class TestCheckCashLink(unittest.TestCase):
    def test_matching_currency_passes(self):
        L.check_cash_link(_data(), _data()["liabilities"][0])

    def test_mismatched_currency_rejected(self):
        lia = dict(_data()["liabilities"][0], cashId="cash-jpy")
        with self.assertRaises(L.LiabilityError):
            L.check_cash_link(_data(), lia)

    def test_empty_cash_id_passes(self):
        lia = dict(_data()["liabilities"][0], cashId="")
        L.check_cash_link(_data(), lia)

    def test_unknown_cash_id_rejected(self):
        lia = dict(_data()["liabilities"][0], cashId="nope")
        with self.assertRaises(L.LiabilityError):
            L.check_cash_link(_data(), lia)


class TestDueStatus(unittest.TestCase):
    def _card(self, **over):
        base = {
            "id": "lia-card",
            "kind": "card",
            "balance": 8000.0,
            "monthlyPayment": 0.0,
            "dueDay": 15,
        }
        base.update(over)
        return base

    def _loan(self, **over):
        base = {
            "id": "lia-home",
            "kind": "loan",
            "balance": 3000000.0,
            "monthlyPayment": 20000.0,
            "dueDay": 10,
        }
        base.update(over)
        return base

    def test_untracked_when_due_day_zero(self):
        out = L.due_status(self._card(dueDay=0), [], date(2026, 8, 4))
        self.assertFalse(out["tracked"])

    def test_due_date_is_this_month_when_already_passed(self):
        out = L.due_status(self._card(), [], date(2026, 8, 20))
        self.assertEqual(out["dueDate"], "2026-08-15")

    def test_due_date_falls_back_to_last_month(self):
        out = L.due_status(self._card(), [], date(2026, 8, 4))
        self.assertEqual(out["dueDate"], "2026-07-15")

    def test_day_31_clamps_to_end_of_short_month(self):
        out = L.due_status(self._card(dueDay=31), [], date(2026, 2, 28))
        self.assertEqual(out["dueDate"], "2026-02-28")

    def test_pending_when_no_repayment_at_all(self):
        out = L.due_status(self._card(), [], date(2026, 8, 20))
        self.assertTrue(out["pending"])
        self.assertFalse(out["paid"])
        self.assertEqual(out["overduePeriods"], 0)
        self.assertEqual(out["lastRepaidDate"], "")

    def test_paid_when_repayment_after_previous_due(self):
        rows = [{"liabilityId": "lia-card", "date": "2026-08-14"}]
        out = L.due_status(self._card(), rows, date(2026, 8, 20))
        self.assertTrue(out["paid"])
        self.assertFalse(out["pending"])

    def test_early_payment_counts_as_paid(self):
        # 本期繳款日 08-15 還沒到，上期是 07-15；07-20 那筆算本期已繳
        rows = [{"liabilityId": "lia-card", "date": "2026-07-20"}]
        out = L.due_status(self._card(), rows, date(2026, 8, 4))
        self.assertEqual(out["dueDate"], "2026-07-15")
        self.assertTrue(out["paid"])

    def test_overdue_periods_counted_from_last_repayment(self):
        # 最後一筆 2026-05-14；本期 08-15，中間漏了 06-15 與 07-15
        rows = [{"liabilityId": "lia-card", "date": "2026-05-14"}]
        out = L.due_status(self._card(), rows, date(2026, 8, 20))
        self.assertFalse(out["paid"])
        self.assertEqual(out["overduePeriods"], 2)

    def test_other_liabilities_repayments_ignored(self):
        rows = [{"liabilityId": "lia-home", "date": "2026-08-14"}]
        out = L.due_status(self._card(), rows, date(2026, 8, 20))
        self.assertFalse(out["paid"])

    def test_suggested_is_balance_for_card(self):
        out = L.due_status(self._card(), [], date(2026, 8, 20))
        self.assertEqual(out["suggested"], 8000.0)

    def test_suggested_is_monthly_payment_for_loan(self):
        out = L.due_status(self._loan(), [], date(2026, 8, 20))
        self.assertEqual(out["suggested"], 20000.0)

    def test_suggested_clamps_to_balance_on_final_payment(self):
        out = L.due_status(self._loan(balance=500.0), [], date(2026, 8, 20))
        self.assertEqual(out["suggested"], 500.0)

    def test_zero_balance_is_not_pending(self):
        out = L.due_status(self._card(balance=0.0), [], date(2026, 8, 20))
        self.assertTrue(out["tracked"])
        self.assertFalse(out["pending"])

    def test_malformed_repayment_date_ignored(self):
        rows = [{"liabilityId": "lia-card", "date": "not-a-date"}]
        out = L.due_status(self._card(), rows, date(2026, 8, 20))
        self.assertTrue(out["pending"])
        self.assertEqual(out["overduePeriods"], 0)

    def test_due_ack_date_suppresses_current_period(self):
        # 沒還款紀錄，但使用者忽略了 08-15 那期
        out = L.due_status(
            self._card(dueAckDate="2026-08-15"), [], date(2026, 8, 20)
        )
        self.assertTrue(out["paid"])
        self.assertFalse(out["pending"])

    def test_due_ack_date_does_not_cover_next_period(self):
        # 忽略的是 07-15；今天 08-20 本期是 08-15，仍應提示
        out = L.due_status(
            self._card(dueAckDate="2026-07-15"), [], date(2026, 8, 20)
        )
        self.assertFalse(out["paid"])
        self.assertTrue(out["pending"])


class TestAttachDue(unittest.TestCase):
    def test_attaches_due_without_mutating_input(self):
        src = _data()["liabilities"]
        out = L.attach_due(src, [], date(2026, 8, 20))
        self.assertIn("due", out[0])
        self.assertNotIn("due", src[0])
        self.assertEqual(len(out), 2)


if __name__ == "__main__":
    unittest.main()
