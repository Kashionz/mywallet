"""本機寫入 proxy（cloud.enabled）單元測試。

不打真實雲端：mock requests；必要時 mock AGENT.pull_now / portfolio 路徑。
"""

from __future__ import annotations

import json
import tempfile
import unittest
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


if __name__ == "__main__":
    unittest.main()
