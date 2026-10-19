"""富邦 client：登入失敗訊息、帳戶選擇、帳務欄位對應（庫存／成本／交割戶）與診斷 dump。"""

from __future__ import annotations

import json
import sys
import types
import unittest
from pathlib import Path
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


FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "fubon_accounting.json").read_text(encoding="utf-8"))


class _Enum:
    """模擬 pyo3 列舉：沒有 .name，只能從 str() 看出是哪一個（例如 OrderType.Stock）。"""

    def __init__(self, text: str) -> None:
        self._text = text

    def __str__(self) -> str:
        return self._text


def _sdk_obj(value):
    """fixture 的 dict 轉成只有屬性的物件，形狀同 SDK 回傳（列舉欄位轉成 _Enum）。"""
    if isinstance(value, list):
        return [_sdk_obj(v) for v in value]
    if isinstance(value, dict):
        return types.SimpleNamespace(
            **{
                k: (_Enum(v) if k in ("order_type", "buy_sell") else _sdk_obj(v))
                for k, v in value.items()
                if not k.startswith("_")
            }
        )
    return value


def _ok(data):
    return types.SimpleNamespace(is_success=True, message="", data=data)


class BuildPositionsTest(unittest.TestCase):
    """欄位對應照官方文件：股數＝整股＋零股、現股與融資合併、成本來自未實現損益。"""

    def setUp(self) -> None:
        from fubon_client import build_positions

        self.out = build_positions(_sdk_obj(FIXTURE["inventoriesDocs"]), _sdk_obj(FIXTURE["unrealizedDocs"]))
        self.by_symbol = {p["symbol"]: p for p in self.out["positions"]}

    def test_stock_and_margin_merge_with_share_weighted_cost(self) -> None:
        p = self.by_symbol["2330"]
        # 現股 1000 整股 + 30 零股，融資 2000
        self.assertEqual(p["shares"], 3030)
        self.assertAlmostEqual(p["avgCost"], round((500.0 * 1030 + 530.0 * 2000) / 3030, 4))
        self.assertEqual(p["pnl"], 10000 - 4000)
        self.assertIsNone(p["dividends"])

    def test_odd_lot_only_holding(self) -> None:
        self.assertEqual(self.by_symbol["0050"]["shares"], 15)
        self.assertEqual(self.by_symbol["0050"]["avgCost"], 180.5)

    def test_short_and_missing_cost_go_to_unmapped(self) -> None:
        self.assertNotIn("2603", self.by_symbol)
        self.assertNotIn("2884", self.by_symbol)
        reasons = {u["symbol"]: u["reason"] for u in self.out["unmapped"]}
        self.assertEqual(reasons, {"2603": "融券／借券部位不同步", "2884": "缺成本"})

    def test_empty_lists_from_the_real_account(self) -> None:
        from fubon_client import build_positions

        out = build_positions(FIXTURE["inventoriesEmpty"], FIXTURE["unrealizedEmpty"])
        self.assertEqual(out, {"positions": [], "unmapped": []})

    def test_odd_lot_list_form_is_also_accepted(self) -> None:
        from fubon_client import build_positions

        row = _sdk_obj(FIXTURE["inventoriesDocs"][3])
        row.odd = [row.odd, types.SimpleNamespace(today_qty=5)]
        out = build_positions([row], _sdk_obj(FIXTURE["unrealizedDocs"]))
        self.assertEqual(out["positions"][0]["shares"], 20)


class AccountSelectionTest(unittest.TestCase):
    def test_first_stock_account_wins_over_data_zero(self) -> None:
        from fubon_client import _pick_stock_account

        futopt = types.SimpleNamespace(account="111", account_type="futopt")
        stock = types.SimpleNamespace(account="222", account_type="stock")
        self.assertIs(_pick_stock_account([futopt, stock]), stock)
        self.assertIsNone(_pick_stock_account([futopt]))

    def test_old_sdk_without_account_type_falls_back_to_first(self) -> None:
        from fubon_client import _pick_stock_account

        first = types.SimpleNamespace(account="111")
        self.assertIs(_pick_stock_account([first, types.SimpleNamespace(account="222")]), first)

    def test_login_keeps_the_stock_account_and_dump_shows_it(self) -> None:
        futopt = types.SimpleNamespace(account="1112223", branch_no="F001", account_type="futopt")
        stock = types.SimpleNamespace(account="9876543", branch_no="6460", account_type="stock")
        seen = []

        class FakeSDK:
            def __init__(self) -> None:
                self.accounting = types.SimpleNamespace(
                    inventories=lambda a: (seen.append(a), _ok([]))[1],
                    unrealized_gains_and_loses=lambda a: _ok([]),
                    bank_remain=lambda a: _ok(_sdk_obj(FIXTURE["bank_remain"])),
                )

            def login(self, *args):
                return types.SimpleNamespace(is_success=True, message="", data=[futopt, stock])

            def init_realtime(self):
                raise RuntimeError("no realtime in tests")

        sdk_module = types.ModuleType("fubon_neo.sdk")
        sdk_module.FubonSDK = FakeSDK
        client = FubonClient()
        with patch.dict(sys.modules, {"fubon_neo": types.ModuleType("fubon_neo"), "fubon_neo.sdk": sdk_module}):
            ok, _ = client.login("placeholder-account", "placeholder-password", "")
        self.assertTrue(ok)
        self.assertTrue(client.positions()["ok"])
        self.assertEqual(seen, [stock])
        dump = client.raw_accounting()
        self.assertEqual([(a["type"], a["selected"]) for a in dump["accounts"]], [("futopt", False), ("stock", True)])
        self.assertNotIn("9876543", str(dump))


class AccountingCallTest(unittest.TestCase):
    def _client(self, **accounting) -> FubonClient:
        client = FubonClient()
        client._sdk = types.SimpleNamespace(accounting=types.SimpleNamespace(**accounting))
        client._account_obj = object()
        client._logged_in = True
        return client

    def test_bank_balance_maps_the_real_dump_fields(self) -> None:
        client = self._client(bank_remain=lambda _a: _ok(_sdk_obj(FIXTURE["bank_remain"])))
        self.assertEqual(
            client.bank_balance(),
            {"ok": True, "currency": "TWD", "amount": 153000.0, "available": 150000.0, "error": ""},
        )

    def test_bank_balance_rejects_other_currencies(self) -> None:
        row = dict(FIXTURE["bank_remain"], currency="USD")
        res = self._client(bank_remain=lambda _a: _ok(_sdk_obj(row))).bank_balance()
        self.assertFalse(res["ok"])
        self.assertIn("USD", res["error"])

    def test_failed_response_is_an_error_not_zero(self) -> None:
        failed = types.SimpleNamespace(is_success=False, message="系統維護中", data=None)
        client = self._client(bank_remain=lambda _a: failed, inventories=lambda _a: failed)
        self.assertEqual(client.bank_balance(), {"ok": False, "error": "富邦回報：系統維護中"})
        self.assertFalse(client.positions()["ok"])

    def test_sdk_exception_text_is_not_forwarded(self) -> None:
        def boom(_a):
            raise RuntimeError("bad request for A123456789")

        res = self._client(inventories=boom).positions()
        self.assertFalse(res["ok"])
        self.assertNotIn("A123456789", res["error"])

    def test_positions_without_cost_source_fail_whole(self) -> None:
        """未實現損益查不到就沒有成本 → 整份失敗，不能把成本寫成 0。"""
        failed = types.SimpleNamespace(is_success=False, message="", data=None)
        client = self._client(
            inventories=lambda _a: _ok(_sdk_obj(FIXTURE["inventoriesDocs"])),
            unrealized_gains_and_loses=lambda _a: failed,
        )
        self.assertFalse(client.positions()["ok"])

    def test_not_logged_in(self) -> None:
        self.assertEqual(FubonClient().positions(), {"ok": False, "positions": [], "error": "尚未登入富邦"})


if __name__ == "__main__":
    unittest.main()
