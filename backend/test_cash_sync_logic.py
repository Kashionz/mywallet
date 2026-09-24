"""cash_sync_logic 純函式測試：只動綁定列、沒有刪除路徑、id 不換、缺匯率擋下。"""

from __future__ import annotations

import copy
import unittest

import cash_sync_logic as logic

ACCT = {
    "key": "sinopac:settlement:TWD",
    "label": "永豐證券交割戶",
    "currency": "TWD",
    "balance": 150000.0,
    "available": None,
    "asOf": "2026-09-23T00:00:00+00:00",
}
USD_ACCT = {**ACCT, "key": "tdcc:013:12345:USD", "label": "國泰交割戶 USD", "currency": "USD", "balance": 12.34}

CASH = [
    {"id": "cash-a", "institution": "永豐交割", "currency": "TWD", "amount": 100000.0, "note": ""},
    {"id": "cash-b", "institution": "中信活存", "currency": "TWD", "amount": 50000.0, "note": "手動"},
    {"id": "cash-c", "institution": "國泰外幣", "currency": "USD", "amount": 10.0, "note": ""},
]
LINK_A = {"cash-a": {"source": "sinopac", "key": ACCT["key"], "label": ACCT["label"], "state": "active", "lastAppliedAmount": 90000.0}}
RATES = {"TWD": 1.0, "USD": 32.0}


class PlanTest(unittest.TestCase):
    def test_bound_and_different_is_update_and_recommended(self) -> None:
        plan = logic.build_cash_plan("sinopac", [ACCT], CASH, LINK_A, rates=RATES)
        item = plan["items"][0]
        self.assertEqual(item["action"], "update")
        self.assertEqual(item["cashId"], "cash-a")
        self.assertEqual(item["diff"], 50000.0)
        self.assertEqual(item["localDrift"], 10000.0)  # 本地自上次套用後 +10000
        self.assertEqual(plan["recommended"], [ACCT["key"]])

    def test_same_amount_is_same(self) -> None:
        cash = copy.deepcopy(CASH)
        cash[0]["amount"] = 150000.0
        plan = logic.build_cash_plan("sinopac", [ACCT], cash, LINK_A, rates=RATES)
        self.assertEqual(plan["items"][0]["action"], "same")
        self.assertEqual(plan["recommended"], [])

    def test_recent_ledger_not_recommended(self) -> None:
        plan = logic.build_cash_plan(
            "sinopac", [ACCT], CASH, LINK_A, rates=RATES, recent_ledger={"cash-a"}
        )
        self.assertEqual(plan["items"][0]["action"], "update")
        self.assertTrue(plan["items"][0]["recentLedger"])
        self.assertEqual(plan["recommended"], [])
        self.assertEqual(plan["actionable"], [ACCT["key"]])

    def test_unbound_lists_same_currency_candidates_only(self) -> None:
        plan = logic.build_cash_plan("sinopac", [ACCT], CASH, {}, rates=RATES)
        item = plan["items"][0]
        self.assertEqual(item["action"], "unbound")
        ids = {c["id"] for c in plan["candidates"][ACCT["key"]]}
        self.assertEqual(ids, {"cash-a", "cash-b"})  # USD 的 cash-c 不在

    def test_candidates_exclude_already_bound_cash(self) -> None:
        other = {**ACCT, "key": "tdcc:807:99999:TWD", "label": "永豐 807"}
        plan = logic.build_cash_plan("tdcc", [other], CASH, {}, rates=RATES)
        # cash-a 綁在 sinopac 那份 links 裡，這裡傳的是 tdcc 的 links（空），所以看得到；
        # 呼叫端要把所有來源的綁定合併後再判斷 —— 這裡只驗證同來源的排除
        plan2 = logic.build_cash_plan("tdcc", [other], CASH, {"cash-a": {"key": "x"}}, rates=RATES)
        self.assertIn("cash-a", {c["id"] for c in plan["candidates"][other["key"]]})
        self.assertNotIn("cash-a", {c["id"] for c in plan2["candidates"][other["key"]]})

    def test_candidates_exclude_cash_bound_to_another_source(self) -> None:
        # cash-a 已綁永豐；集保的候選不能再列它，否則選了在寫綁定時才炸
        other = {**ACCT, "key": "tdcc:807:99999:TWD", "label": "永豐 807"}
        plan = logic.build_cash_plan("tdcc", [other], CASH, {}, rates=RATES, bound_elsewhere={"cash-a"})
        self.assertEqual({c["id"] for c in plan["candidates"][other["key"]]}, {"cash-b"})

    def test_link_missing_when_cash_deleted(self) -> None:
        plan = logic.build_cash_plan("sinopac", [ACCT], CASH[1:], LINK_A, rates=RATES)
        self.assertEqual(plan["items"][0]["action"], "link-missing")
        self.assertEqual(plan["recommended"], [])

    def test_source_missing_when_source_has_no_account(self) -> None:
        plan = logic.build_cash_plan("sinopac", [], CASH, LINK_A, rates=RATES)
        self.assertEqual(len(plan["items"]), 1)
        self.assertEqual(plan["items"][0]["action"], "source-missing")
        self.assertEqual(plan["items"][0]["localAmount"], 100000.0)
        self.assertEqual(plan["recommended"], [])

    def test_currency_mismatch(self) -> None:
        links = {"cash-c": {"source": "sinopac", "key": ACCT["key"], "label": "x", "state": "active"}}
        plan = logic.build_cash_plan("sinopac", [ACCT], CASH, links, rates=RATES)
        self.assertEqual(plan["items"][0]["action"], "currency-mismatch")

    def test_no_rate_blocks_update(self) -> None:
        links = {"cash-c": {"source": "tdcc", "key": USD_ACCT["key"], "label": "x", "state": "active"}}
        plan = logic.build_cash_plan("tdcc", [USD_ACCT], CASH, links, rates={"TWD": 1.0})
        self.assertEqual(plan["items"][0]["action"], "no-rate")
        # 備援匯率模式下 USD 仍可信，ZAR 不行
        plan_fb = logic.build_cash_plan("tdcc", [USD_ACCT], CASH, links, rates=RATES, fx_source="fallback")
        self.assertEqual(plan_fb["items"][0]["action"], "update")
        zar = {**USD_ACCT, "key": "k:ZAR", "currency": "ZAR"}
        plan_zar = logic.build_cash_plan("tdcc", [zar], CASH, {}, rates={"ZAR": 1.8}, fx_source="fallback")
        self.assertEqual(plan_zar["items"][0]["action"], "no-rate")

    def test_ignored_key(self) -> None:
        plan = logic.build_cash_plan("sinopac", [ACCT], CASH, {}, ignored={ACCT["key"]}, rates=RATES)
        self.assertEqual(plan["items"][0]["action"], "ignored")


class ApplyTest(unittest.TestCase):
    def _data(self) -> dict:
        return {"version": 3, "stocks": [{"id": "stk-1", "symbol": "2330", "lots": []}], "cash": copy.deepcopy(CASH)}

    def test_updates_only_bound_row_in_place(self) -> None:
        data = self._data()
        before = copy.deepcopy(data)
        out = logic.apply_cash_plan_to_data(data, "sinopac", [ACCT], [ACCT["key"]], LINK_A, rates=RATES)
        self.assertEqual(out["count"], 1)
        self.assertEqual(data["cash"][0]["amount"], 150000.0)
        self.assertEqual(data["cash"][0]["id"], "cash-a")
        self.assertEqual(data["cash"][1], before["cash"][1])
        self.assertEqual(data["cash"][2], before["cash"][2])
        self.assertEqual(data["stocks"], before["stocks"])
        self.assertTrue(
            logic.only_targets_changed(before["cash"], data["cash"], {"cash-a"}, set())
        )

    def test_bind_existing_row(self) -> None:
        data = self._data()
        out = logic.apply_cash_plan_to_data(
            data, "sinopac", [ACCT], [ACCT["key"]], {}, binds={ACCT["key"]: "cash-b"}, rates=RATES
        )
        self.assertEqual(out["updated"][0]["cashId"], "cash-b")
        self.assertEqual(data["cash"][1]["amount"], 150000.0)
        self.assertEqual(data["cash"][1]["institution"], "中信活存")  # 只改 amount

    def test_create_new_row_with_given_id(self) -> None:
        data = self._data()
        before = copy.deepcopy(data)
        out = logic.apply_cash_plan_to_data(
            data,
            "sinopac",
            [ACCT],
            [ACCT["key"]],
            {},
            creates={ACCT["key"]: {"id": "cash-new1", "institution": "永豐交割戶"}},
            rates=RATES,
        )
        self.assertEqual(out["created"][0]["cashId"], "cash-new1")
        self.assertEqual(data["cash"][-1], {
            "id": "cash-new1", "institution": "永豐交割戶", "currency": "TWD", "amount": 150000.0, "note": ""
        })
        self.assertTrue(logic.only_targets_changed(before["cash"], data["cash"], set(), {"cash-new1"}))

    def test_never_deletes_and_source_missing_rejected(self) -> None:
        data = self._data()
        with self.assertRaises(ValueError):
            logic.apply_cash_plan_to_data(data, "sinopac", [], [ACCT["key"]], LINK_A, rates=RATES)
        self.assertEqual(len(data["cash"]), 3)
        self.assertEqual(data["cash"][0]["amount"], 100000.0)

    def test_unbound_key_rejected(self) -> None:
        with self.assertRaises(ValueError):
            logic.apply_cash_plan_to_data(self._data(), "sinopac", [ACCT], [ACCT["key"]], {}, rates=RATES)

    def test_currency_mismatch_rejected(self) -> None:
        with self.assertRaises(ValueError):
            logic.apply_cash_plan_to_data(
                self._data(), "sinopac", [ACCT], [ACCT["key"]], {}, binds={ACCT["key"]: "cash-c"}, rates=RATES
            )

    def test_one_to_one_enforced(self) -> None:
        # 同一列綁兩個 key
        two = [ACCT, {**ACCT, "key": "other:TWD", "label": "另一個"}]
        with self.assertRaises(ValueError):
            logic.apply_cash_plan_to_data(
                self._data(), "x", two, [a["key"] for a in two], {}, binds={ACCT["key"]: "cash-b", "other:TWD": "cash-b"}, rates=RATES
            )
        # 同一個 key 已綁 cash-a，又要綁 cash-b
        with self.assertRaises(ValueError):
            logic.apply_cash_plan_to_data(
                self._data(), "sinopac", [ACCT], [ACCT["key"]], LINK_A, binds={ACCT["key"]: "cash-b"}, rates=RATES
            )
        # 已綁又要新增
        with self.assertRaises(ValueError):
            logic.apply_cash_plan_to_data(
                self._data(), "sinopac", [ACCT], [ACCT["key"]], LINK_A, creates={ACCT["key"]: {"id": "cash-z"}}, rates=RATES
            )

    def test_no_rate_rejected(self) -> None:
        links = {"cash-c": {"source": "tdcc", "key": USD_ACCT["key"], "label": "x", "state": "active"}}
        with self.assertRaises(ValueError):
            logic.apply_cash_plan_to_data(self._data(), "tdcc", [USD_ACCT], [USD_ACCT["key"]], links, rates={"TWD": 1.0})

    def test_only_targets_changed_detects_stray_edits(self) -> None:
        before = copy.deepcopy(CASH)
        after = copy.deepcopy(CASH)
        after[1]["note"] = "改到別列"
        self.assertFalse(logic.only_targets_changed(before, after, {"cash-a"}, set()))
        after2 = copy.deepcopy(CASH)[1:]
        self.assertFalse(logic.only_targets_changed(before, after2, set(), set()))
        after3 = copy.deepcopy(CASH)
        after3[0]["note"] = "動到 amount 以外的欄位"
        self.assertFalse(logic.only_targets_changed(before, after3, {"cash-a"}, set()))


class BoundElsewhereTest(unittest.TestCase):
    def test_bind_to_cash_bound_to_another_source_is_rejected(self) -> None:
        other = {**ACCT, "key": "tdcc:807:99999:TWD", "label": "永豐 807"}
        data = {"cash": copy.deepcopy(CASH)}
        with self.assertRaisesRegex(ValueError, "已綁定到其他來源"):
            logic.apply_cash_plan_to_data(
                data, "tdcc", [other], [other["key"]], {}, binds={other["key"]: "cash-a"}, rates=RATES, bound_elsewhere={"cash-a"}
            )
        self.assertEqual(data["cash"], CASH)


if __name__ == "__main__":
    unittest.main()
