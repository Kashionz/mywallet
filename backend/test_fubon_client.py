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


class RawAccountingTest(unittest.TestCase):
    """診斷 dump：只用已登入的 session、帳號要遮、SDK 例外不能讓整份失敗。"""

    def _logged_in_client(self, accounting) -> FubonClient:
        client = FubonClient()
        client._sdk = types.SimpleNamespace(accounting=accounting)
        client._account_obj = object()
        client._logged_in = True
        return client

    def test_not_logged_in_raises_without_login_attempt(self) -> None:
        from fubon_client import FubonNotLoggedIn

        client = FubonClient()
        with patch.object(client, "login") as login:
            with self.assertRaises(FubonNotLoggedIn):
                client.raw_accounting()
        login.assert_not_called()

    def test_dumps_each_kind_and_masks_account_fields(self) -> None:
        class Row:  # 模擬沒有 __dict__ 的 pyo3 物件：只有公開屬性
            __slots__ = ("account", "branch_no", "stock_no", "today_qty", "cost_price", "note")

            def __init__(self) -> None:
                self.account = "9876543"
                self.branch_no = "6460"
                self.stock_no = "2330"
                self.today_qty = 1000
                self.cost_price = 512.5
                self.note = "A123456789"

        ok = types.SimpleNamespace(is_success=True, message="", data=[Row()])

        def boom(_account):
            raise RuntimeError("bad request for A123456789")

        client = self._logged_in_client(
            types.SimpleNamespace(
                unrealized_gains_and_loses=lambda _a: ok,
                inventories=lambda _a: ok,
                bank_remain=boom,
            )
        )
        out = client.raw_accounting()

        row = out["unrealized_gains_and_loses"]["data"][0]
        self.assertTrue(out["unrealized_gains_and_loses"]["ok"])
        self.assertEqual(row["stock_no"], "2330")
        self.assertEqual(row["today_qty"], 1000)
        self.assertEqual(row["cost_price"], 512.5)
        self.assertNotIn("9876543", str(out))
        self.assertNotIn("6460", str(out))
        self.assertNotIn("A123456789", str(out))
        self.assertTrue(out["inventories"]["ok"])
        self.assertFalse(out["bank_remain"]["ok"])
        self.assertIn("RuntimeError", out["bank_remain"]["error"])

    def test_enum_values_are_rendered_without_expanding_members(self) -> None:
        class OrderType:
            def __str__(self) -> str:
                return "OrderType.Stock"

        OrderType.Stock = OrderType()
        OrderType.Margin = OrderType()
        res = types.SimpleNamespace(is_success=True, message="", data=[{"order_type": OrderType.Stock}])
        client = self._logged_in_client(
            types.SimpleNamespace(
                unrealized_gains_and_loses=lambda _a: res,
                inventories=lambda _a: res,
                bank_remain=lambda _a: res,
            )
        )
        out = client.raw_accounting()
        self.assertEqual(out["inventories"]["data"][0]["order_type"], "OrderType.Stock")


if __name__ == "__main__":
    unittest.main()
