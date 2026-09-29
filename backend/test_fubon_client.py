"""富邦登入失敗時，畫面與 API 狀態只顯示可理解且安全的訊息。"""

from __future__ import annotations

import sys
import types
import unittest
from unittest.mock import patch

from fubon_client import FubonClient


class LoginMessageTest(unittest.TestCase):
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
