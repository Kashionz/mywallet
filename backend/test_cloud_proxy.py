"""本機寫入 proxy（cloud.enabled）單元測試。

不打真實雲端：mock requests；必要時 mock AGENT.pull_now / portfolio 路徑。
"""

from __future__ import annotations

import json
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

import cloud_agent
import main
import portfolio


class CloudMetaVersionTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self._meta = cloud_agent.META_PATH
        self._pf = portfolio.DATA_PATH
        cloud_agent.META_PATH = root / "cloud_meta.json"
        # main 用 from cloud_agent import META_PATH 綁的是 import 當下的物件
        main.META_PATH = cloud_agent.META_PATH
        portfolio.DATA_PATH = root / "portfolio.json"

    def tearDown(self) -> None:
        cloud_agent.META_PATH = self._meta
        main.META_PATH = self._meta
        portfolio.DATA_PATH = self._pf
        self._tmp.cleanup()

    def test_meta_version_none_when_missing(self) -> None:
        self.assertIsNone(main._cloud_meta_version())

    def test_meta_version_reads_file(self) -> None:
        cloud_agent.META_PATH.write_text(
            json.dumps({"version": 42}), encoding="utf-8"
        )
        self.assertEqual(main._cloud_meta_version(), 42)

    def test_write_version_falls_back_to_portfolio(self) -> None:
        portfolio.save(
            {
                "version": 7,
                "stocks": [],
                "cash": [],
                "targets": {"stock": 0, "cash": 0},
            }
        )
        self.assertEqual(main._cloud_write_version(), 7)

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
        self.assertEqual(main._cloud_write_version(), 99)

    def test_resolve_prefers_body_version(self) -> None:
        cloud_agent.META_PATH.write_text(
            json.dumps({"version": 99}), encoding="utf-8"
        )
        self.assertEqual(main._resolve_write_version({"version": 12}), 12)

    def test_resolve_falls_back_when_body_missing_or_invalid(self) -> None:
        cloud_agent.META_PATH.write_text(
            json.dumps({"version": 99}), encoding="utf-8"
        )
        self.assertEqual(main._resolve_write_version(None), 99)
        self.assertEqual(main._resolve_write_version({}), 99)
        self.assertEqual(main._resolve_write_version({"version": "x"}), 99)


class CloudWriteHttpTest(unittest.TestCase):
    def setUp(self) -> None:
        self._cfg = main.CFG

        class Ready:
            cloud_ready = True
            cloud_base_url = "https://cloud.example"
            cloud_agent_token = "tok"
            cloud_enabled = True

        main.CFG = Ready()  # type: ignore[assignment]

    def tearDown(self) -> None:
        main.CFG = self._cfg

    def test_maps_409_to_http_exception_with_chinese_detail(self) -> None:
        resp = mock.Mock()
        resp.status_code = 409
        resp.ok = False
        resp.content = b'{"detail":"conflict"}'
        resp.json.return_value = {"detail": "資料已被另一台裝置更新，請重新整理"}
        resp.text = "conflict"

        with mock.patch("requests.post", return_value=resp):
            with self.assertRaises(main.HTTPException) as ctx:
                main._cloud_write("/api/stocks", "POST", {"version": 1})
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
            with self.assertRaises(main.HTTPException) as ctx:
                main._cloud_write("/api/trades", "POST", {})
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
            out = main._cloud_write("/api/targets", "POST", {"version": 2, "stock": 80})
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
            main._cloud_write("/api/stocks/stk-1", "DELETE", {"version": 1})
        self.assertEqual(delete.call_args.kwargs["json"], {"version": 1})


class SnapshotVersionInjectTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self._meta = cloud_agent.META_PATH
        self._pf = portfolio.DATA_PATH
        cloud_agent.META_PATH = root / "cloud_meta.json"
        main.META_PATH = cloud_agent.META_PATH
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
        main.META_PATH = self._meta
        portfolio.DATA_PATH = self._pf
        self._tmp.cleanup()

    def test_snapshot_includes_version_from_meta(self) -> None:
        with mock.patch.object(main.HUB, "quotes", return_value={}):
            with mock.patch.object(
                main.HUB,
                "status",
                return_value={
                    "activeProvider": None,
                    "provider": "auto",
                    "providers": {},
                    "logged_in": False,
                    "message": "",
                },
            ):
                with mock.patch.object(main.AGENT, "offer"):
                    with mock.patch.object(main.history, "record", return_value=None):
                        with mock.patch.object(
                            main,
                            "_rates",
                            return_value={
                                "rates": {"TWD": 1.0},
                                "source": "fallback",
                                "updatedAt": 0,
                            },
                        ):
                            snap = main._snapshot()
        self.assertEqual(snap["version"], 55)


class ProxyEndpointTest(unittest.TestCase):
    """handlers 在 cloud_ready 時走 _cloud_write，不碰本地 mutate。"""

    def setUp(self) -> None:
        self._cfg = main.CFG

        class Ready:
            cloud_ready = True
            cloud_base_url = "https://cloud.example"
            cloud_agent_token = "tok"
            cloud_enabled = True
            fee_discount = 0.6
            min_fee = 20.0

        main.CFG = Ready()  # type: ignore[assignment]

    def tearDown(self) -> None:
        main.CFG = self._cfg

    def test_create_stock_proxies_and_refreshes(self) -> None:
        cloud_body = {"version": 2, "stocks": [{"symbol": "2330"}]}
        with mock.patch.object(main, "_cloud_write_version", return_value=1):
            with mock.patch.object(main, "_cloud_write", return_value=cloud_body) as write:
                with mock.patch.object(main, "_snapshot_after_cloud", return_value={"version": 2}) as after:
                    with mock.patch.object(main.HUB, "clear_cache"):
                        out = main.create_stock(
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
        with mock.patch.object(main, "_cloud_write_version", return_value=1):
            with mock.patch.object(main, "_cloud_write", return_value=cloud_body) as write:
                with mock.patch.object(
                    main, "_snapshot_after_cloud", return_value={"version": 11}
                ):
                    with mock.patch.object(main.HUB, "clear_cache"):
                        main.create_stock(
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
        with mock.patch.object(main, "_cloud_write_version", return_value=2):
            with mock.patch.object(main, "_cloud_write", return_value=cloud_body):
                with mock.patch.object(
                    main, "_snapshot_after_cloud", return_value={"version": 3, "stocks": []}
                ):
                    with mock.patch.object(main.HUB, "clear_cache"):
                        out = main.create_trade(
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
        with mock.patch.object(main, "_cloud_write_version", return_value=4):
            with mock.patch.object(main, "_cloud_write", return_value={"version": 5}) as write:
                with mock.patch.object(main, "_snapshot_after_cloud", return_value={"version": 5}):
                    with mock.patch.object(main.HUB, "clear_cache"):
                        main.delete_stock("stk-x")
        path, method, body = write.call_args[0]
        self.assertEqual(path, "/api/stocks/stk-x")
        self.assertEqual(method, "DELETE")
        self.assertEqual(body, {"version": 4})

    def test_delete_stock_prefers_body_version(self) -> None:
        with mock.patch.object(main, "_cloud_write_version", return_value=4):
            with mock.patch.object(main, "_cloud_write", return_value={"version": 8}) as write:
                with mock.patch.object(main, "_snapshot_after_cloud", return_value={"version": 8}):
                    with mock.patch.object(main.HUB, "clear_cache"):
                        main.delete_stock("stk-x", {"version": 7})
        self.assertEqual(write.call_args[0][2], {"version": 7})


class CloudOffRegressionTest(unittest.TestCase):
    """cloud_ready=false 時必須走本地路徑，絕不打 _cloud_write。"""

    def setUp(self) -> None:
        self._cfg = main.CFG
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self._meta = cloud_agent.META_PATH
        self._pf = portfolio.DATA_PATH
        cloud_agent.META_PATH = root / "cloud_meta.json"
        main.META_PATH = cloud_agent.META_PATH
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
            fee_discount = 0.6
            min_fee = 20.0

        main.CFG = Off()  # type: ignore[assignment]

    def tearDown(self) -> None:
        main.CFG = self._cfg
        cloud_agent.META_PATH = self._meta
        main.META_PATH = self._meta
        portfolio.DATA_PATH = self._pf
        self._tmp.cleanup()

    def test_create_stock_does_not_call_cloud_write(self) -> None:
        with mock.patch.object(main, "_cloud_write") as write:
            with mock.patch.object(
                main,
                "_snapshot",
                return_value={"version": 1, "stocks": [{"symbol": "2330"}]},
            ):
                out = main.create_stock(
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
        main.META_PATH = cloud_agent.META_PATH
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
        main.META_PATH = self._meta
        portfolio.DATA_PATH = self._pf
        self._tmp.cleanup()

    def test_pull_success_skips_snapshot_fallback(self) -> None:
        with mock.patch.object(main.AGENT, "pull_now") as pull:
            with mock.patch.object(main, "_apply_cache_from_cloud_snapshot") as apply:
                main._refresh_cache_after_cloud_write(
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
        with mock.patch.object(main.AGENT, "pull_now", side_effect=RuntimeError("down")):
            main._refresh_cache_after_cloud_write(snap)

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
        with mock.patch.object(main.AGENT, "pull_now", side_effect=RuntimeError("down")):
            with self.assertRaises(main.HTTPException) as ctx:
                main._refresh_cache_after_cloud_write({"ok": True, "version": 99})
        self.assertEqual(ctx.exception.status_code, 502)
        # 不得只推進 version
        self.assertEqual(portfolio.load()["version"], 1)
        self.assertEqual(portfolio.load()["stocks"][0]["symbol"], "0050")
        meta = json.loads(cloud_agent.META_PATH.read_text(encoding="utf-8"))
        self.assertEqual(meta["version"], 1)


class SyncApplyCloudTest(unittest.TestCase):
    def setUp(self) -> None:
        self._cfg = main.CFG
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self._meta = cloud_agent.META_PATH
        self._pf = portfolio.DATA_PATH
        cloud_agent.META_PATH = root / "cloud_meta.json"
        main.META_PATH = cloud_agent.META_PATH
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

        main.CFG = Ready()  # type: ignore[assignment]

    def tearDown(self) -> None:
        main.CFG = self._cfg
        cloud_agent.META_PATH = self._meta
        main.META_PATH = self._meta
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
                        {"id": "lot-1", "shares": 1000, "cost": 500, "broker": "fubon", "note": "券商同步"}
                    ],
                }
            ],
            "cash": [],
            "rebalance": {"targets": {"stock": 0, "cash": 0}},
        }

        with mock.patch.object(main, "_ensure_account_login", return_value=True):
            with mock.patch.object(main, "account_client", return_value=client):
                with mock.patch.object(main, "_cloud_write", return_value=cloud_snap) as write:
                    with mock.patch.object(main.AGENT, "pull_now") as pull:
                        with mock.patch.object(main.HUB, "clear_cache"):
                            with mock.patch.object(
                                main,
                                "_snapshot",
                                return_value={"version": 4, "syncResult": None},
                            ):
                                out = main.sync_apply(
                                    "fubon",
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

        with mock.patch.object(main, "_ensure_account_login", return_value=True):
            with mock.patch.object(main, "account_client", return_value=client):
                with mock.patch.object(
                    main,
                    "_cloud_write",
                    side_effect=main.HTTPException(status_code=409, detail="衝突"),
                ):
                    with self.assertRaises(main.HTTPException) as ctx:
                        main.sync_apply("fubon", {"symbols": ["2330"]})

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
        self._cfg = main.CFG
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
        main.CFG = dataclasses.replace(main.CFG, cloud_enabled=False)

        self._patches = [
            mock.patch.object(main.HUB, "quotes", return_value={}),
            mock.patch.object(
                main,
                "_rates",
                return_value={
                    "rates": {"TWD": 1.0, "JPY": 0.21},
                    "source": "fallback",
                    "updatedAt": 0,
                },
            ),
            mock.patch.object(
                main.HUB,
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
        main.CFG = self._cfg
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
        snap = main.create_liability(self._card())
        self.assertEqual(len(snap["liabilities"]), 1)
        row = snap["liabilities"][0]
        self.assertTrue(row["due"]["tracked"])
        self.assertEqual(snap["totals"]["liabilities"], 8000.0)
        self.assertEqual(snap["totals"]["netWorth"], snap["totals"]["total"] - 8000.0)

    def test_create_liability_rejects_blank_name(self) -> None:
        with self.assertRaises(main.HTTPException) as ctx:
            main.create_liability(self._card(institution="  "))
        self.assertEqual(ctx.exception.status_code, 400)

    def test_create_liability_rejects_currency_mismatch(self) -> None:
        with self.assertRaises(main.HTTPException) as ctx:
            main.create_liability(self._card(cashId="c2"))
        self.assertEqual(ctx.exception.status_code, 400)

    def test_update_unknown_liability_is_404(self) -> None:
        with self.assertRaises(main.HTTPException) as ctx:
            main.update_liability("lia-nope", self._card())
        self.assertEqual(ctx.exception.status_code, 404)

    def test_repayment_moves_cash_and_balance(self) -> None:
        snap = main.create_liability(self._card())
        lid = snap["liabilities"][0]["id"]

        preview = main.preview_repayment({"liabilityId": lid, "cashId": "c1", "amount": 3000})
        self.assertEqual(preview["balanceAfter"], 5000.0)
        self.assertEqual(preview["warning"], "")

        snap = main.create_repayment(
            {"liabilityId": lid, "cashId": "c1", "amount": 3000, "date": "2026-08-15"}
        )
        self.assertEqual(snap["repaymentResult"]["repayment"]["principal"], 3000.0)
        self.assertEqual(snap["liabilities"][0]["balance"], 5000.0)
        cash = {c["id"]: c for c in snap["cash"]}
        self.assertEqual(cash["c1"]["amount"], 47000.0)
        self.assertEqual(main.list_repayments()["summary"]["count"], 1)

    def test_repayment_over_balance_is_400(self) -> None:
        lid = main.create_liability(self._card())["liabilities"][0]["id"]
        with self.assertRaises(main.HTTPException) as ctx:
            main.create_repayment({"liabilityId": lid, "cashId": "c1", "amount": 9000})
        self.assertEqual(ctx.exception.status_code, 400)

    def test_delete_repayment_restores_nothing(self) -> None:
        lid = main.create_liability(self._card())["liabilities"][0]["id"]
        snap = main.create_repayment(
            {"liabilityId": lid, "cashId": "c1", "amount": 3000, "date": "2026-08-15"}
        )
        rid = snap["repaymentResult"]["repayment"]["id"]
        main.remove_repayment(rid)
        data = portfolio.load()
        self.assertEqual(data["cash"][0]["amount"], 47000.0)
        self.assertEqual(data["liabilities"][0]["balance"], 5000.0)

    def test_delete_liability_keeps_repayments(self) -> None:
        lid = main.create_liability(self._card())["liabilities"][0]["id"]
        main.create_repayment(
            {"liabilityId": lid, "cashId": "c1", "amount": 3000, "date": "2026-08-15"}
        )
        snap = main.delete_liability(lid)
        self.assertEqual(snap["liabilities"], [])
        self.assertEqual(main.list_repayments()["summary"]["count"], 1)

    def test_paid_liability_is_not_pending(self) -> None:
        lid = main.create_liability(self._card())["liabilities"][0]["id"]
        snap = main.create_repayment(
            {"liabilityId": lid, "cashId": "c1", "amount": 8000, "date": date.today().isoformat()}
        )
        due = snap["liabilities"][0]["due"]
        self.assertFalse(due["pending"])


if __name__ == "__main__":
    unittest.main()
