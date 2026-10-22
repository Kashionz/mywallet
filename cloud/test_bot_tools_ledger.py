"""bot 的收支與總覽工具：直接呼叫 handler，不經傳輸層與 dispatcher。"""

from __future__ import annotations

import json
import unittest
from datetime import date, datetime, timezone
from unittest import mock

import _testenv  # noqa: F401
from _testenv import run

from _bottest import call, fresh_db, issue

from app import ai_store, bot_registry, bot_store, bot_tools_ledger, db, expense_store  # noqa: F401
from app import income_store, recurring_expense_store
from app.bot_registry import TOOLS, BotToolError
from app.models import CashAccount, HistoryPoint, Liability, Lot, MarketState, Stock

LEDGER_TOOLS = {
    "list_categories": ("ledger:read", False),
    "add_category": ("ledger:write", True),
    "list_ledger_entries": ("ledger:read", False),
    "add_ledger_entry": ("ledger:write", True),
    "add_ledger_entries": ("ledger:write", True),
    "update_ledger_entry": ("ledger:write", True),
    "delete_ledger_entry": ("ledger:write", True),
    "list_recurring": ("ledger:read", False),
    "create_recurring_rule": ("ledger:write", True),
    "update_recurring_rule": ("ledger:write", True),
    "archive_recurring_rule": ("ledger:write", True),
    "resolve_recurring_period": ("ledger:write", True),
    "update_recurring_occurrence": ("ledger:write", True),
    "delete_recurring_occurrence": ("ledger:write", True),
    "get_cashflow_summary": ("ledger:read", False),
    "get_summary": ("summary:read", False),
    "get_history": ("summary:read", False),
    "list_ai_analyses": ("summary:read", False),
}

# 固定收入與固定支出兩套工具形狀相同，測試跑兩遍
RECURRING = {
    "income": {
        "store": income_store,
        "rule_kind": "recurring_income",
        "occurrence_kind": "income_occurrence",
        "done": "received",
        "other": "paid",
        "date_field": "receivedDate",
        "rule_prefix": "rin-",
        "occurrence_prefix": "inc-",
    },
    "expense": {
        "store": recurring_expense_store,
        "rule_kind": "recurring_expense",
        "occurrence_kind": "expense_occurrence",
        "done": "paid",
        "other": "received",
        "date_field": "paidDate",
        "rule_prefix": "rex-",
        "occurrence_prefix": "exo-",
    },
}


def in_session(fn):
    """用一條新的 session 跑 `fn(session)`，模擬使用者自己（非 bot）的操作。"""

    async def _go():
        async with db.session_factory()() as session:
            return await fn(session)

    return run(_go())


class LedgerToolCase(unittest.TestCase):
    def setUp(self) -> None:
        fresh_db()
        _, self.token_id, self.user_id = issue(label="grok")
        _, self.other_token_id, _ = issue(label="other")

    def call(self, name, args=None, *, token_id=None):
        return call(name, args, token_id=token_id or self.token_id, user_id=self.user_id)

    def fails(self, code, name, args=None, *, token_id=None) -> BotToolError:
        with self.assertRaises(BotToolError) as caught:
            self.call(name, args, token_id=token_id)
        self.assertEqual(caught.exception.code, code, caught.exception.message)
        self.assertTrue(caught.exception.message)
        return caught.exception

    def owns(self, kind, record_id, *, token_id=None) -> bool:
        return in_session(
            lambda s: bot_store.owns(s, token_id or self.token_id, kind, record_id)
        )


class RegistrationTest(unittest.TestCase):
    def test_all_eighteen_tools_are_registered_with_scope_and_write_flag(self) -> None:
        for name, (scope, write) in LEDGER_TOOLS.items():
            spec = TOOLS[name]
            self.assertEqual((spec.scope, spec.write), (scope, write), name)
            self.assertEqual(spec.input_schema["type"], "object", name)
            self.assertFalse(spec.input_schema["additionalProperties"], name)
            self.assertGreater(len(spec.description), 20, name)
            for key in spec.input_schema["required"]:
                self.assertIn(key, spec.input_schema["properties"], name)
            for key, prop in spec.input_schema["properties"].items():
                self.assertTrue(prop.get("description"), f"{name}.{key}")
            json.dumps(spec.input_schema)

    def test_no_tool_deletes_categories_or_touches_orders_and_jobs(self) -> None:
        mine = [name for name, spec in TOOLS.items() if spec.handler.__module__ == bot_tools_ledger.__name__]
        self.assertEqual(sorted(mine), sorted(LEDGER_TOOLS))
        for name in mine:
            for banned in ("order", "job", "remove", "delete_category"):
                self.assertNotIn(banned, name)


class CategoryTest(LedgerToolCase):
    def test_list_and_add(self) -> None:
        listed = self.call("list_categories")
        self.assertIn("其他", listed["categories"])
        self.assertIn("薪資", listed["incomeCategories"])

        added = self.call("add_category", {"name": " 咖啡 "})
        self.assertEqual(added["name"], "咖啡")
        self.assertIn("咖啡", added["categories"])
        again = self.call("add_category", {"name": "咖啡"})
        self.assertEqual(again["categories"].count("咖啡"), 1)
        self.assertIn("咖啡", self.call("list_categories")["categories"])

    def test_add_rejects_bad_names(self) -> None:
        self.fails("invalid_request", "add_category", {})
        self.fails("invalid_request", "add_category", {"name": "   "})
        self.fails("invalid_request", "add_category", {"name": "長" * 31})
        self.fails("invalid_request", "add_category", {"name": 123})
        self.assertNotIn("delete_category", TOOLS)


class LedgerEntryTest(LedgerToolCase):
    def add(self, **overrides):
        body = {"title": "午餐", "amount": 120, "date": "2026-09-21", "category": "餐飲聚會"}
        body.update(overrides)
        return self.call("add_ledger_entry", body)["entry"]

    def user_entry(self, **overrides) -> dict:
        body = {"title": "房租", "amount": 18000, "date": "2026-09-01"}
        body.update(overrides)
        return in_session(lambda s: expense_store.record(s, self.user_id, body))["expense"]

    def test_add_records_and_marks_ownership(self) -> None:
        entry = self.add(merchant="便當店", currency="twd", note="加蛋")
        self.assertTrue(entry["id"].startswith("exp-"))
        self.assertEqual(
            {key: entry[key] for key in ("kind", "title", "amount", "date", "currency", "merchant", "note")},
            {"kind": "expense", "title": "午餐", "amount": 120.0, "date": "2026-09-21",
             "currency": "TWD", "merchant": "便當店", "note": "加蛋"},
        )
        self.assertTrue(self.owns("expense", entry["id"]))
        self.assertFalse(self.owns("expense", entry["id"], token_id=self.other_token_id))

        income = self.add(kind="income", title="賣舊手機", amount=8000)
        self.assertEqual(income["kind"], "income")
        json.dumps(entry)

    def test_batch_add_ledger_entries_and_atomic_validation(self) -> None:
        with mock.patch.object(bot_registry, "today", return_value=date(2026, 10, 5)):
            out = self.call(
                "add_ledger_entries",
                {
                    "entries": [
                        {"title": "早餐", "amount": 65, "category": "餐飲聚會"},
                        {"title": "咖啡", "amount": 120, "date": "2026-10-04"},
                        {"kind": "income", "title": "發票中獎", "amount": 200},
                    ]
                },
            )
        self.assertEqual(out["count"], 3)
        self.assertEqual([e["title"] for e in out["entries"]], ["早餐", "咖啡", "發票中獎"])
        self.assertEqual(out["entries"][0]["date"], "2026-10-05")
        for row in out["entries"]:
            self.assertTrue(self.owns("expense", row["id"]))

        # 其中一筆不合法時整批拒絕，不會寫入半套資料
        for bad_batch in (
            {"entries": []},
            {"entries": [{"title": "x", "amount": 10}] * 21},
            {"entries": [{"title": "合法", "amount": 50}, {"title": "不合法", "amount": 0}]},
            {"entries": [{"title": "合法", "amount": 50}, {"title": "拼錯", "ammount": 50, "amount": 50}]},
        ):
            self.fails("invalid_request", "add_ledger_entries", bad_batch)
        self.assertEqual(self.call("list_ledger_entries")["count"], 3)

    def test_add_without_date_uses_taiwan_today(self) -> None:
        with mock.patch.object(bot_registry, "today", return_value=date(2031, 5, 6)):
            entry = self.call("add_ledger_entry", {"title": "宵夜", "amount": 90})["entry"]
        self.assertEqual(entry["date"], "2031-05-06")

    def test_taiwan_today_is_ahead_of_utc_late_in_the_day(self) -> None:
        # UTC 12/31 20:00 在台灣已經是隔年 1/1；用容器的 date.today() 會記在前一天
        class FakeDateTime(datetime):
            @classmethod
            def now(cls, tz=None):
                return datetime(2030, 12, 31, 20, 0, tzinfo=timezone.utc).astimezone(tz)

        with mock.patch.object(bot_registry, "datetime", FakeDateTime):
            entry = self.call("add_ledger_entry", {"title": "跨年", "amount": 500})["entry"]
        self.assertEqual(entry["date"], "2031-01-01")

    def test_add_rejects_invalid_input(self) -> None:
        for args in (
            {"amount": 120},  # 缺 title
            {"title": "午餐"},  # 缺 amount
            {"title": "  ", "amount": 120},
            {"title": "午餐", "amount": 0},
            {"title": "午餐", "amount": -5},
            {"title": "午餐", "amount": "120"},
            {"title": "午餐", "amount": True},
            {"title": "午餐", "amount": float("nan")},
            {"title": "午餐", "amount": 120, "date": "2026/09/21"},
            {"title": "午餐", "amount": 120, "date": "2026-02-30"},
            {"title": "午餐", "amount": 120, "kind": "transfer"},
            {"title": "午餐", "ammount": 120, "amount": 120},  # 拼錯的參數不能悄悄略過
        ):
            self.fails("invalid_request", "add_ledger_entry", args)
        self.assertEqual(self.call("list_ledger_entries")["count"], 0)

    def test_list_filters_limits_and_summarises(self) -> None:
        self.add(title="午餐", amount=120, date="2026-09-21")
        self.add(title="晚餐", amount=300, date="2026-09-22", merchant="居酒屋")
        self.add(title="高鐵", amount=1490, date="2025-03-01", category="交通通勤")
        self.add(kind="income", title="賣舊手機", amount=8000, date="2026-09-20", category="其他")

        everything = self.call("list_ledger_entries")
        self.assertEqual(everything["count"], 4)
        self.assertFalse(everything["truncated"])
        self.assertEqual([row["title"] for row in everything["entries"]], ["晚餐", "午餐", "賣舊手機", "高鐵"])
        self.assertTrue(all(row["editable"] for row in everything["entries"]))
        # 支出合計不含單筆收入；單筆收入另列在 incomeSummary
        self.assertEqual(everything["expenseSummary"]["count"], 3)
        self.assertEqual(everything["expenseSummary"]["byCurrency"][0]["amount"], 1910.0)
        self.assertEqual(everything["incomeSummary"]["count"], 1)
        self.assertEqual(everything["incomeSummary"]["byCurrency"][0]["amount"], 8000.0)

        self.assertEqual(self.call("list_ledger_entries", {"year": 2025})["count"], 1)
        self.assertEqual(self.call("list_ledger_entries", {"month": "2026-09"})["count"], 3)
        self.assertEqual(
            [r["title"] for r in self.call("list_ledger_entries", {"startDate": "2026-09-21", "endDate": "2026-09-22"})["entries"]],
            ["晚餐", "午餐"],
        )
        self.assertEqual(self.call("list_ledger_entries", {"category": "餐飲聚會"})["count"], 2)
        self.assertEqual(self.call("list_ledger_entries", {"query": "居酒屋"})["entries"][0]["title"], "晚餐")
        incomes = self.call("list_ledger_entries", {"kind": "income"})
        self.assertEqual([row["title"] for row in incomes["entries"]], ["賣舊手機"])
        self.assertNotIn("expenseSummary", incomes)
        self.assertEqual(incomes["incomeSummary"]["byCurrency"][0]["amount"], 8000.0)
        expenses = self.call("list_ledger_entries", {"kind": "expense"})
        self.assertEqual(expenses["count"], 3)
        self.assertNotIn("incomeSummary", expenses)

        limited = self.call("list_ledger_entries", {"limit": 2})
        self.assertEqual((len(limited["entries"]), limited["count"], limited["truncated"]), (2, 4, True))
        self.assertEqual(self.call("list_ledger_entries", {"year": 2001}), {
            "entries": [], "count": 0, "truncated": False,
            "expenseSummary": {"count": 0, "byCurrency": [], "byCategory": []},
            "incomeSummary": {"count": 0, "byCurrency": [], "byCategory": []},
        })

    def test_list_rejects_invalid_filters(self) -> None:
        for args in (
            {"limit": 0}, {"limit": 201}, {"limit": 1.5}, {"year": 26}, {"year": "2026"},
            {"kind": "both"}, {"month": "2026-9"}, {"month": "2026-13"},
            {"year": 2025, "month": "2026-09"},
            {"startDate": "2026/09/01"}, {"endDate": "2026-02-30"},
            {"startDate": "2026-09-22", "endDate": "2026-09-20"},
            {"unknownFilter": 1},
        ):
            self.fails("invalid_request", "list_ledger_entries", args)

    def test_update_merges_only_given_fields(self) -> None:
        entry = self.add(merchant="便當店", note="加蛋")
        updated = self.call("update_ledger_entry", {"id": entry["id"], "amount": 135, "note": ""})["entry"]
        self.assertEqual(updated["id"], entry["id"])
        self.assertEqual((updated["amount"], updated["note"]), (135.0, ""))
        self.assertEqual(
            (updated["title"], updated["date"], updated["merchant"], updated["category"]),
            ("午餐", "2026-09-21", "便當店", "餐飲聚會"),
        )
        self.assertTrue(self.owns("expense", entry["id"]))

    def test_update_rejects_invalid_input_and_keeps_the_row(self) -> None:
        entry = self.add()
        self.fails("invalid_request", "update_ledger_entry", {"id": entry["id"]})
        self.fails("invalid_request", "update_ledger_entry", {"id": entry["id"], "amount": 0})
        self.fails("invalid_request", "update_ledger_entry", {"id": entry["id"], "date": "昨天"})
        self.fails("invalid_request", "update_ledger_entry", {"id": entry["id"], "title": ""})
        self.fails("invalid_request", "update_ledger_entry", {"amount": 5})
        self.assertEqual(self.call("list_ledger_entries")["entries"][0]["amount"], 120.0)

    def test_delete_removes_row_and_ownership(self) -> None:
        entry = self.add()
        self.assertEqual(self.call("delete_ledger_entry", {"id": entry["id"]}), {"ok": True, "removed": entry["id"]})
        self.assertEqual(self.call("list_ledger_entries")["count"], 0)
        self.assertFalse(self.owns("expense", entry["id"]))
        # 刪掉之後再刪：所有權已經忘掉，不會回成功
        self.fails("not_owned", "delete_ledger_entry", {"id": entry["id"]})
        self.fails("invalid_request", "delete_ledger_entry", {})

    def test_other_token_cannot_update_or_delete(self) -> None:
        entry = self.add()
        self.fails("not_owned", "update_ledger_entry", {"id": entry["id"], "amount": 1}, token_id=self.other_token_id)
        self.fails("not_owned", "delete_ledger_entry", {"id": entry["id"]}, token_id=self.other_token_id)
        self.assertEqual(self.call("list_ledger_entries")["entries"][0]["amount"], 120.0)
        self.assertTrue(self.owns("expense", entry["id"]))

    def test_bot_cannot_update_or_delete_user_created_entry(self) -> None:
        mine = self.user_entry()
        self.fails("not_owned", "update_ledger_entry", {"id": mine["id"], "amount": 1})
        self.fails("not_owned", "delete_ledger_entry", {"id": mine["id"]})
        self.fails("not_owned", "delete_ledger_entry", {"id": "exp-missing"})
        listed = self.call("list_ledger_entries")
        self.assertEqual([(row["id"], row["amount"], row["editable"]) for row in listed["entries"]], [(mine["id"], 18000.0, False)])

    def test_owned_but_already_gone_is_not_found(self) -> None:
        entry = self.add()
        in_session(lambda s: expense_store.delete(s, self.user_id, entry["id"]))
        self.fails("not_found", "update_ledger_entry", {"id": entry["id"], "amount": 5})
        self.fails("not_found", "delete_ledger_entry", {"id": entry["id"]})


class RecurringTest(LedgerToolCase):
    def rule_args(self, kind: str, **overrides) -> dict:
        body = {
            "kind": kind,
            "name": "薪水" if kind == "income" else "房租",
            "expectedAmount": 60000,
            "dayOfMonth": 5,
            "startMonth": "2026-01",
        }
        body.update(overrides)
        return body

    def create(self, kind: str, **overrides) -> dict:
        return self.call("create_recurring_rule", self.rule_args(kind, **overrides))["rule"]

    def user_rule(self, kind: str) -> dict:
        body = {key: value for key, value in self.rule_args(kind).items() if key != "kind"}
        return in_session(lambda s: RECURRING[kind]["store"].create_rule(s, self.user_id, body))["rule"]

    def resolve(self, kind: str, rule_id: str, period: str = "2026-03", **extra) -> dict:
        args = {"kind": kind, "ruleId": rule_id, "period": period, "status": RECURRING[kind]["done"]}
        args.update(extra)
        return self.call("resolve_recurring_period", args)["occurrence"]

    def test_create_list_update_archive(self) -> None:
        for kind, names in RECURRING.items():
            with self.subTest(kind=kind):
                rule = self.create(kind, category="其他", note="每月")
                self.assertTrue(rule["id"].startswith(names["rule_prefix"]))
                self.assertEqual(
                    (rule["expectedAmount"], rule["dayOfMonth"], rule["startMonth"], rule["endMonth"], rule["active"]),
                    (60000.0, 5, "2026-01", "", True),
                )
                self.assertTrue(self.owns(names["rule_kind"], rule["id"]))

                listed = self.call("list_recurring", {"kind": kind})
                self.assertEqual(listed["kind"], kind)
                self.assertEqual([row["id"] for row in listed["rules"]], [rule["id"]])
                self.assertEqual(listed["occurrences"], [])
                self.assertEqual(listed["due"][0]["period"], "2026-01")
                json.dumps(listed)

                updated = self.call(
                    "update_recurring_rule",
                    {"kind": kind, "ruleId": rule["id"], "expectedAmount": 65000, "endMonth": "2030-12"},
                )["rule"]
                self.assertEqual((updated["expectedAmount"], updated["endMonth"]), (65000.0, "2030-12"))
                self.assertEqual((updated["name"], updated["dayOfMonth"], updated["note"]), (rule["name"], 5, "每月"))
                cleared = self.call("update_recurring_rule", {"kind": kind, "ruleId": rule["id"], "endMonth": ""})
                self.assertEqual(cleared["rule"]["endMonth"], "")

                archived = self.call("archive_recurring_rule", {"kind": kind, "ruleId": rule["id"]})["rule"]
                self.assertFalse(archived["active"])
                self.assertEqual(archived["endMonth"], bot_registry.today().strftime("%Y-%m"))

    def test_expense_rule_keeps_merchant_and_income_rule_rejects_it(self) -> None:
        self.assertEqual(self.create("expense", merchant="房東")["merchant"], "房東")
        self.fails("invalid_request", "create_recurring_rule", self.rule_args("income", merchant="公司"))

    def test_create_without_start_month_uses_taiwan_this_month(self) -> None:
        for kind in RECURRING:
            with self.subTest(kind=kind), mock.patch.object(bot_registry, "today", return_value=date(2031, 5, 6)):
                args = {key: value for key, value in self.rule_args(kind).items() if key != "startMonth"}
                self.assertEqual(self.call("create_recurring_rule", args)["rule"]["startMonth"], "2031-05")

    def test_create_and_list_reject_invalid_input(self) -> None:
        for kind in RECURRING:
            for overrides in (
                {"name": ""}, {"expectedAmount": 0}, {"expectedAmount": "60000"}, {"dayOfMonth": 0},
                {"dayOfMonth": 32}, {"dayOfMonth": 5.5}, {"startMonth": "2026-13"}, {"startMonth": "2026-1"},
                {"endMonth": "2025-12"}, {"active": False},
            ):
                with self.subTest(kind=kind, overrides=overrides):
                    self.fails("invalid_request", "create_recurring_rule", self.rule_args(kind, **overrides))
            self.assertEqual(self.call("list_recurring", {"kind": kind})["rules"], [])
        self.fails("invalid_request", "create_recurring_rule", self.rule_args("salary"))
        self.fails("invalid_request", "list_recurring", {})
        self.fails("invalid_request", "list_recurring", {"kind": "both"})
        self.fails("invalid_request", "list_recurring", {"kind": "income", "year": 99999})

    def test_update_rule_rejects_invalid_input(self) -> None:
        for kind in RECURRING:
            with self.subTest(kind=kind):
                rule = self.create(kind)
                base = {"kind": kind, "ruleId": rule["id"]}
                self.fails("invalid_request", "update_recurring_rule", base)
                self.fails("invalid_request", "update_recurring_rule", {**base, "expectedAmount": -1})
                self.fails("invalid_request", "update_recurring_rule", {**base, "endMonth": "2020-01"})
                self.fails("invalid_request", "update_recurring_rule", {"kind": kind, "name": "x"})
                self.fails("invalid_request", "archive_recurring_rule", {"kind": kind})
                kept = self.call("list_recurring", {"kind": kind})["rules"][0]
                self.assertEqual((kept["expectedAmount"], kept["endMonth"]), (60000.0, ""))

    def test_rule_ownership(self) -> None:
        for kind, names in RECURRING.items():
            with self.subTest(kind=kind):
                rule = self.create(kind)
                base = {"kind": kind, "ruleId": rule["id"]}
                other = self.other_token_id
                self.fails("not_owned", "update_recurring_rule", {**base, "expectedAmount": 1}, token_id=other)
                self.fails("not_owned", "archive_recurring_rule", base, token_id=other)

                mine = self.user_rule(kind)
                self.fails("not_owned", "update_recurring_rule", {"kind": kind, "ruleId": mine["id"], "name": "x"})
                self.fails("not_owned", "archive_recurring_rule", {"kind": kind, "ruleId": mine["id"]})
                # kind 對不上（拿收入規則的 id 去改支出）也是 not_owned，不會改到別張表
                wrong = "expense" if kind == "income" else "income"
                self.fails("not_owned", "archive_recurring_rule", {"kind": wrong, "ruleId": rule["id"]})

                rules = {row["id"]: row for row in self.call("list_recurring", {"kind": kind})["rules"]}
                self.assertTrue(all(row["active"] and row["expectedAmount"] == 60000.0 for row in rules.values()))
                self.assertEqual(len(rules), 2)

    def test_resolve_works_on_user_rule_and_occurrence_belongs_to_token(self) -> None:
        for kind, names in RECURRING.items():
            with self.subTest(kind=kind):
                rule = self.user_rule(kind)
                self.assertFalse(self.owns(names["rule_kind"], rule["id"]))
                done = self.resolve(kind, rule["id"], date="2026-03-05", amount=61234, note="含加班")
                self.assertTrue(done["id"].startswith(names["occurrence_prefix"]))
                self.assertEqual(
                    (done["period"], done["status"], done[names["date_field"]], done["amount"], done["note"]),
                    ("2026-03", names["done"], "2026-03-05", 61234.0, "含加班"),
                )
                self.assertTrue(self.owns(names["occurrence_kind"], done["id"]))
                self.assertFalse(self.owns(names["occurrence_kind"], done["id"], token_id=self.other_token_id))

                skipped = self.call(
                    "resolve_recurring_period",
                    {"kind": kind, "ruleId": rule["id"], "period": "2026-04", "status": "skipped"},
                )["occurrence"]
                self.assertEqual((skipped["status"], skipped["amount"], skipped[names["date_field"]]), ("skipped", 0.0, ""))
                self.assertTrue(self.owns(names["occurrence_kind"], skipped["id"]))

                listed = self.call("list_recurring", {"kind": kind, "year": 2026})
                self.assertEqual({row["period"] for row in listed["occurrences"]}, {"2026-03", "2026-04"})
                self.assertNotIn("2026-03", {row["period"] for row in listed["due"]})
                self.assertEqual(self.call("list_recurring", {"kind": kind, "year": 2025})["occurrences"], [])

    def test_resolve_defaults_to_taiwan_today_and_expected_amount(self) -> None:
        for kind, names in RECURRING.items():
            with self.subTest(kind=kind), mock.patch.object(bot_registry, "today", return_value=date(2031, 5, 6)):
                rule = self.user_rule(kind)
                done = self.resolve(kind, rule["id"], period="2031-05")
                self.assertEqual((done[names["date_field"]], done["amount"]), ("2031-05-06", 60000.0))

    def test_resolve_rejects_invalid_input(self) -> None:
        for kind, names in RECURRING.items():
            with self.subTest(kind=kind):
                rule = self.create(kind, endMonth="2026-06")
                base = {"kind": kind, "ruleId": rule["id"], "period": "2026-03", "status": names["done"]}
                for overrides in (
                    {"period": "2026-3"}, {"period": "2025-12"}, {"period": "2026-07"}, {"period": None},
                    {"status": names["other"]}, {"status": "done"}, {"status": None}, {"amount": 0},
                    {"amount": "60000"}, {"date": "3/5"}, {"ruleId": None},
                ):
                    with self.subTest(overrides=overrides):
                        self.fails("invalid_request", "resolve_recurring_period", {**base, **overrides})
                self.fails("not_found", "resolve_recurring_period", {**base, "ruleId": "nope"})
                self.assertEqual(self.call("list_recurring", {"kind": kind})["occurrences"], [])

                self.resolve(kind, rule["id"])
                # 同一期只能處理一次
                self.fails("invalid_request", "resolve_recurring_period", base)
                self.assertEqual(len(self.call("list_recurring", {"kind": kind})["occurrences"]), 1)
        self.fails("invalid_request", "resolve_recurring_period",
                   {"kind": "income", "ruleId": "x", "period": "2026-03", "status": "received", "merchant": "公司"})

    def test_update_and_delete_occurrence(self) -> None:
        for kind, names in RECURRING.items():
            with self.subTest(kind=kind):
                rule = self.user_rule(kind)
                done = self.resolve(kind, rule["id"], date="2026-03-05", note="原本")
                base = {"kind": kind, "occurrenceId": done["id"]}

                updated = self.call("update_recurring_occurrence", {**base, "amount": 59000})["occurrence"]
                self.assertEqual(
                    (updated["id"], updated["amount"], updated[names["date_field"]], updated["note"], updated["status"]),
                    (done["id"], 59000.0, "2026-03-05", "原本", names["done"]),
                )
                moved = self.call("update_recurring_occurrence", {**base, "date": "2026-03-07", "note": ""})["occurrence"]
                self.assertEqual((moved["amount"], moved[names["date_field"]], moved["note"]), (59000.0, "2026-03-07", ""))

                for overrides in ({}, {"amount": 0}, {"date": "2026-03-32"}, {"status": "skipped"}):
                    self.fails("invalid_request", "update_recurring_occurrence", {**base, **overrides})
                self.fails("invalid_request", "update_recurring_occurrence", {"kind": kind, "amount": 5})
                self.fails("invalid_request", "delete_recurring_occurrence", {"kind": kind})

                self.assertEqual(self.call("delete_recurring_occurrence", base), {"ok": True, "removed": done["id"]})
                self.assertFalse(self.owns(names["occurrence_kind"], done["id"]))
                listed = self.call("list_recurring", {"kind": kind})
                self.assertEqual(listed["occurrences"], [])
                self.assertIn("2026-03", {row["period"] for row in listed["due"]})
                self.fails("not_owned", "delete_recurring_occurrence", base)

    def test_updating_skipped_occurrence_needs_amount_and_defaults_date(self) -> None:
        for kind, names in RECURRING.items():
            with self.subTest(kind=kind):
                rule = self.user_rule(kind)
                skipped = self.resolve(kind, rule["id"], status="skipped")
                base = {"kind": kind, "occurrenceId": skipped["id"]}
                self.fails("invalid_request", "update_recurring_occurrence", {**base, "note": "補記"})
                with mock.patch.object(bot_registry, "today", return_value=date(2031, 5, 6)):
                    fixed = self.call("update_recurring_occurrence", {**base, "amount": 500})["occurrence"]
                self.assertEqual(
                    (fixed["status"], fixed["amount"], fixed[names["date_field"]]),
                    (names["done"], 500.0, "2031-05-06"),
                )

    def test_occurrence_ownership(self) -> None:
        for kind, names in RECURRING.items():
            with self.subTest(kind=kind):
                rule = self.user_rule(kind)
                done = self.resolve(kind, rule["id"])
                base = {"kind": kind, "occurrenceId": done["id"]}
                other = self.other_token_id
                self.fails("not_owned", "update_recurring_occurrence", {**base, "amount": 1}, token_id=other)
                self.fails("not_owned", "delete_recurring_occurrence", base, token_id=other)

                body = {names["date_field"]: "2026-02-05", "amount": 60000}
                mine = in_session(
                    lambda s: names["store"].resolve(s, self.user_id, rule["id"], "2026-02", names["done"], body)
                )["occurrence"]
                self.fails("not_owned", "update_recurring_occurrence", {"kind": kind, "occurrenceId": mine["id"], "amount": 1})
                self.fails("not_owned", "delete_recurring_occurrence", {"kind": kind, "occurrenceId": mine["id"]})

                rows = self.call("list_recurring", {"kind": kind})["occurrences"]
                self.assertEqual(sorted(row["amount"] for row in rows), [60000.0, 60000.0])

    def test_owned_but_already_gone_is_not_found(self) -> None:
        for kind, names in RECURRING.items():
            with self.subTest(kind=kind):
                rule = self.user_rule(kind)
                done = self.resolve(kind, rule["id"])
                in_session(lambda s: names["store"].delete_occurrence(s, self.user_id, done["id"]))
                base = {"kind": kind, "occurrenceId": done["id"]}
                self.fails("not_found", "update_recurring_occurrence", {**base, "amount": 5})
                self.fails("not_found", "delete_recurring_occurrence", base)


class CashflowSummaryTest(LedgerToolCase):
    def test_monthly_and_yearly_cashflow_combines_one_off_and_recurring(self) -> None:
        self.call(
            "add_ledger_entries",
            {
                "entries": [
                    {"title": "聚餐", "amount": 1000, "date": "2026-03-10", "category": "餐飲聚會"},
                    {"kind": "income", "title": "獎金", "amount": 5000, "date": "2026-03-15", "category": "其他"},
                    {"title": "二月消費", "amount": 500, "date": "2026-02-10", "category": "餐飲聚會"},
                ]
            },
        )
        inc_rule = self.call(
            "create_recurring_rule",
            {"kind": "income", "name": "薪水", "expectedAmount": 60000, "dayOfMonth": 5, "startMonth": "2026-02"},
        )["rule"]
        exp_rule = self.call(
            "create_recurring_rule",
            {
                "kind": "expense", "name": "房租", "expectedAmount": 19000, "dayOfMonth": 5,
                "startMonth": "2026-02", "category": "房租居住",
            },
        )["rule"]
        self.call(
            "resolve_recurring_period",
            {"kind": "income", "ruleId": inc_rule["id"], "period": "2026-03", "status": "received", "amount": 60000},
        )
        self.call(
            "resolve_recurring_period",
            {"kind": "expense", "ruleId": exp_rule["id"], "period": "2026-03", "status": "paid", "amount": 19000},
        )

        march = self.call("get_cashflow_summary", {"period": "2026-03"})
        self.assertEqual((march["period"], march["year"]), ("2026-03", None))
        (twd,) = march["byCurrency"]
        self.assertEqual(twd["oneOffIncome"], 5000.0)
        self.assertEqual(twd["recurringIncomeReceived"], 60000.0)
        self.assertEqual(twd["totalIncome"], 65000.0)
        self.assertEqual(twd["oneOffExpense"], 1000.0)
        self.assertEqual(twd["recurringExpensePaid"], 19000.0)
        self.assertEqual(twd["totalExpense"], 20000.0)
        self.assertEqual(twd["netCashflow"], 45000.0)

        cats = {c["category"]: (c["amount"], c["percent"]) for c in march["expenseByCategory"]}
        self.assertEqual(cats, {"房租居住": (19000.0, 95.0), "餐飲聚會": (1000.0, 5.0)})
        self.assertEqual(march["pendingRecurring"], {"income": [], "expense": []})

        # 整年查詢包含二月與三月，且二月尚未處理的固定收支列在 pendingRecurring
        yearly = self.call("get_cashflow_summary", {"year": 2026})
        self.assertEqual((yearly["period"], yearly["year"]), (None, 2026))
        self.assertEqual(yearly["byCurrency"][0]["totalExpense"], 20500.0)
        self.assertIn("2026-02", {d["period"] for d in yearly["pendingRecurring"]["income"]})
        self.assertIn("2026-02", {d["period"] for d in yearly["pendingRecurring"]["expense"]})

        self.fails("invalid_request", "get_cashflow_summary", {"period": "2026-03", "year": 2026})
        self.fails("invalid_request", "get_cashflow_summary", {"period": "2026-3"})
        self.fails("invalid_request", "get_cashflow_summary", {"year": 99})


class SummaryTest(LedgerToolCase):
    SECRETS = ("2330", "台積電", "stk-1", "lot-1", "sinopac", "永豐", "玉山銀行", "cash-1",
               "國泰世華", "liab-1", "0123456789", "薪轉戶")

    def seed(self, *, with_market: bool = True) -> None:
        async def _go(session):
            session.add(Stock(id="stk-1", user_id=self.user_id, symbol="2330", name="台積電", market="TSE", dividends=5000))
            session.add(Lot(id="lot-1", stock_id="stk-1", shares=1000, cost=500, broker="sinopac", note="0123456789"))
            session.add(CashAccount(id="cash-1", user_id=self.user_id, institution="玉山銀行", currency="TWD",
                                    amount=200000, note="薪轉戶"))
            session.add(Liability(id="liab-1", user_id=self.user_id, kind="loan", institution="國泰世華",
                                  currency="TWD", balance=300000, note="0123456789"))
            if with_market:
                session.add(MarketState(
                    user_id=self.user_id,
                    quotes={"2330": {"price": 600, "previousClose": 590}},
                    envelope={"fx": {"rates": {"TWD": 1.0}, "source": "online", "updatedAt": 1},
                              "connection": {"activeProvider": "sinopac", "logged_in": True}},
                    ts=datetime.now(timezone.utc),
                    agent_seen_at=datetime.now(timezone.utc),
                ))
            await session.commit()

        in_session(_go)

    def test_summary_totals_allocation_and_freshness(self) -> None:
        self.seed()
        summary = self.call("get_summary")
        self.assertEqual(
            set(summary),
            {
                "currency", "netWorth", "totalAssets", "totalLiabilities",
                "stockMarketValue", "stockCostValue", "cashTwd",
                "unrealized", "unrealizedPct", "netUnrealized", "netUnrealizedPct",
                "dividends", "totalPl", "totalPlPct", "dayPl", "dayPlPct",
                "allocation", "freshness", "notes",
            },
        )
        self.assertEqual(summary["currency"], "TWD")
        self.assertEqual(summary["totalLiabilities"], 300000.0)
        self.assertEqual(summary["totalAssets"], 800000.0)
        self.assertEqual(summary["netWorth"], 500000.0)
        self.assertEqual((summary["stockMarketValue"], summary["stockCostValue"], summary["cashTwd"]), (600000.0, 500000.0, 200000.0))
        self.assertEqual((summary["unrealized"], summary["unrealizedPct"]), (100000.0, 20.0))
        self.assertEqual((summary["dividends"], summary["totalPl"], summary["totalPlPct"]), (5000.0, 105000.0, 21.0))
        self.assertEqual(summary["dayPl"], 10000.0)
        allocation = {row["key"]: row for row in summary["allocation"]}
        self.assertEqual(set(allocation), {"stock", "cash"})
        self.assertEqual((allocation["stock"]["value"], allocation["stock"]["percent"]), (600000.0, 75.0))
        self.assertEqual((allocation["cash"]["value"], allocation["cash"]["percent"]), (200000.0, 25.0))
        for row in summary["allocation"]:
            self.assertEqual(set(row), {"key", "label", "value", "percent"})
        self.assertEqual(
            {key: summary["freshness"][key] for key in ("agent", "basis", "rates", "missingRates")},
            {"agent": "online", "basis": "quote", "rates": "live", "missingRates": []},
        )
        self.assertTrue(summary["freshness"]["quotesAt"])
        self.assertEqual(summary["notes"], [])

    def test_summary_does_not_leak_holdings_accounts_or_brokers(self) -> None:
        self.seed()
        text = json.dumps(self.call("get_summary"), ensure_ascii=False)
        for secret in self.SECRETS:
            self.assertNotIn(secret, text)
        for key in ("stocks", "lots", "holdingAllocation", "brokerAllocation", "cashByCurrency",
                    "connection", "institution", "symbol", "broker", "version"):
            self.assertNotIn(f'"{key}"', text)

    def test_summary_flags_stale_or_estimated_numbers(self) -> None:
        self.seed(with_market=False)
        summary = self.call("get_summary")
        self.assertEqual(
            (summary["freshness"]["agent"], summary["freshness"]["basis"], summary["freshness"]["rates"]),
            ("offline", "cost", "fallback"),
        )
        self.assertIsNone(summary["freshness"]["quotesAt"])
        self.assertEqual(len(summary["notes"]), 3)
        # 沒有報價時市值退回成本價，數字還在但必須被標示出來
        self.assertEqual(summary["totalAssets"], 700000.0)

    def test_summary_without_any_data_is_an_error_not_zero(self) -> None:
        error = self.fails("unavailable", "get_summary")
        self.assertNotIn("0", error.message)
        self.fails("invalid_request", "get_summary", {"detail": True})


class HistoryAndAiTest(LedgerToolCase):
    def seed_history(self) -> None:
        async def _go(session):
            for day, total, nw in (
                (date(2026, 8, 1), 1000000, 700000),
                (date(2026, 8, 15), 1100000, 800000),
                (date(2026, 9, 1), 1050000, 760000),
                (date(2026, 9, 20), 1200000, 910000),
            ):
                session.add(
                    HistoryPoint(
                        user_id=self.user_id,
                        date=day,
                        ts=datetime(day.year, day.month, day.day, tzinfo=timezone.utc),
                        source="test",
                        total=total,
                        stock_market_value=total - 200000,
                        stock_cost_value=700000,
                        cash_twd=200000,
                        liabilities=total - nw,
                        net_worth=nw,
                    )
                )
            await session.commit()

        in_session(_go)

    def test_get_history_daily_and_downsampled(self) -> None:
        self.fails("unavailable", "get_history")
        self.seed_history()

        out = self.call("get_history", {"days": 0})
        self.assertEqual((out["firstDate"], out["lastDate"], out["count"]), ("2026-08-01", "2026-09-20", 4))
        self.assertEqual((out["totalChange"], out["totalChangePct"]), (200000.0, 20.0))
        self.assertEqual((out["netWorthChange"], out["netWorthChangePct"]), (210000.0, 30.0))
        self.assertEqual(out["highPoint"]["date"], "2026-09-20")
        self.assertEqual(out["lowPoint"]["date"], "2026-08-01")

        monthly = self.call("get_history", {"days": 0, "granularity": "monthly"})
        self.assertEqual([pt["date"] for pt in monthly["points"]], ["2026-08-01", "2026-08-15", "2026-09-20"])
        self.assertEqual(monthly["totalPoints"], 4)

        self.fails("invalid_request", "get_history", {"days": -1})
        self.fails("invalid_request", "get_history", {"days": 9999})
        self.fails("invalid_request", "get_history", {"granularity": "hourly"})

    def test_list_ai_analyses(self) -> None:
        self.assertEqual(self.call("list_ai_analyses"), {"analyses": [], "count": 0})
        in_session(lambda s: ai_store.save(s, self.user_id, {"summary": "配置穩健", "score": 85}))
        in_session(lambda s: ai_store.save(s, self.user_id, {"summary": "現金略高", "score": 80}))

        listed = self.call("list_ai_analyses", {"limit": 1})
        self.assertEqual(listed["count"], 1)
        self.assertEqual(listed["analyses"][0]["summary"], "現金略高")

        self.fails("invalid_request", "list_ai_analyses", {"limit": 0})
        self.fails("invalid_request", "list_ai_analyses", {"limit": 99})


if __name__ == "__main__":
    unittest.main()
