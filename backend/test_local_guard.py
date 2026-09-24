"""本機 API 門禁（local_guard）與遮罩（redact）單元測試。

門禁的判斷是純函式，直接餵標頭，不起 HTTP。middleware 的掛法（順序、CORS
標頭、preflight）要真的發請求才驗得到，在 `tools/verify_endpoints.py`。
"""

from __future__ import annotations

import os
import unittest
from types import SimpleNamespace
from unittest import mock

import local_guard
import redact
import runtime
from routers import system as system_api

TOKEN = "t0ken"
HOST = {"host": "127.0.0.1:8756"}
WITH_TOKEN = {**HOST, local_guard.TOKEN_HEADER.lower(): TOKEN}


def reject(headers: dict[str, str], path: str = "/api/status", token: str = TOKEN) -> str | None:
    return local_guard.rejection(path, headers, token)


class TokenTest(unittest.TestCase):
    def test_correct_token_passes(self) -> None:
        self.assertIsNone(reject(WITH_TOKEN))

    def test_missing_or_wrong_token_rejected(self) -> None:
        self.assertIsNotNone(reject(HOST))
        self.assertIsNotNone(reject({**HOST, local_guard.TOKEN_HEADER.lower(): "nope"}))

    def test_health_is_open(self) -> None:
        self.assertIsNone(reject(HOST, path="/api/health"))

    def test_no_token_configured_means_not_enforced(self) -> None:
        # start-backend.bat / 單元測試：沒有 Tauri 發權杖
        self.assertIsNone(reject(HOST, token=""))

    def test_expected_token_reads_env(self) -> None:
        with mock.patch.dict(os.environ, {local_guard.TOKEN_ENV: " abc \n"}):
            self.assertEqual(local_guard.expected_token(), "abc")
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertEqual(local_guard.expected_token(), "")


class OriginTest(unittest.TestCase):
    """來源檢查不依賴權杖 —— start-backend 模式下它是唯一一道。"""

    def test_app_origins_pass(self) -> None:
        for origin in local_guard.ALLOWED_ORIGINS:
            with self.subTest(origin=origin):
                self.assertIsNone(reject({**HOST, "origin": origin}, token=""))

    def test_foreign_origin_rejected(self) -> None:
        for origin in ("https://evil.example", "null", "http://127.0.0.1:3000"):
            with self.subTest(origin=origin):
                # 帶了正確權杖也一樣
                self.assertIsNotNone(reject({**WITH_TOKEN, "origin": origin}))
                self.assertIsNotNone(reject({**HOST, "origin": origin}, token=""))

    def test_backend_own_origin_passes(self) -> None:
        # /docs 是後端自己的頁面
        self.assertIsNone(reject({**HOST, "origin": "http://127.0.0.1:8756"}, token=""))

    def test_cross_site_without_origin_rejected(self) -> None:
        # <img src="http://127.0.0.1:8756/api/sync/sinopac/plan"> 不帶 Origin
        for site in ("cross-site", "same-site"):
            with self.subTest(site=site):
                self.assertIsNotNone(reject({**HOST, "sec-fetch-site": site}, token=""))

    def test_first_party_without_origin_passes(self) -> None:
        for site in ("same-origin", "none"):
            with self.subTest(site=site):
                self.assertIsNone(reject({**HOST, "sec-fetch-site": site}, token=""))

    def test_dns_rebinding_rejected(self) -> None:
        headers = {"host": "evil.example:8756", "sec-fetch-site": "same-origin"}
        self.assertIsNotNone(reject(headers, token=""))

    def test_loopback_hosts_pass(self) -> None:
        for host in ("127.0.0.1:8756", "localhost:8756", "[::1]:8756"):
            with self.subTest(host=host):
                self.assertIsNone(
                    reject({"host": host, "origin": "http://tauri.localhost"}, token="")
                )

    def test_non_browser_clients_unaffected(self) -> None:
        # 測試、curl、requests 不帶 Origin / Sec-Fetch-*，Host 也可能不是 loopback
        self.assertIsNone(reject({"host": "testserver"}, token=""))


class RedactTest(unittest.TestCase):
    def test_mask_id(self) -> None:
        self.assertEqual(redact.mask_id("A123456789"), "A1******89")
        self.assertEqual(redact.mask_id("abcd"), "****")
        self.assertEqual(redact.mask_id(""), "")

    def test_mask_key(self) -> None:
        self.assertEqual(redact.mask_key("ABCDEFGHIJKL"), "ABCD…IJKL")
        self.assertEqual(redact.mask_key("short"), "sh…")
        self.assertEqual(redact.mask_key(""), "")

    def test_mask_path_hides_national_id(self) -> None:
        # 富邦慣例路徑：資料夾與檔名都是身分證字號
        self.assertEqual(
            redact.mask_path(r"C:\CAFubon\A123456789\A123456789.pfx"),
            r"C:\CAFubon\A1******89\A1******89.pfx",
        )

    def test_mask_path_hides_account_even_if_not_id_shaped(self) -> None:
        self.assertEqual(
            redact.mask_path("/certs/myLogin01/cert.pfx", "myLogin01"),
            "/certs/my*****01/cert.pfx",
        )

    def test_mask_path_leaves_other_parts(self) -> None:
        path = r"D:\certs\20260101\fubon.pfx"
        self.assertEqual(redact.mask_path(path, ""), path)


class StatusTest(unittest.TestCase):
    def test_status_returns_only_masked_fubon_settings(self) -> None:
        cfg = SimpleNamespace(
            refresh_seconds=60,
            has_fubon_credentials=True,
            account_id="A123456789",
            cert_path=r"C:\CAFubon\A123456789",
            fubon_auto_login=False,
            has_sinopac_credentials=True,
            sinopac_api_key="ABCDEFGHIJKL",
            sinopac_simulation=False,
            sinopac_auto_login=False,
        )
        hub = SimpleNamespace(status=lambda: {})
        agent = SimpleNamespace(status=lambda: {})
        with mock.patch.object(runtime, "CFG", cfg), mock.patch.object(
            runtime, "HUB", hub
        ), mock.patch.object(runtime, "AGENT", agent):
            st = system_api.status()

        fubon = st["settings"]["fubon"]
        self.assertTrue(fubon["hasCredentials"])
        self.assertEqual(fubon["accountIdMasked"], "A1******89")
        self.assertEqual(fubon["certPathMasked"], r"C:\CAFubon\A1******89")
        self.assertNotIn("A123456789", repr(st))
        self.assertNotIn("ABCDEFGHIJKL", repr(st))


class UnhandledErrorTest(unittest.TestCase):
    """沒接住的例外要回帶 CORS 標頭的 500，不然前端只看得到「無法連線到後端」。"""

    def test_unhandled_exception_is_readable_by_the_app(self) -> None:
        import asyncio
        import json

        import main

        def boom() -> None:
            raise ValueError("炸了")

        path = "/api/__test_unhandled"
        main.app.add_api_route(path, boom, methods=["GET"])
        origin = next(iter(local_guard.ALLOWED_ORIGINS))
        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "GET",
            "scheme": "http",
            "path": path,
            "raw_path": path.encode(),
            "root_path": "",
            "query_string": b"",
            "headers": [(b"host", b"127.0.0.1:8756"), (b"origin", origin.encode())],
            "client": ("127.0.0.1", 50000),
            "server": ("127.0.0.1", 8756),
        }
        sent: list[dict] = []

        async def receive() -> dict:
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(message: dict) -> None:
            sent.append(message)

        with mock.patch.dict(os.environ, {}, clear=False), mock.patch("traceback.print_exc"):
            os.environ.pop(local_guard.TOKEN_ENV, None)
            asyncio.run(main.app(scope, receive, send))

        start = next(m for m in sent if m["type"] == "http.response.start")
        headers = {k.decode().lower(): v.decode() for k, v in start["headers"]}
        body = json.loads(b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body"))
        self.assertEqual(start["status"], 500)
        self.assertEqual(headers.get("access-control-allow-origin"), origin)
        self.assertIn("ValueError", body["detail"])


if __name__ == "__main__":
    unittest.main()
