"""雲端 agent 的測試：python -m unittest test_cloud_agent -v

**不打網路。** 這裡要驗的是決策，不是 HTTP：什麼時候該推、什麼時候不該推、
斷線期間堆積的舊資料怎麼處理、失敗多久才值得打擾使用者、pull 怎麼寫快取。

真正的傳輸由 `cloud/test_agent_auth.py` 從伺服器那一側驗。
"""

from __future__ import annotations

import json
import tempfile
import time
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

import cloud_agent
import expenses
import incomes
import recurring_expenses
import liabilities
import portfolio
import trades
import user_profile
from cloud_agent import CloudAgent


class FakeConfig:
    def __init__(self, enabled=True, base="https://cloud.example", token="tok"):
        self.cloud_enabled = enabled
        self.cloud_base_url = base
        self.cloud_agent_token = token

    @property
    def cloud_ready(self) -> bool:
        return bool(self.cloud_enabled and self.cloud_base_url and self.cloud_agent_token)


SNAPSHOT = {
    "stocks": [
        {
            "symbol": "2330",
            "name": "台積電",
            "price": 1085.0,
            "change": 5.0,
            "changePct": 0.46,
            "prevClose": 1080.0,
            "hasLivePrice": True,
        },
        {
            "symbol": "009816",
            "name": "某ETF",
            "price": 20.0,
            "hasLivePrice": False,  # 沒有即時報價，是用成本價推的
        },
    ],
    "fx": {"rates": {"TWD": 1.0}, "source": "online", "updatedAt": 1754000000},
    "fees": {"discount": 0.35, "minFee": 20},
    "connection": {"activeProvider": "fubon"},
    "refreshSeconds": 15,
    "sparklines": {"2330": [1070.0, 1080.0, 1085.0]},
    "totals": {"total": 1234567.0},
    # compute() 還會產出一堆別的欄位，這些都不該被推上去
    "rebalance": {"enabled": False},
    "allocation": [],
}

ROW = {"date": "2026-08-02", "ts": 1754100000, "source": "fubon", "total": 1234567.0}

PULL_BODY = {
    "portfolio": {
        "stocks": [
            {
                "id": "stk-2330",
                "symbol": "2330",
                "name": "台積電",
                "market": "TSE",
                "dividends": 0,
                "lots": [{"id": "lot-a", "shares": 1000, "cost": 900, "broker": "fubon", "note": ""}],
            }
        ],
        "cash": [
            {
                "id": "cash-1",
                "institution": "銀行",
                "currency": "TWD",
                "amount": 50000,
                "note": "",
            }
        ],
        "targets": {"stock": 80, "cash": 20},
    },
    "version": 7,
    "trades": [
        {
            "id": "trd-1",
            "ts": 1754000000,
            "date": "2026-08-01",
            "side": "buy",
            "symbol": "2330",
            "name": "台積電",
            "shares": 1000,
            "price": 900,
            "amount": 900000,
            "fee": 20,
            "tax": 0,
            "net": 900020,
            "broker": "fubon",
            "note": "",
            "stockId": "stk-2330",
            "lotId": "lot-a",
            "costBasis": None,
            "realized": None,
        }
    ],
    "expenses": [],
    "expenseCategories": ["3C 家電", "攝影器材"],
    "recurringIncomes": [{
        "id": "rin-1", "ts": 1, "name": "月薪", "category": "薪資", "currency": "TWD",
        "expectedAmount": 50000, "dayOfMonth": 5, "startMonth": "2026-08", "endMonth": "",
        "active": True, "note": "",
    }],
    "incomeOccurrences": [{
        "id": "inc-1", "ts": 2, "recurringIncomeId": "rin-1", "period": "2026-08",
        "status": "received", "receivedDate": "2026-08-05", "amount": 50000,
        "sourceName": "月薪", "category": "薪資", "currency": "TWD", "note": "",
    }],
    "recurringExpenses": [{
        "id": "rex-1", "ts": 3, "name": "房租", "category": "房租居住", "merchant": "房東",
        "currency": "TWD", "expectedAmount": 18000, "dayOfMonth": 5,
        "startMonth": "2026-08", "endMonth": "", "active": True, "note": "",
    }],
    "expenseOccurrences": [{
        "id": "exo-1", "ts": 4, "recurringExpenseId": "rex-1", "period": "2026-08",
        "status": "paid", "paidDate": "2026-08-05", "amount": 18000,
        "itemName": "房租", "category": "房租居住", "merchant": "房東", "currency": "TWD", "note": "",
    }],
    "profile": {
        "displayName": "雲端名字",
        "avatar": "data:image/png;base64,iVBORw0KGgo=",
        "updatedAt": "2026-12-01T00:00:00.000Z",
    },
}


class OfferTest(unittest.TestCase):
    """`offer()` 組出來的 payload。"""

    def setUp(self) -> None:
        self.agent = CloudAgent()
        # 不真的起執行緒，但要讓 offer() 認為自己是啟用的
        self.agent._thread = object()  # type: ignore[assignment]

    def payload(self, snapshot=None, row=None):
        self.agent.offer(snapshot or SNAPSHOT, row)
        return self.agent._pending

    def test_only_live_prices_are_pushed(self) -> None:
        """沒有即時報價的檔不推 —— 推上去雲端會以為那是真價。

        雲端的 compute() 對查不到報價的檔會自己退回成本價，跟本機行為一致；
        推一個成本價上去反而會讓它看起來像真的。
        """
        quotes = self.payload()["state"]["quotes"]
        self.assertIn("2330", quotes)
        self.assertNotIn("009816", quotes)

    def test_envelope_carries_exactly_the_snapshot_layer_blocks(self) -> None:
        env = self.payload()["state"]["envelope"]
        self.assertEqual(
            set(env), {"fx", "fees", "connection", "refreshSeconds", "sparklines"}
        )
        # 走勢點只有本機記得住（price_history.py），雲端靠這裡拿到
        self.assertEqual(env["sparklines"], {"2330": [1070.0, 1080.0, 1085.0]})
        # compute() 的產出不該混進來 —— 雲端會自己算
        self.assertNotIn("rebalance", env)
        self.assertNotIn("totals", env)

    def test_timestamp_carries_a_timezone(self) -> None:
        """不帶時區的字串會被 Postgres 當成 UTC，顯示出來早 8 小時。"""
        ts = self.payload()["state"]["ts"]
        self.assertTrue(ts.endswith("+00:00") or ts.endswith("Z"), ts)

    def test_history_row_is_passed_through_verbatim(self) -> None:
        """該不該記錄由 history.record() 決定，這裡不重判一次。"""
        self.assertEqual(self.payload(row=ROW)["history"], ROW)

    def test_no_history_row_means_no_history_push(self) -> None:
        """沒有行情來源時 history.record() 回 None —— 那一輪就不推歷史。"""
        self.assertIsNone(self.payload(row=None)["history"])

    def test_offer_is_a_noop_when_disabled(self) -> None:
        agent = CloudAgent()  # 沒有執行緒＝沒啟用
        agent.offer(SNAPSHOT, ROW)
        self.assertIsNone(agent._pending)


class SingleSlotTest(unittest.TestCase):
    """單槽暫存：後到的蓋掉先到的，不排隊。"""

    def setUp(self) -> None:
        self.agent = CloudAgent()
        self.agent._thread = object()  # type: ignore[assignment]

    def test_newer_offer_replaces_the_older_one(self) -> None:
        """雲端斷線期間堆積的舊報價一個都沒有意義，只有最後一筆有。"""
        self.agent.offer(SNAPSHOT, ROW)
        newer = {**SNAPSHOT, "refreshSeconds": 999}
        self.agent.offer(newer, ROW)

        self.assertEqual(self.agent._pending["state"]["envelope"]["refreshSeconds"], 999)

    def test_failed_push_keeps_the_payload(self) -> None:
        """送失敗不能把資料丟掉，否則下一筆要等到下次刷新才會有。"""
        self.agent.offer(SNAPSHOT, ROW)
        pending = self.agent._pending

        with mock.patch.object(self.agent, "_post", side_effect=RuntimeError("斷線")):
            with self.assertRaises(RuntimeError):
                self.agent._push(pending)

        self.assertIs(self.agent._pending, pending)


class StatusTest(unittest.TestCase):
    """失敗要可見，但不打擾。"""

    def setUp(self) -> None:
        self.agent = CloudAgent()
        self.agent._thread = object()  # type: ignore[assignment]

    def test_success_clears_the_error(self) -> None:
        self.agent._mark_failed(RuntimeError("斷線"))
        self.assertEqual(self.agent.status()["lastError"], "斷線")

        self.agent._mark_ok()
        st = self.agent.status()
        self.assertEqual(st["lastError"], "")
        self.assertFalse(st["alert"])
        self.assertIsNotNone(st["lastPushAt"])

    def test_a_brief_failure_does_not_raise_the_alert(self) -> None:
        """短暫抖動會被安靜重試吸收，不該打擾使用者。"""
        self.agent._mark_failed(RuntimeError("逾時"))
        self.assertFalse(self.agent.status()["alert"])

    def test_alert_after_thirty_minutes(self) -> None:
        """久到修得動也該修的時候才亮。天天亮的警告等於沒有警告。"""
        self.agent._mark_failed(RuntimeError("逾時"))
        self.agent.failing_since = time.time() - cloud_agent.ALERT_AFTER_SECONDS - 1
        self.assertTrue(self.agent.status()["alert"])

    def test_failing_since_is_not_reset_by_later_failures(self) -> None:
        """連續失敗的起點要保住，否則每次失敗都重新計時，紅點永遠不會亮。"""
        self.agent._mark_failed(RuntimeError("第一次"))
        first = self.agent.failing_since
        time.sleep(0.01)
        self.agent._mark_failed(RuntimeError("第二次"))
        self.assertEqual(self.agent.failing_since, first)


class LifecycleTest(unittest.TestCase):
    def test_disabled_config_starts_nothing(self) -> None:
        """[cloud] enabled = false 要維持完全現狀 —— 連執行緒都不存在。"""
        agent = CloudAgent()
        agent.configure(FakeConfig(enabled=False))
        self.assertIsNone(agent._thread)
        self.assertFalse(agent.status()["enabled"])

    def test_incomplete_config_is_treated_as_disabled(self) -> None:
        """少了 base_url 或 token 就當成沒開，不要半殘地跑起來。"""
        for cfg in (FakeConfig(base=""), FakeConfig(token="")):
            agent = CloudAgent()
            agent.configure(cfg)
            self.assertIsNone(agent._thread)

    def test_enable_then_disable(self) -> None:
        agent = CloudAgent()
        with mock.patch.object(CloudAgent, "_pull_portfolio"):
            agent.configure(FakeConfig())
            self.assertIsNotNone(agent._thread)
            self.assertTrue(agent.status()["enabled"])

            agent.configure(FakeConfig(enabled=False))
            self.assertIsNone(agent._thread)

    def test_heartbeat_is_sent_when_there_is_nothing_to_push(self) -> None:
        """心跳與報價分兩層：沒有新報價時仍然要讓雲端知道這台電腦活著。"""
        agent = CloudAgent()
        with mock.patch.object(CloudAgent, "_pull_portfolio"):
            agent.configure(FakeConfig())
            try:
                with mock.patch.object(agent, "_post") as post:
                    agent._wake.set()
                    time.sleep(0.15)
                    paths = [c.args[0] for c in post.call_args_list]
                    self.assertIn("/api/agent/heartbeat", paths)
            finally:
                agent.stop()

    def test_state_push_doubles_as_the_heartbeat(self) -> None:
        """有東西要推的時候不用再多發一次心跳 —— state 本身就更新 agent_seen_at。"""
        agent = CloudAgent()
        with mock.patch.object(CloudAgent, "_pull_portfolio"):
            agent.configure(FakeConfig())
            try:
                with mock.patch.object(agent, "_post") as post:
                    agent.offer(SNAPSHOT, ROW)
                    time.sleep(0.15)
                    paths = [c.args[0] for c in post.call_args_list]
                    self.assertIn("/api/agent/state", paths)
                    self.assertIn("/api/agent/history", paths)
                    self.assertNotIn("/api/agent/heartbeat", paths)
            finally:
                agent.stop()

    def test_state_payload_never_includes_holdings(self) -> None:
        """持倉只拉不推：offer 組出來的 state 沒有 stocks/lots/cash。"""
        agent = CloudAgent()
        agent._thread = object()  # type: ignore[assignment]
        agent.offer(SNAPSHOT, ROW)
        state = agent._pending["state"]
        self.assertEqual(set(state), {"quotes", "envelope", "ts"})
        self.assertNotIn("stocks", state)
        self.assertNotIn("lots", state)
        self.assertNotIn("cash", state)
        self.assertNotIn("portfolio", state)


class PullCacheTest(unittest.TestCase):
    """GET /api/agent/portfolio → 本機 JSON 快取。"""

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self._portfolio_path = portfolio.DATA_PATH
        self._trades_path = trades.DATA_PATH
        self._repay_path = liabilities.DATA_PATH
        self._expense_path = expenses.DATA_PATH
        self._expense_category_path = expenses.CATEGORY_PATH
        self._income_rules_path = incomes.RULES_PATH
        self._income_occurrences_path = incomes.OCCURRENCES_PATH
        self._recurring_expense_rules_path = recurring_expenses.RULES_PATH
        self._expense_occurrences_path = recurring_expenses.OCCURRENCES_PATH
        self._meta_path = cloud_agent.META_PATH
        self._profile_path = user_profile.PROFILE_PATH
        portfolio.DATA_PATH = root / "portfolio.json"
        trades.DATA_PATH = root / "trades.jsonl"
        liabilities.DATA_PATH = root / "repayments.jsonl"
        expenses.DATA_PATH = root / "expenses.jsonl"
        expenses.CATEGORY_PATH = root / "expense_categories.json"
        incomes.RULES_PATH = root / "recurring_incomes.json"
        incomes.OCCURRENCES_PATH = root / "income_occurrences.jsonl"
        recurring_expenses.RULES_PATH = root / "recurring_expenses.json"
        recurring_expenses.OCCURRENCES_PATH = root / "expense_occurrences.jsonl"
        cloud_agent.META_PATH = root / "cloud_meta.json"
        user_profile.PROFILE_PATH = root / "profile.json"
        self.agent = CloudAgent()
        self.agent._base = "https://cloud.example"
        self.agent._token = "tok"

    def tearDown(self) -> None:
        portfolio.DATA_PATH = self._portfolio_path
        trades.DATA_PATH = self._trades_path
        liabilities.DATA_PATH = self._repay_path
        expenses.DATA_PATH = self._expense_path
        expenses.CATEGORY_PATH = self._expense_category_path
        incomes.RULES_PATH = self._income_rules_path
        incomes.OCCURRENCES_PATH = self._income_occurrences_path
        recurring_expenses.RULES_PATH = self._recurring_expense_rules_path
        recurring_expenses.OCCURRENCES_PATH = self._expense_occurrences_path
        cloud_agent.META_PATH = self._meta_path
        user_profile.PROFILE_PATH = self._profile_path
        self.tmp.cleanup()

    def test_apply_writes_portfolio_trades_and_meta(self) -> None:
        self.agent._apply_portfolio_cache(PULL_BODY)

        data = portfolio.load()
        self.assertEqual(data["version"], 7)
        self.assertEqual(data["stocks"][0]["symbol"], "2330")
        self.assertEqual(data["cash"][0]["amount"], 50000)
        self.assertEqual(data["targets"], {"stock": 80, "cash": 20})

        listed = trades.load()
        self.assertEqual(len(listed["trades"]), 1)
        self.assertEqual(listed["trades"][0]["id"], "trd-1")
        self.assertEqual(expenses.load_categories(), ["3C 家電", "攝影器材"])
        income_data = incomes.load()
        self.assertEqual(income_data["rules"][0]["id"], "rin-1")
        self.assertEqual(income_data["occurrences"][0]["id"], "inc-1")
        recurring_expense_data = recurring_expenses.load()
        self.assertEqual(recurring_expense_data["rules"][0]["id"], "rex-1")
        self.assertEqual(recurring_expense_data["occurrences"][0]["id"], "exo-1")

        meta = json.loads(cloud_agent.META_PATH.read_text(encoding="utf-8"))
        self.assertEqual(meta, {"version": 7})
        self.assertEqual(user_profile.load(), PULL_BODY["profile"])

    def test_apply_without_profile_key_keeps_local_profile(self) -> None:
        """舊雲端（schema < 20）不帶 profile，本機存的名字與頭像不能被 pull 洗掉。"""
        local = user_profile.update({"displayName": "本機名字"})
        body = {k: v for k, v in PULL_BODY.items() if k != "profile"}
        self.agent._apply_portfolio_cache(body)
        self.assertEqual(user_profile.load(), local)

    def test_apply_profile_never_set_on_cloud_keeps_local_profile(self) -> None:
        """雲端剛升級、從沒設定過（updatedAt null）時，舊雲端期間存在本機的資料要留著。"""
        local = user_profile.update({"displayName": "本機名字"})
        body = {
            **PULL_BODY,
            "profile": {"displayName": "", "avatar": "", "updatedAt": None},
        }
        self.agent._apply_portfolio_cache(body)
        self.assertEqual(user_profile.load(), local)

    def test_apply_cloud_profile_overwrites_local_cache(self) -> None:
        user_profile.update({"displayName": "舊名字", "avatar": "data:image/jpeg;base64,AAAA"})
        body = {
            **PULL_BODY,
            "profile": {"displayName": "", "avatar": "", "updatedAt": "2026-12-02T00:00:00.000Z"},
        }
        self.agent._apply_portfolio_cache(body)
        self.assertEqual(
            user_profile.load(),
            {"displayName": "", "avatar": "", "updatedAt": "2026-12-02T00:00:00.000Z"},
        )

    def test_apply_rejects_non_object_profile(self) -> None:
        with self.assertRaises(RuntimeError):
            self.agent._apply_portfolio_cache({**PULL_BODY, "profile": "nope"})

    def test_apply_rewrites_trades_not_appends(self) -> None:
        trades.replace_all([{"id": "trd-old", "side": "buy", "symbol": "0050"}])
        self.agent._apply_portfolio_cache(PULL_BODY)
        ids = [t["id"] for t in trades.load()["trades"]]
        self.assertEqual(ids, ["trd-1"])
        self.assertNotIn("trd-old", ids)

    def test_pull_calls_get_and_writes(self) -> None:
        with mock.patch.object(self.agent, "_get", return_value=PULL_BODY) as get:
            self.agent._pull_portfolio()
        get.assert_called_once_with("/api/agent/portfolio")
        self.assertEqual(portfolio.load()["version"], 7)
        self.assertGreater(self.agent.last_pull_at, 0)

    def test_apply_rejects_bad_shape(self) -> None:
        with self.assertRaises(RuntimeError):
            self.agent._apply_portfolio_cache({"version": 1})  # no portfolio
        with self.assertRaises(RuntimeError):
            self.agent._apply_portfolio_cache(
                {"portfolio": {}, "version": 1, "trades": "nope"}
            )

    def test_apply_remote_portfolio_keeps_liabilities(self) -> None:
        body = {
            "portfolio": {
                "stocks": [],
                "cash": [
                    {
                        "id": "c1",
                        "institution": "台銀",
                        "currency": "TWD",
                        "amount": 1000,
                    }
                ],
                "liabilities": [
                    {
                        "id": "lia-1",
                        "kind": "card",
                        "institution": "卡",
                        "currency": "TWD",
                        "balance": 500,
                        "rate": 0,
                        "monthlyPayment": 0,
                        "dueDay": 15,
                        "cashId": "c1",
                        "note": "",
                    }
                ],
                "targets": {"stock": 70, "cash": 30},
            },
            "version": 7,
            "trades": [],
            "fxTransfers": [],
            "repayments": [
                {
                    "id": "rep-1",
                    "date": "2026-08-15",
                    "liabilityId": "lia-1",
                    "amount": 100,
                    "principal": 100,
                    "interest": 0,
                }
            ],
        }
        self.agent._apply_portfolio_cache(body)
        data = portfolio.load()
        self.assertEqual(len(data["liabilities"]), 1)
        self.assertEqual(data["liabilities"][0]["balance"], 500)
        self.assertEqual(len(liabilities.rows()), 1)
        self.assertEqual(liabilities.rows()[0]["id"], "rep-1")

    def test_apply_remote_portfolio_without_liabilities_key(self) -> None:
        body = {
            "portfolio": {"stocks": [], "cash": [], "targets": {}},
            "version": 1,
            "trades": [],
            "fxTransfers": [],
        }
        self.agent._apply_portfolio_cache(body)
        self.assertEqual(portfolio.load()["liabilities"], [])
        self.assertEqual(liabilities.rows(), [])

    def test_apply_preserves_local_due_ack_when_cloud_omits_it(self) -> None:
        """雲端舊版不帶 dueAckDate 時，本機「忽略本期」不能被 pull 洗掉。"""
        portfolio.save(
            {
                "version": 1,
                "stocks": [],
                "cash": [],
                "liabilities": [
                    {
                        "id": "lia-1",
                        "kind": "loan",
                        "institution": "房貸",
                        "currency": "TWD",
                        "balance": 100,
                        "dueDay": 1,
                        "dueAckDate": "2026-08-01",
                        "cashId": "",
                        "note": "",
                    }
                ],
                "targets": {"stock": 0, "cash": 0},
            }
        )
        body = {
            "portfolio": {
                "stocks": [],
                "cash": [],
                "liabilities": [
                    {
                        "id": "lia-1",
                        "kind": "loan",
                        "institution": "房貸",
                        "currency": "TWD",
                        "balance": 100,
                        "dueDay": 1,
                        "cashId": "",
                        "note": "",
                    }
                ],
                "targets": {"stock": 0, "cash": 0},
            },
            "version": 2,
            "trades": [],
            "fxTransfers": [],
            "repayments": [],
        }
        self.agent._apply_portfolio_cache(body)
        row = portfolio.load()["liabilities"][0]
        self.assertEqual(row["dueAckDate"], "2026-08-01")

    def test_apply_preserves_local_term_months_when_cloud_omits_it(self) -> None:
        """雲端舊版不帶 termMonths 時，本機剩餘期數不能被 pull 洗掉。"""
        portfolio.save(
            {
                "version": 1,
                "stocks": [],
                "cash": [],
                "liabilities": [
                    {
                        "id": "lia-1",
                        "kind": "loan",
                        "institution": "房貸",
                        "currency": "TWD",
                        "balance": 100,
                        "termMonths": 240,
                        "dueDay": 1,
                        "cashId": "",
                        "note": "",
                    }
                ],
                "targets": {"stock": 0, "cash": 0},
            }
        )
        body = {
            "portfolio": {
                "stocks": [],
                "cash": [],
                "liabilities": [
                    {
                        "id": "lia-1",
                        "kind": "loan",
                        "institution": "房貸",
                        "currency": "TWD",
                        "balance": 100,
                        "dueDay": 1,
                        "cashId": "",
                        "note": "",
                    }
                ],
                "targets": {"stock": 0, "cash": 0},
            },
            "version": 2,
            "trades": [],
            "fxTransfers": [],
            "repayments": [],
        }
        self.agent._apply_portfolio_cache(body)
        row = portfolio.load()["liabilities"][0]
        self.assertEqual(row["termMonths"], 240)


class SchemaDriftTest(unittest.TestCase):
    """雲端與本機分開部署，中間空窗期本機的新欄位會被靜靜丟掉。

    這裡驗的是**什麼時候該把話講出來** —— 誤報比漏報更糟：常常亮的警告
    兩週後就會被無視，而這條警告是「欄位存不進去」的唯一線索。
    """

    def setUp(self) -> None:
        self.agent = CloudAgent()

    def test_unknown_version_is_not_drift(self) -> None:
        """剛啟動還沒問到、或雲端是不回報版本的舊映像 —— 都是 None。

        把未知當成落後的話，每次開 App 的頭幾秒都會閃一次紅字。
        """
        self.assertIsNone(self.agent.cloud_schema)
        self.assertIsNone(self.agent.schema_drift())

    def test_older_cloud_is_drift_and_message_names_the_deploy_command(self) -> None:
        self.agent._note_schema({"schemaVersion": cloud_agent.REQUIRED_CLOUD_SCHEMA - 1})
        drift = self.agent.schema_drift()
        self.assertIsNotNone(drift)
        assert drift is not None
        self.assertEqual(drift["required"], cloud_agent.REQUIRED_CLOUD_SCHEMA)
        self.assertEqual(drift["actual"], cloud_agent.REQUIRED_CLOUD_SCHEMA - 1)
        # 訊息要能自己讀懂 —— 使用者看到的是一行字，不是 traceback
        self.assertIn("selfhost.py up", drift["message"])

    def test_matching_version_is_not_drift(self) -> None:
        self.agent._note_schema({"schemaVersion": cloud_agent.REQUIRED_CLOUD_SCHEMA})
        self.assertIsNone(self.agent.schema_drift())

    def test_newer_cloud_is_not_drift(self) -> None:
        """雲端先部署是正常的：只新增欄位、不改語意，舊本機照跑。"""
        self.agent._note_schema({"schemaVersion": cloud_agent.REQUIRED_CLOUD_SCHEMA + 5})
        self.assertIsNone(self.agent.schema_drift())

    def test_missing_key_keeps_the_previous_value(self) -> None:
        """**不是每個端點都回 schemaVersion。** 缺鍵時覆寫成 None 會讓
        「未知」與「已知舊版」互相蓋來蓋去，警告就會閃爍。"""
        self.agent._note_schema({"schemaVersion": 2})
        self.agent._note_schema({"ok": True})
        self.assertEqual(self.agent.cloud_schema, 2)

    def test_garbage_version_is_ignored(self) -> None:
        self.agent._note_schema({"schemaVersion": 2})
        self.agent._note_schema({"schemaVersion": "很多"})
        self.assertEqual(self.agent.cloud_schema, 2)

    def test_status_exposes_versions_for_the_settings_panel(self) -> None:
        self.agent._note_schema({"schemaVersion": 1})
        st = self.agent.status()
        self.assertEqual(st["cloudSchema"], 1)
        self.assertEqual(st["requiredSchema"], cloud_agent.REQUIRED_CLOUD_SCHEMA)
        self.assertIsNotNone(st["schemaDrift"])

    def test_status_without_a_known_version_says_none(self) -> None:
        st = self.agent.status()
        self.assertIsNone(st["cloudSchema"])
        self.assertIsNone(st["schemaDrift"])


class JobRunnerTest(unittest.TestCase):
    """agent 這一側的指令佇列：領取 → 執行 → 回報。

    這裡驗的是**傳輸與失敗處理**，不是同步邏輯本身（那在 test_jobs / sync）。
    """

    def setUp(self) -> None:
        self.agent = CloudAgent()
        self.posts: list[tuple[str, Any]] = []

    def fake_post(self, claim_response: dict | None = None):
        """記錄每一次 POST，並讓 claim 回指定的內容。"""

        def _post(path: str, body: Any = None) -> dict:
            self.posts.append((path, body))
            if path == "/api/agent/jobs/claim":
                return claim_response if claim_response is not None else {"job": None}
            return {"ok": True}

        return _post

    def paths(self) -> list[str]:
        return [p for p, _ in self.posts]

    def test_no_runner_means_no_polling(self) -> None:
        """沒註冊執行器就完全不該去領 —— 領了也沒人做，只是把 job 卡在 running。"""
        self.agent._post = self.fake_post()  # type: ignore[method-assign]
        self.agent._run_one_job()
        self.assertEqual(self.posts, [])

    def test_empty_queue_does_nothing_more(self) -> None:
        self.agent.set_job_runner(lambda kind, payload: {})
        self.agent._post = self.fake_post({"job": None})  # type: ignore[method-assign]
        self.agent._run_one_job()
        self.assertEqual(self.paths(), ["/api/agent/jobs/claim"])

    def test_extended_job_pulls_current_portfolio_before_running(self):
        seen = []
        self.agent._pull_portfolio = lambda: seen.append("pull")
        self.agent.set_job_runner(lambda kind, payload: seen.append("run") or {"ok": True})
        self.agent._post = self.fake_post({"job": {"id": "job-new", "kind": "cash.plan", "payload": {"source": "tdcc"}}})
        self.agent._run_one_job()
        self.assertEqual(seen, ["pull", "run"])
        self.assertIn("cash.plan", self.posts[0][1]["kinds"])

    def test_failed_pull_prevents_extended_job_execution(self):
        runner = mock.Mock()
        self.agent.set_job_runner(runner)
        self.agent._pull_portfolio = mock.Mock(side_effect=RuntimeError("SoT 無法讀取"))
        self.agent._post = self.fake_post({"job": {"id": "job-new", "kind": "cash.apply", "payload": {}}})
        self.agent._run_one_job()
        runner.assert_not_called()
        self.assertFalse(self.posts[-1][1]["ok"])

    def test_runs_and_reports_success(self) -> None:
        seen: list[tuple[str, dict]] = []
        self.agent.set_job_runner(
            lambda kind, payload: seen.append((kind, payload)) or {"ok": True, "items": []}
        )
        self.agent._post = self.fake_post(  # type: ignore[method-assign]
            {"job": {"id": "job-1", "kind": "sync.plan", "payload": {"provider": "fubon"}}}
        )
        self.agent._run_one_job()

        self.assertEqual(seen, [("sync.plan", {"provider": "fubon"})])
        self.assertEqual(self.paths()[-1], "/api/agent/jobs/job-1/result")
        body = self.posts[-1][1]
        self.assertTrue(body["ok"])
        self.assertEqual(body["result"], {"ok": True, "items": []})

    def test_runner_failure_is_reported_as_a_readable_line(self) -> None:
        """使用者在遠端瀏覽器看到的就是這一行，所以送訊息不送 traceback。"""

        def boom(kind: str, payload: dict) -> dict:
            raise RuntimeError("無此權限使用此功能，請向營業員確認 API 是否已開通")

        self.agent.set_job_runner(boom)
        self.agent._post = self.fake_post(  # type: ignore[method-assign]
            {"job": {"id": "job-2", "kind": "sync.plan", "payload": {}}}
        )
        self.agent._run_one_job()

        body = self.posts[-1][1]
        self.assertFalse(body["ok"])
        self.assertIn("營業員", body["error"])
        self.assertEqual(self.agent.last_job_error, body["error"])

    def test_a_failed_job_does_not_mark_the_whole_connection_as_failing(self) -> None:
        """券商沒登入不代表雲端推送壞了。混在一起的話設定頁會亮紅點說
        「推送失敗」，而推送好好的 —— 一個會誤報的指示燈等於沒有。"""
        self.agent._mark_ok()
        self.agent.set_job_runner(lambda kind, payload: (_ for _ in ()).throw(RuntimeError("券商沒登入")))
        self.agent._post = self.fake_post(  # type: ignore[method-assign]
            {"job": {"id": "job-3", "kind": "sync.plan", "payload": {}}}
        )
        self.agent._run_one_job()

        self.assertEqual(self.agent.last_error, "")
        self.assertEqual(self.agent.failing_since, 0.0)
        self.assertIn("券商沒登入", self.agent.last_job_error)

    def test_claim_failure_is_swallowed(self) -> None:
        """連不上時下一輪再說，不要讓指令佇列拖垮整個背景執行緒。"""
        ran = []
        self.agent.set_job_runner(lambda kind, payload: ran.append(1) or {})

        def _post(path: str, body: Any = None) -> dict:
            raise RuntimeError("斷線")

        self.agent._post = _post  # type: ignore[method-assign]
        self.agent._run_one_job()  # 不該丟出例外
        self.assertEqual(ran, [])

    def test_malformed_claim_response_is_ignored(self) -> None:
        ran = []
        self.agent.set_job_runner(lambda kind, payload: ran.append(1) or {})
        self.agent._post = self.fake_post({"job": {"kind": "sync.plan"}})  # 沒有 id
        self.agent._run_one_job()
        self.assertEqual(ran, [])

    def test_report_failure_does_not_retry(self) -> None:
        """重試等於可能把同一個同步再跑一次。雲端那筆會停在 running，
        3 分鐘後自己轉成 failed。"""
        self.agent.set_job_runner(lambda kind, payload: {"ok": True})

        def _post(path: str, body: Any = None) -> dict:
            self.posts.append((path, body))
            if path == "/api/agent/jobs/claim":
                return {"job": {"id": "job-4", "kind": "sync.plan", "payload": {}}}
            raise RuntimeError("回報時斷線")

        self.agent._post = _post  # type: ignore[method-assign]
        self.agent._run_one_job()  # 不該丟出例外
        self.assertEqual(self.paths().count("/api/agent/jobs/job-4/result"), 1)


class JobDispatchTest(unittest.TestCase):
    """`jobs.run` —— 券商邊界的內側。"""

    def test_apply_never_passes_remove_symbols(self) -> None:
        """**第二道保險。** 雲端已經擋掉 removeSymbols 了，但會讓持倉變少的
        路徑不能靠「上游應該擋過了」（CLAUDE.md 規則 3 的原則）。
        """
        import jobs
        from routers import providers

        captured: dict[str, Any] = {}

        def fake_apply(provider: str, body: dict) -> dict:
            captured.update(body)
            return {"syncResult": {"applied": ["2330"], "count": 1}}

        with mock.patch.object(providers, "sync_apply", fake_apply):
            out = jobs.run(
                "sync.apply",
                {"provider": "fubon", "symbols": ["2330"], "importDividends": False},
            )

        self.assertNotIn("removeSymbols", captured)
        self.assertEqual(captured["symbols"], ["2330"])
        # 只回同步結果，不把整份 snapshot 存進 job
        self.assertEqual(set(out), {"syncResult"})

    def test_plan_strips_raw_broker_positions(self) -> None:
        """`positions` 是券商回報的原始明細，前端沒用到 —— 不搬上雲端。"""
        import jobs
        from routers import providers

        plan = {
            "ok": True,
            "items": [],
            "actionable": [],
            "positions": [{"symbol": "2330", "shares": 1000}],
        }
        with mock.patch.object(providers, "sync_plan", lambda p: plan):
            out = jobs.run("sync.plan", {"provider": "fubon"})
        self.assertNotIn("positions", out)
        self.assertEqual(out["actionable"], [])

    def test_broker_error_becomes_a_failed_job(self) -> None:
        """`ok=false` 的計畫是失敗，不要當成「成功但你自己去看 error」。"""
        import jobs
        from routers import providers

        with mock.patch.object(
            providers, "sync_plan", lambda p: {"ok": False, "error": "尚未登入富邦"}
        ):
            with self.assertRaises(jobs.JobFailed) as ctx:
                jobs.run("sync.plan", {"provider": "fubon"})
        self.assertIn("尚未登入", str(ctx.exception))

    def test_http_exception_detail_becomes_the_message(self) -> None:
        """handler 平常用 status code + detail 表達錯誤；從佇列呼叫時沒有
        HTTP 那一層，detail 才是使用者要看的那一行。"""
        import jobs
        from fastapi import HTTPException
        from routers import providers

        def boom(provider: str) -> dict:
            raise HTTPException(status_code=404, detail="未知的券商")

        with mock.patch.object(providers, "sync_plan", boom):
            with self.assertRaises(jobs.JobFailed) as ctx:
                jobs.run("sync.plan", {"provider": "fubon"})
        self.assertEqual(str(ctx.exception), "未知的券商")

    def test_unknown_kind_fails(self) -> None:
        import jobs

        with self.assertRaises(jobs.JobFailed):
            jobs.run("place.order", {"provider": "fubon"})




class DescribeCloudErrorTest(unittest.TestCase):
    """設定頁看到的是一句中文，不是 requests 的例外字串。"""

    def test_network_errors_become_plain_sentences(self) -> None:
        import requests

        ssl = requests.exceptions.SSLError(
            "HTTPSConnectionPool(host='x.ts.net', port=443): Max retries exceeded with url: /api/agent/state "
            "(Caused by SSLError(SSLEOFError(8, '[SSL: UNEXPECTED_EOF_WHILE_READING] EOF occurred')))"
        )
        self.assertEqual(cloud_agent.describe_cloud_error(ssl), "與雲端的加密連線中斷，稍後會自動重試")
        self.assertEqual(cloud_agent.describe_cloud_error(ssl, retrying=False), "與雲端的加密連線中斷，請再試一次")
        self.assertEqual(
            cloud_agent.describe_cloud_error(requests.exceptions.ConnectTimeout("timed out")),
            "連線雲端逾時，稍後會自動重試",
        )
        self.assertEqual(
            cloud_agent.describe_cloud_error(requests.exceptions.ConnectionError("Failed to resolve 'x.ts.net' (getaddrinfo failed)")),
            "找不到雲端主機，請確認網路或 Tailscale 已連線",
        )
        self.assertEqual(
            cloud_agent.describe_cloud_error(requests.exceptions.ConnectionError("[WinError 10061] actively refused")),
            "雲端服務沒有回應，請確認雲端主機已開機",
        )
        self.assertEqual(
            cloud_agent.describe_cloud_error(requests.exceptions.ConnectionError("boom")),
            "連不上雲端，請確認網路或 Tailscale 已連線",
        )

    def test_own_messages_pass_through(self) -> None:
        msg = "雲端拒絕了 agent token，請確認 config.ini 與 AGENT_TOKEN_HASH"
        self.assertEqual(cloud_agent.describe_cloud_error(RuntimeError(msg)), msg)
        self.assertEqual(cloud_agent.describe_cloud_error(RuntimeError()), "RuntimeError")

    def test_mark_failed_stores_plain_sentence(self) -> None:
        import requests

        agent = CloudAgent()
        agent._mark_failed(requests.exceptions.SSLError("SSLEOFError(8, ...)"))
        self.assertEqual(agent.status()["lastError"], "與雲端的加密連線中斷，稍後會自動重試")
        agent._mark_ok()
        self.assertEqual(agent.status()["lastError"], "")

if __name__ == "__main__":
    unittest.main()
