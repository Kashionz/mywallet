"""富邦登入失敗時，畫面與 API 狀態只顯示可理解且安全的訊息。"""

from __future__ import annotations

import sys
import types
import unittest
from unittest.mock import patch

from fubon_client import FubonClient


class LoginMessageTest(unittest.TestCase):
    def test_rejected_login_is_not_retried_by_polling(self) -> None:
        from market_data import MarketDataHub
        from types import SimpleNamespace
        from unittest.mock import Mock
        calls = []

        class FakeSDK:
            def login(self, *args):
                calls.append(args)
                return SimpleNamespace(is_success=False, message="rejected")

        sdk_module = types.ModuleType("fubon_neo.sdk")
        sdk_module.FubonSDK = FakeSDK
        client = FubonClient()
        cfg = SimpleNamespace(provider="fubon", refresh_seconds=60, auto_login=True, sinopac_auto_login=True)
        hub = MarketDataHub(cfg, client, Mock())
        hub.set_login_handlers(fubon=lambda: client.login("placeholder-account", "placeholder-password", ""))
        with patch.dict(sys.modules, {"fubon_neo.sdk": sdk_module}), patch("market_data.time.time", side_effect=[1000, 2000, 3000, 4000]):
            for _ in range(3):
                self.assertEqual(hub.quotes(["TEST"]), {"TEST": None})
            self.assertTrue(client.status()["retryBlocked"])
            self.assertEqual(len(calls), 1)
            # 明確操作仍可再試一次，不由背景輪詢解除封鎖。
            client.login("placeholder-account", "placeholder-password", "")
            self.assertEqual(len(calls), 2)

    def test_invalid_certificate_status_is_actionable(self) -> None:
        class FakeSDK:
            def login(self, account_id, password, cert_path, cert_password):
                return types.SimpleNamespace(
                    is_success=False,
                    message="Login Error, 憑證狀態無效",
                )

        sdk_module = types.ModuleType("fubon_neo.sdk")
        sdk_module.FubonSDK = FakeSDK
        with patch.dict(sys.modules, {"fubon_neo.sdk": sdk_module}):
            client = FubonClient()
            ok, message = client.login("fake-account", "fake-password", "")

        self.assertFalse(ok)
        self.assertIn("憑證狀態無效", message)
        self.assertIn("確認憑證檔與密碼", message)
        self.assertNotIn("Login Error", message)
        self.assertEqual(client.status()["message"], message)

    def test_unexpected_sdk_error_does_not_expose_credentials(self) -> None:
        class FakeSDK:
            def login(self, account_id, password, cert_path, cert_password):
                raise RuntimeError(f"Login Error: {account_id} {password}")

        sdk_module = types.ModuleType("fubon_neo.sdk")
        sdk_module.FubonSDK = FakeSDK
        with patch.dict(sys.modules, {"fubon_neo.sdk": sdk_module}):
            client = FubonClient()
            ok, message = client.login("fake-account", "fake-password", "")

        self.assertFalse(ok)
        self.assertIn("登入失敗", message)
        self.assertNotIn("fake-account", message)
        self.assertNotIn("fake-password", message)
        self.assertEqual(client.status()["message"], message)


if __name__ == "__main__":
    unittest.main()
