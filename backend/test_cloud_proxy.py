"""本機寫入 proxy（cloud.enabled）單元測試。

不打真實雲端：mock requests；必要時 mock AGENT.pull_now / portfolio 路徑。

端點函式住在 `routers/`，共用的設定與雲端 helper 住在 `runtime.py`。
**patch 一律打在 `runtime` 上** —— router 是用 `runtime.xxx()` 屬性存取呼叫的，
所以一個 patch 對所有 router 同時生效（見 `runtime.py` 開頭的說明）。

直接呼叫端點函式而不發 HTTP 請求：走的是完全同一份程式碼，只是省掉路由層。
"""

from __future__ import annotations

import json
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

from fastapi import HTTPException

import cloud_agent
import fees
import portfolio
import runtime
from routers import cash as cash_api
from routers import debt as debt_api
from routers import ledger as ledger_api
from routers import providers as providers_api
from routers import stocks as stocks_api



class CloudMetaVersionTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self._meta = cloud_agent.META_PATH
        self._pf = portfolio.DATA_PATH
        cloud_agent.META_PATH = root / "cloud_meta.json"
        # runtime 用 from cloud_agent import META_PATH 綁的是 import 當下的物件
        runtime.META_PATH = cloud_agent.META_PATH
        portfolio.DATA_PATH = root / "portfolio.json"

    def tearDown(self) -> None:
        cloud_agent.META_PATH = self._meta
        runtime.META_PATH = self._meta
        portfolio.DATA_PATH = self._pf
        self._tmp.cleanup()

    def test_meta_version_none_when_missing(self) -> None:
        self.assertIsNone(runtime.cloud_meta_version())

    def test_meta_version_reads_file(self) -> None:
        cloud_agent.META_PATH.write_text(
            json.dumps({"version": 42}), encoding="utf-8"
        )
        self.assertEqual(runtime.cloud_meta_version(), 42)

    def test_write_version_falls_back_to_portfolio(self) -> None:
        portfolio.save(
            {
                "version": 7,
                "stocks": [],
                "cash": [],
                "targets": {"stock": 0, "cash": 0},
            }
        )
        self.assertEqual(runtime.cloud_write_version(), 7)

    def test_write_version_prefers_meta(self) -> None:
        portfolio.save(
            {
                "version": 7,
                "stocks": [],
                "cash": [],
                "targets": {"stock": 0, "cash": 0},
            }
        )
        cloud_agent.META_PATH.write_text(
            json.dumps({"version": 99}), encoding="utf-8"
        )
        self.assertEqual(runtime.cloud_write_version(), 99)

    def test_resolve_prefers_body_version(self) -> None:
        cloud_agent.META_PATH.write_text(
            json.dumps({"version": 99}), encoding="utf-8"
        )
        self.assertEqual(runtime.resolve_write_version({"version": 12}), 12)

    def test_resolve_falls_back_when_body_missing_or_invalid(self) -> None:
        cloud_agent.META_PATH.write_text(
            json.dumps({"version": 99}), encoding="utf-8"
        )
        self.assertEqual(runtime.resolve_write_version(None), 99)
        self.assertEqual(runtime.resolve_write_version({}), 99)
        self.assertEqual(runtime.resolve_write_version({"version": "x"}), 99)


class CloudWriteHttpTest(unittest.TestCase):
    def setUp(self) -> None:
        self._cfg = runtime.CFG

        class Ready:
            cloud_ready = True
            cloud_base_url = "https://cloud.example"
            cloud_agent_token = "tok"
            cloud_enabled = True

        runtime.CFG = Ready()  # type: ignore[assignment]

    def tearDown(self) -> None:
        runtime.CFG = self._cfg

    def test_maps_409_to_http_exception_with_chinese_detail(self) -> None:
        resp = mock.Mock()
        resp.status_code = 409
        resp.ok = False
        resp.content = b'{"detail":"conflict"}'
        resp.json.return_value = {"detail": "資料已被另一台裝置更新，請重新整理"}
        resp.text = "conflict"

        with mock.patch("requests.post", return_value=resp):
            with self.assertRaises(HTTPException) as ctx:
                runtime.cloud_write("/api/stocks", "POST", {"version": 1})
        self.assertEqual(ctx.exception.status_code, 409)
        self.assertIn("另一台", ctx.exception.detail)

    def test_maps_400(self) -> None:
        resp = mock.Mock()
        resp.status_code = 400
        resp.ok = False
        resp.content = b'{"detail":"missing version"}'
        resp.json.return_value = {"detail": "缺少 version，請重新整理後再送"}
        resp.text = ""

        with mock.patch("requests.post", return_value=resp):
            with self.assertRaises(HTTPException) as ctx:
                runtime.cloud_write("/api/trades", "POST", {})
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertIn("version", ctx.exception.detail)

    def test_success_returns_json_body(self) -> None:
        resp = mock.Mock()
        resp.status_code = 200
        resp.ok = True
        resp.content = b'{"version": 3, "stocks": []}'
        resp.json.return_value = {"version": 3, "stocks": []}
        resp.text = ""

        with mock.patch("requests.post", return_value=resp) as post:
            out = runtime.cloud_write("/api/targets", "POST", {"version": 2, "stock": 80})
        self.assertEqual(out["version"], 3)
        args, kwargs = post.call_args
        self.assertTrue(args[0].endswith("/api/targets"))
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer tok")
        self.assertEqual(kwargs["json"]["version"], 2)

    def test_delete_sends_json_body(self) -> None:
        resp = mock.Mock()
        resp.status_code = 200
        resp.ok = True
        resp.content = b'{"version": 2}'
        resp.json.return_value = {"version": 2}
        resp.text = ""

        with mock.patch("requests.delete", return_value=resp) as delete:
            runtime.cloud_write("/api/stocks/stk-1", "DELETE", {"version": 1})
        self.assertEqual(delete.call_args.kwargs["json"], {"version": 1})


class ProxyHelperTest(unittest.TestCase):
    """`proxy_write` / `proxy_ledger_delete` —— 五組 CRUD 共用的那兩個分支。

    這兩支是重構時把重複的 if/else 抽出來的，所以它們自己要有測試：
    壞掉的話**每一個**寫入端點都會一起壞。
    """

    class Ready:
        cloud_ready = True
        cloud_base_url = "https://cloud.example"
        cloud_agent_token = "tok"
        cloud_enabled = True

    class Off:
        cloud_ready = False
        cloud_enabled = False
        cloud_base_url = ""
        cloud_agent_token = ""

    def setUp(self) -> None:
        self._cfg = runtime.CFG
        runtime.CFG = self.Ready()  # type: ignore[assignment]

    def tearDown(self) -> None:
        runtime.CFG = self._cfg

    # ── 未啟用雲端就完全不動作 ────────────────────────────────────────

    def test_returns_none_when_cloud_off_so_caller_falls_back_to_local(self) -> None:
        runtime.CFG = self.Off()  # type: ignore[assignment]
        with mock.patch.object(runtime, "cloud_write") as write:
            self.assertIsNone(runtime.proxy_write("/api/cash", "POST", {"amount": 1}))
            self.assertIsNone(
                runtime.proxy_ledger_delete("/api/trades/t1", "t1", lambda: None)
            )
        write.assert_not_called()

    # ── proxy_write ───────────────────────────────────────────────────

    def test_version_only_sends_just_the_version(self) -> None:
        """DELETE 不該把整個 body 轉送過去 —— 只有樂觀鎖那一個欄位。"""
        with mock.patch.object(runtime, "cloud_write_version", return_value=4):
            with mock.patch.object(runtime, "cloud_write", return_value={}) as write:
                with mock.patch.object(runtime, "snapshot_after_cloud", return_value={}):
                    runtime.proxy_write(
                        "/api/cash/c1", "DELETE", {"institution": "不該送出"}, version_only=True
                    )
        self.assertEqual(write.call_args[0][2], {"version": 4})

    def test_result_key_is_carried_onto_the_snapshot(self) -> None:
        """tradeResult 之類的欄位在雲端回應上，但要掛回本機重算的 snapshot。"""
        cloud_res = {"version": 2, "tradeResult": {"lotClosed": True}}
        with mock.patch.object(runtime, "cloud_write_version", return_value=1):
            with mock.patch.object(runtime, "cloud_write", return_value=cloud_res):
                with mock.patch.object(
                    runtime, "snapshot_after_cloud", return_value={"version": 2}
                ):
                    snap = runtime.proxy_write(
                        "/api/trades", "POST", {}, result_key="tradeResult"
                    )
        self.assertEqual(snap["tradeResult"], {"lotClosed": True})

    def test_missing_result_key_does_not_add_a_none(self) -> None:
        """雲端沒回那個鍵時不要塞一個 None 上去，前端會把它當成「有結果」。"""
        with mock.patch.object(runtime, "cloud_write_version", return_value=1):
            with mock.patch.object(runtime, "cloud_write", return_value={"version": 2}):
                with mock.patch.object(
                    runtime, "snapshot_after_cloud", return_value={"version": 2}
                ):
                    snap = runtime.proxy_write(
                        "/api/trades", "POST", {}, result_key="tradeResult"
                    )
        self.assertNotIn("tradeResult", snap)

    def test_clear_quotes_runs_before_the_snapshot_is_rebuilt(self) -> None:
        """新代碼要重抓報價與名稱 —— 清在 snapshot 之後就等於沒清。"""
        order: list[str] = []
        with mock.patch.object(runtime, "cloud_write_version", return_value=1):
            with mock.patch.object(runtime, "cloud_write", return_value={"version": 2}):
                with mock.patch.object(
                    runtime.HUB, "clear_cache", side_effect=lambda: order.append("clear")
                ):
                    with mock.patch.object(
                        runtime,
                        "snapshot_after_cloud",
                        side_effect=lambda _res: order.append("snapshot") or {},
                    ):
                        runtime.proxy_write("/api/stocks", "POST", {}, clear_quotes=True)
        self.assertEqual(order, ["clear", "snapshot"])

    def test_conflict_propagates_and_nothing_local_is_touched(self) -> None:
        with mock.patch.object(runtime, "cloud_write_version", return_value=1):
            with mock.patch.object(
                runtime,
                "cloud_write",
                side_effect=HTTPException(status_code=409, detail="衝突"),
            ):
                with mock.patch.object(runtime, "snapshot_after_cloud") as after:
                    with self.assertRaises(HTTPException) as ctx:
                        runtime.proxy_write("/api/cash", "POST", {})
        self.assertEqual(ctx.exception.status_code, 409)
        after.assert_not_called()

    # ── proxy_ledger_delete ───────────────────────────────────────────

    def test_ledger_delete_pulls_and_does_not_touch_local_on_success(self) -> None:
        """pull 成功時本機那一列由 pull 覆寫，不該再自己刪一次。"""
        local = mock.Mock()
        with mock.patch.object(runtime, "cloud_write", return_value={"ok": True}):
            with mock.patch.object(runtime.AGENT, "pull_now") as pull:
                out = runtime.proxy_ledger_delete("/api/trades/t1", "t1", local)
        pull.assert_called_once()
        local.assert_not_called()
        self.assertEqual(out, {"ok": True})

    def test_ledger_delete_falls_back_to_local_row_when_pull_fails(self) -> None:
        """**這條降級是安全的**：DELETE 不 bump version、不改持倉，
        所以只刪本機那一列不會讓兩邊的持倉分岔。"""
        local = mock.Mock()
        with mock.patch.object(runtime, "cloud_write", return_value={}):
            with mock.patch.object(
                runtime.AGENT, "pull_now", side_effect=RuntimeError("斷線")
            ):
                out = runtime.proxy_ledger_delete("/api/trades/t1", "t1", local)
        local.assert_called_once()
        self.assertEqual(out, {"ok": True, "removed": "t1"})

    def test_ledger_delete_survives_local_row_already_gone(self) -> None:
        with mock.patch.object(runtime, "cloud_write", return_value={}):
            with mock.patch.object(
                runtime.AGENT, "pull_now", side_effect=RuntimeError("斷線")
            ):
                out = runtime.proxy_ledger_delete(
                    "/api/trades/t1", "t1", mock.Mock(side_effect=ValueError("找不到"))
                )
        self.assertEqual(out, {"ok": True, "removed": "t1"})


class SnapshotVersionInjectTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self._meta = cloud_agent.META_PATH
        self._pf = portfolio.DATA_PATH
        cloud_agent.META_PATH = root / "cloud_meta.json"
        runtime.META_PATH = cloud_agent.META_PATH
        portfolio.DATA_PATH = root / "portfolio.json"
        portfolio.save(
            {
                "version": 1,
                "stocks": [],
                "cash": [],
                "targets": {"stock": 0, "cash": 0},
            }
        )
        cloud_agent.META_PATH.write_text(
            json.dumps({"version": 55}), encoding="utf-8"
        )

    def tearDown(self) -> None:
        cloud_agent.META_PATH = self._meta
        runtime.META_PATH = self._meta
        portfolio.DATA_PATH = self._pf
        self._tmp.cleanup()

    def test_snapshot_includes_version_from_meta(self) -> None:
        with mock.patch.object(runtime.HUB, "quotes", return_value={}):
            with mock.patch.object(
                runtime.HUB,
                "status",
                return_value={
                    "activeProvider": None,
                    "provider": "auto",
                    "providers": {},
                    "logged_in": False,
                    "message": "",
                },
            ):
                with mock.patch.object(runtime.AGENT, "offer"):
                    with mock.patch.object(runtime.history, "record", return_value=None):
                        with mock.patch.object(
                            runtime,
                            "rates",
                            return_value={
                                "rates": {"TWD": 1.0},
                                "source": "fallback",
                                "updatedAt": 0,
                            },
                        ):
                            snap = runtime.snapshot()
        self.assertEqual(snap["version"], 55)


class ProxyEndpointTest(unittest.TestCase):
    """handlers 在 cloud_ready 時走 runtime.cloud_write，不碰本地 mutate。"""

    def setUp(self) -> None:
        self._cfg = runtime.CFG

        class Ready:
            cloud_ready = True
            cloud_base_url = "https://cloud.example"
            cloud_agent_token = "tok"
            cloud_enabled = True
            fee_table = fees.table({"twDiscount": 0.6, "twMinFee": 20})

        runtime.CFG = Ready()  # type: ignore[assignment]

    def tearDown(self) -> None:
        runtime.CFG = self._cfg

    def test_create_stock_proxies_and_refreshes(self) -> None:
        cloud_body = {"version": 2, "stocks": [{"symbol": "2330"}]}
        with mock.patch.object(runtime, "cloud_write_version", return_value=1):
            with mock.patch.object(runtime, "cloud_write", return_value=cloud_body) as write:
                with mock.patch.object(runtime, "snapshot_after_cloud", return_value={"version": 2}) as after:
                    with mock.patch.object(runtime.HUB, "clear_cache"):
                        out = stocks_api.create_stock(
                            {
                                "symbol": "2330",
                                "name": "台積電",
                                "lots": [{"shares": 1000, "cost": 500}],
                            }
                        )
        self.assertEqual(out["version"], 2)
        write.assert_called_once()
        path, method, body = write.call_args[0]
        self.assertEqual(path, "/api/stocks")
        self.assertEqual(method, "POST")
        self.assertEqual(body["version"], 1)
        self.assertEqual(body["symbol"], "2330")
        after.assert_called_once_with(cloud_body)

    def test_create_stock_prefers_body_version_over_local(self) -> None:
        """UI snap.version 必須原樣送出，不可被本機 meta 覆寫。"""
        cloud_body = {"version": 11, "stocks": []}
        with mock.patch.object(runtime, "cloud_write_version", return_value=1):
            with mock.patch.object(runtime, "cloud_write", return_value=cloud_body) as write:
                with mock.patch.object(
                    runtime, "snapshot_after_cloud", return_value={"version": 11}
                ):
                    with mock.patch.object(runtime.HUB, "clear_cache"):
                        stocks_api.create_stock(
                            {
                                "symbol": "2330",
                                "name": "台積電",
                                "lots": [{"shares": 1000, "cost": 500}],
                                "version": 10,
                            }
                        )
        body = write.call_args[0][2]
        self.assertEqual(body["version"], 10)

    def test_create_trade_proxies_and_keeps_trade_result(self) -> None:
        cloud_body = {
            "version": 3,
            "tradeResult": {"trade": {"id": "trd-1"}, "lotClosed": False},
        }
        with mock.patch.object(runtime, "cloud_write_version", return_value=2):
            with mock.patch.object(runtime, "cloud_write", return_value=cloud_body):
                with mock.patch.object(
                    runtime, "snapshot_after_cloud", return_value={"version": 3, "stocks": []}
                ):
                    with mock.patch.object(runtime.HUB, "clear_cache"):
                        out = ledger_api.create_trade(
                            {
                                "side": "buy",
                                "symbol": "2330",
                                "shares": 1000,
                                "price": 500,
                                "date": "2026-08-01",
                            }
                        )
        self.assertEqual(out["version"], 3)
        self.assertEqual(out["tradeResult"]["trade"]["id"], "trd-1")

    def test_delete_stock_sends_version_body(self) -> None:
        with mock.patch.object(runtime, "cloud_write_version", return_value=4):
            with mock.patch.object(runtime, "cloud_write", return_value={"version": 5}) as write:
                with mock.patch.object(runtime, "snapshot_after_cloud", return_value={"version": 5}):
                    with mock.patch.object(runtime.HUB, "clear_cache"):
                        stocks_api.delete_stock("stk-x")
        path, method, body = write.call_args[0]
        self.assertEqual(path, "/api/stocks/stk-x")
        self.assertEqual(method, "DELETE")
        self.assertEqual(body, {"version": 4})

    def test_delete_stock_prefers_body_version(self) -> None:
        with mock.patch.object(runtime, "cloud_write_version", return_value=4):
            with mock.patch.object(runtime, "cloud_write", return_value={"version": 8}) as write:
                with mock.patch.object(runtime, "snapshot_after_cloud", return_value={"version": 8}):
                    with mock.patch.object(runtime.HUB, "clear_cache"):
                        stocks_api.delete_stock("stk-x", {"version": 7})
        self.assertEqual(write.call_args[0][2], {"version": 7})


class CloudOffRegressionTest(unittest.TestCase):
    """cloud_ready=false 時必須走本地路徑，絕不打 _cloud_write。"""

    def setUp(self) -> None:
        self._cfg = runtime.CFG
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self._meta = cloud_agent.META_PATH
        self._pf = portfolio.DATA_PATH
        cloud_agent.META_PATH = root / "cloud_meta.json"
        runtime.META_PATH = cloud_agent.META_PATH
        portfolio.DATA_PATH = root / "portfolio.json"
        portfolio.save(
            {
                "version": 1,
                "stocks": [],
                "cash": [],
                "targets": {"stock": 0, "cash": 0},
            }
        )

        class Off:
            cloud_ready = False
            cloud_enabled = False
            cloud_base_url = ""
            cloud_agent_token = ""
            fee_table = fees.table({"twDiscount": 0.6, "twMinFee": 20})

        runtime.CFG = Off()  # type: ignore[assignment]

    def tearDown(self) -> None:
        runtime.CFG = self._cfg
        cloud_agent.META_PATH = self._meta
        runtime.META_PATH = self._meta
        portfolio.DATA_PATH = self._pf
        self._tmp.cleanup()

    def test_create_stock_does_not_call_cloud_write(self) -> None:
        with mock.patch.object(runtime, "cloud_write") as write:
            with mock.patch.object(
                runtime,
                "snapshot",
                return_value={"version": 1, "stocks": [{"symbol": "2330"}]},
            ):
                out = stocks_api.create_stock(
                    {
                        "symbol": "2330",
                        "name": "台積電",
                        "lots": [{"shares": 1000, "cost": 500, "broker": "fubon"}],
                    }
                )
        write.assert_not_called()
        self.assertEqual(out["stocks"][0]["symbol"], "2330")
        saved = portfolio.load()
        self.assertEqual(len(saved["stocks"]), 1)
        self.assertEqual(saved["stocks"][0]["symbol"], "2330")


class RefreshCacheTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self._meta = cloud_agent.META_PATH
        self._pf = portfolio.DATA_PATH
        cloud_agent.META_PATH = root / "cloud_meta.json"
        runtime.META_PATH = cloud_agent.META_PATH
        portfolio.DATA_PATH = root / "portfolio.json"
        portfolio.save(
            {
                "version": 1,
                "stocks": [
                    {
                        "id": "stk-old",
                        "symbol": "0050",
                        "name": "舊",
                        "market": "TSE",
                        "dividends": 0,
                        "lots": [{"id": "lot-old", "shares": 100, "cost": 10, "broker": "", "note": ""}],
                    }
                ],
                "cash": [],
                "targets": {"stock": 0, "cash": 0},
            }
        )
        cloud_agent.META_PATH.write_text(json.dumps({"version": 1}), encoding="utf-8")

    def tearDown(self) -> None:
        cloud_agent.META_PATH = self._meta
        runtime.META_PATH = self._meta
        portfolio.DATA_PATH = self._pf
        self._tmp.cleanup()

    def test_pull_success_skips_snapshot_fallback(self) -> None:
        with mock.patch.object(runtime.AGENT, "pull_now") as pull:
            with mock.patch.object(runtime, "apply_cache_from_cloud_snapshot") as apply:
                runtime.refresh_cache_after_cloud_write(
                    {"version": 9, "stocks": [{"symbol": "x", "lots": []}]}
                )
        pull.assert_called_once()
        apply.assert_not_called()

    def test_pull_fail_applies_holdings_and_version_together(self) -> None:
        snap = {
            "version": 8,
            "stocks": [
                {
                    "id": "stk-1",
                    "symbol": "2330",
                    "name": "台積電",
                    "market": "TSE",
                    "dividends": 12.5,
                    "lots": [
                        {
                            "id": "lot-1",
                            "shares": 1000,
                            "cost": 500,
                            "broker": "fubon",
                            "note": "",
                        }
                    ],
                }
            ],
            "cash": [
                {
                    "id": "cash-1",
                    "institution": "銀行",
                    "currency": "TWD",
                    "amount": 10000,
                    "note": "",
                }
            ],
            "rebalance": {"enabled": False, "targets": {"stock": 80, "cash": 20}},
        }
        with mock.patch.object(runtime.AGENT, "pull_now", side_effect=RuntimeError("down")):
            runtime.refresh_cache_after_cloud_write(snap)

        data = portfolio.load()
        self.assertEqual(data["version"], 8)
        self.assertEqual(len(data["stocks"]), 1)
        self.assertEqual(data["stocks"][0]["symbol"], "2330")
        self.assertEqual(data["stocks"][0]["lots"][0]["shares"], 1000)
        self.assertEqual(data["cash"][0]["amount"], 10000)
        self.assertEqual(data["targets"]["stock"], 80)
        meta = json.loads(cloud_agent.META_PATH.read_text(encoding="utf-8"))
        self.assertEqual(meta["version"], 8)

    def test_pull_fail_without_stocks_raises_502_and_keeps_old(self) -> None:
        with mock.patch.object(runtime.AGENT, "pull_now", side_effect=RuntimeError("down")):
            with self.assertRaises(HTTPException) as ctx:
                runtime.refresh_cache_after_cloud_write({"ok": True, "version": 99})
        self.assertEqual(ctx.exception.status_code, 502)
        # 不得只推進 version
        self.assertEqual(portfolio.load()["version"], 1)
        self.assertEqual(portfolio.load()["stocks"][0]["symbol"], "0050")
        meta = json.loads(cloud_agent.META_PATH.read_text(encoding="utf-8"))
        self.assertEqual(meta["version"], 1)


class SyncApplyCloudTest(unittest.TestCase):
    def setUp(self) -> None:
        self._cfg = runtime.CFG
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self._meta = cloud_agent.META_PATH
        self._pf = portfolio.DATA_PATH
        cloud_agent.META_PATH = root / "cloud_meta.json"
        runtime.META_PATH = cloud_agent.META_PATH
        portfolio.DATA_PATH = root / "portfolio.json"
        portfolio.save(
            {
                "version": 3,
                "stocks": [],
                "cash": [{"id": "c1", "institution": "銀", "currency": "TWD", "amount": 1, "note": ""}],
                "targets": {"stock": 0, "cash": 0},
            }
        )
        cloud_agent.META_PATH.write_text(json.dumps({"version": 3}), encoding="utf-8")

        class Ready:
            cloud_ready = True
            cloud_base_url = "https://cloud.example"
            cloud_agent_token = "tok"
            cloud_enabled = True

        runtime.CFG = Ready()  # type: ignore[assignment]

    def tearDown(self) -> None:
        runtime.CFG = self._cfg
        cloud_agent.META_PATH = self._meta
        runtime.META_PATH = self._meta
        portfolio.DATA_PATH = self._pf
        self._tmp.cleanup()

    def test_sync_apply_posts_post_apply_stocks_without_local_mutate_first(self) -> None:
        positions = [{"symbol": "2330", "name": "台積電", "shares": 1000, "avgCost": 500}]
        client = mock.Mock()
        client.positions.return_value = {"ok": True, "positions": positions}

        cloud_snap = {
            "version": 4,
            "stocks": [
                {
                    "id": "stk-1",
                    "symbol": "2330",
                    "name": "台積電",
                    "market": "TSE",
                    "dividends": 0,
                    "lots": [
                        {"id": "lot-1", "shares": 1000, "cost": 500, "broker": "sinopac", "note": "券商同步"}
                    ],
                }
            ],
            "cash": [],
            "rebalance": {"targets": {"stock": 0, "cash": 0}},
        }

        with mock.patch.object(runtime, "ensure_account_login", return_value=True):
            with mock.patch.object(runtime, "account_client", return_value=client):
                with mock.patch.object(runtime, "cloud_write", return_value=cloud_snap) as write:
                    with mock.patch.object(runtime.AGENT, "pull_now") as pull:
                        with mock.patch.object(runtime.HUB, "clear_cache"):
                            with mock.patch.object(
                                runtime,
                                "snapshot",
                                return_value={"version": 4, "syncResult": None},
                            ):
                                out = providers_api.sync_apply(
                                    "sinopac",
                                    {"symbols": ["2330"], "removeSymbols": []},
                                )

        write.assert_called_once()
        path, method, body = write.call_args[0]
        self.assertEqual(path, "/api/portfolio/apply")
        self.assertEqual(method, "POST")
        self.assertEqual(body["version"], 3)
        self.assertEqual(len(body["stocks"]), 1)
        self.assertEqual(body["stocks"][0]["symbol"], "2330")
        # 雲端成功前本地應仍是空 stocks（pull 才寫入）；pull 被呼叫
        pull.assert_called_once()
        self.assertIn("syncResult", out)

    def test_sync_apply_cloud_failure_leaves_local_unchanged(self) -> None:
        positions = [{"symbol": "2330", "name": "台積電", "shares": 1000, "avgCost": 500}]
        client = mock.Mock()
        client.positions.return_value = {"ok": True, "positions": positions}

        with mock.patch.object(runtime, "ensure_account_login", return_value=True):
            with mock.patch.object(runtime, "account_client", return_value=client):
                with mock.patch.object(
                    runtime,
                    "cloud_write",
                    side_effect=HTTPException(status_code=409, detail="衝突"),
                ):
                    with self.assertRaises(HTTPException) as ctx:
                        providers_api.sync_apply("sinopac", {"symbols": ["2330"]})

        self.assertEqual(ctx.exception.status_code, 409)
        # 記憶體套用不得寫檔：本地仍空
        data = portfolio.load()
        self.assertEqual(data["stocks"], [])
        self.assertEqual(data["version"], 3)


class LiabilityEndpointTest(unittest.TestCase):
    """負債／還款端點的本機（cloud.enabled=false）路徑。

    直接呼叫端點函式 —— 走的是跟 HTTP 請求完全同一份程式碼，只是省掉路由層。
    行情與匯率 mock 掉，`portfolio.compute()` 與 `attach_due()` 都是真的。
    """

    def setUp(self) -> None:
        import dataclasses

        import liabilities

        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self._pf, self._bk = portfolio.DATA_PATH, portfolio.BACKUP_DIR
        self._rp = liabilities.DATA_PATH
        self._cfg = runtime.CFG
        portfolio.DATA_PATH = root / "portfolio.json"
        portfolio.BACKUP_DIR = root / "backups"
        liabilities.DATA_PATH = root / "repayments.jsonl"
        portfolio.save(
            {
                "version": 1,
                "stocks": [],
                "cash": [
                    {"id": "c1", "institution": "台銀", "currency": "TWD", "amount": 50000.0},
                    {"id": "c2", "institution": "國泰", "currency": "JPY", "amount": 90000.0},
                ],
                "liabilities": [],
                "targets": {"stock": 70, "cash": 30},
            }
        )
        runtime.CFG = dataclasses.replace(runtime.CFG, cloud_enabled=False)

        self._patches = [
            mock.patch.object(runtime.HUB, "quotes", return_value={}),
            mock.patch.object(
                runtime,
                "rates",
                return_value={
                    "rates": {"TWD": 1.0, "JPY": 0.21},
                    "source": "fallback",
                    "updatedAt": 0,
                },
            ),
            mock.patch.object(
                runtime.HUB,
                "status",
                return_value={"activeProvider": None, "providers": []},
            ),
        ]
        for p in self._patches:
            p.start()

    def tearDown(self) -> None:
        import liabilities

        for p in self._patches:
            p.stop()
        runtime.CFG = self._cfg
        portfolio.DATA_PATH, portfolio.BACKUP_DIR = self._pf, self._bk
        liabilities.DATA_PATH = self._rp
        self._tmp.cleanup()

    def _card(self, **over):
        body = {
            "kind": "card",
            "institution": "測試卡",
            "currency": "TWD",
            "balance": 8000,
            "dueDay": 15,
            "cashId": "c1",
        }
        body.update(over)
        return body

    def test_create_liability_returns_snapshot_with_due(self) -> None:
        snap = debt_api.create_liability(self._card())
        self.assertEqual(len(snap["liabilities"]), 1)
        row = snap["liabilities"][0]
        self.assertTrue(row["due"]["tracked"])
        self.assertEqual(snap["totals"]["liabilities"], 8000.0)
        self.assertEqual(snap["totals"]["netWorth"], snap["totals"]["total"] - 8000.0)

    def test_create_liability_rejects_blank_name(self) -> None:
        with self.assertRaises(HTTPException) as ctx:
            debt_api.create_liability(self._card(institution="  "))
        self.assertEqual(ctx.exception.status_code, 400)

    def test_create_liability_rejects_currency_mismatch(self) -> None:
        with self.assertRaises(HTTPException) as ctx:
            debt_api.create_liability(self._card(cashId="c2"))
        self.assertEqual(ctx.exception.status_code, 400)

    def test_update_unknown_liability_is_404(self) -> None:
        with self.assertRaises(HTTPException) as ctx:
            debt_api.update_liability("lia-nope", self._card())
        self.assertEqual(ctx.exception.status_code, 404)

    def test_repayment_moves_cash_and_balance(self) -> None:
        snap = debt_api.create_liability(self._card())
        lid = snap["liabilities"][0]["id"]

        preview = debt_api.preview_repayment({"liabilityId": lid, "cashId": "c1", "amount": 3000})
        self.assertEqual(preview["balanceAfter"], 5000.0)
        self.assertEqual(preview["warning"], "")

        snap = debt_api.create_repayment(
            {"liabilityId": lid, "cashId": "c1", "amount": 3000, "date": "2026-08-15"}
        )
        self.assertEqual(snap["repaymentResult"]["repayment"]["principal"], 3000.0)
        self.assertEqual(snap["liabilities"][0]["balance"], 5000.0)
        cash = {c["id"]: c for c in snap["cash"]}
        self.assertEqual(cash["c1"]["amount"], 47000.0)
        self.assertEqual(debt_api.list_repayments()["summary"]["count"], 1)

    def test_repayment_over_balance_is_400(self) -> None:
        lid = debt_api.create_liability(self._card())["liabilities"][0]["id"]
        with self.assertRaises(HTTPException) as ctx:
            debt_api.create_repayment({"liabilityId": lid, "cashId": "c1", "amount": 9000})
        self.assertEqual(ctx.exception.status_code, 400)

    def test_delete_repayment_restores_nothing(self) -> None:
        lid = debt_api.create_liability(self._card())["liabilities"][0]["id"]
        snap = debt_api.create_repayment(
            {"liabilityId": lid, "cashId": "c1", "amount": 3000, "date": "2026-08-15"}
        )
        rid = snap["repaymentResult"]["repayment"]["id"]
        debt_api.remove_repayment(rid)
        data = portfolio.load()
        self.assertEqual(data["cash"][0]["amount"], 47000.0)
        self.assertEqual(data["liabilities"][0]["balance"], 5000.0)

    def test_delete_liability_keeps_repayments(self) -> None:
        lid = debt_api.create_liability(self._card())["liabilities"][0]["id"]
        debt_api.create_repayment(
            {"liabilityId": lid, "cashId": "c1", "amount": 3000, "date": "2026-08-15"}
        )
        snap = debt_api.delete_liability(lid)
        self.assertEqual(snap["liabilities"], [])
        self.assertEqual(debt_api.list_repayments()["summary"]["count"], 1)

    def test_paid_liability_is_not_pending(self) -> None:
        lid = debt_api.create_liability(self._card())["liabilities"][0]["id"]
        snap = debt_api.create_repayment(
            {"liabilityId": lid, "cashId": "c1", "amount": 8000, "date": date.today().isoformat()}
        )
        due = snap["liabilities"][0]["due"]
        self.assertFalse(due["pending"])


if __name__ == "__main__":
    unittest.main()
