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
from unittest import mock

import cloud_agent
import liabilities
import portfolio
import trades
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

    def test_envelope_carries_exactly_the_four_blocks(self) -> None:
        env = self.payload()["state"]["envelope"]
        self.assertEqual(set(env), {"fx", "fees", "connection", "refreshSeconds"})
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
        self._meta_path = cloud_agent.META_PATH
        portfolio.DATA_PATH = root / "portfolio.json"
        trades.DATA_PATH = root / "trades.jsonl"
        liabilities.DATA_PATH = root / "repayments.jsonl"
        cloud_agent.META_PATH = root / "cloud_meta.json"
        self.agent = CloudAgent()
        self.agent._base = "https://cloud.example"
        self.agent._token = "tok"

    def tearDown(self) -> None:
        portfolio.DATA_PATH = self._portfolio_path
        trades.DATA_PATH = self._trades_path
        liabilities.DATA_PATH = self._repay_path
        cloud_agent.META_PATH = self._meta_path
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

        meta = json.loads(cloud_agent.META_PATH.read_text(encoding="utf-8"))
        self.assertEqual(meta, {"version": 7})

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


if __name__ == "__main__":
    unittest.main()
