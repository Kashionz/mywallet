"""永豐登入卡住時：不排隊重試、呼叫端不無限等待、不擋住其他操作。"""

from __future__ import annotations

import json
import sys
import os
import threading
import time
import types
import unittest
import tempfile
from pathlib import Path
from unittest.mock import patch

import broker_deals
import sinopac_client
from sinopac_client import SinopacClient


_LOG_DIR = tempfile.TemporaryDirectory()
_LOG_PATCH = patch.object(sinopac_client, "ERROR_LOG_PATH", Path(_LOG_DIR.name) / "sinopac_error.log")


def setUpModule() -> None:
    # 登入失敗會寫錯誤 log；測試不寫進真的 backend/log/
    _LOG_PATCH.start()


def tearDownModule() -> None:
    _LOG_PATCH.stop()
    _LOG_DIR.cleanup()


def _fake_sdk(release: threading.Event, entered: threading.Event, calls: list[bool], logouts: list[int]):
    class FakeApi:
        def __init__(self, *, simulation: bool) -> None:
            pass

        def login(self, *, api_key: str, secret_key: str, subscribe_trade: bool):
            calls.append(subscribe_trade)
            entered.set()
            release.wait(3)
            return []

        def logout(self) -> None:
            logouts.append(1)

    return types.SimpleNamespace(Shioaji=FakeApi)


class LoginConcurrencyTest(unittest.TestCase):
    def setUp(self) -> None:
        self.entered = threading.Event()
        self.release = threading.Event()
        self.calls: list[bool] = []
        self.logouts: list[int] = []
        self.client = SinopacClient()
        self.client._wait_contracts = lambda api: (True, "ok")
        modules = patch.dict(sys.modules, {"shioaji": _fake_sdk(self.release, self.entered, self.calls, self.logouts)})
        modules.start()
        self.addCleanup(modules.stop)
        self.addCleanup(self.release.set)

    def _wait_gate_free(self) -> None:
        deadline = time.time() + 2
        while self.client._login_gate.locked() and time.time() < deadline:
            time.sleep(0.01)

    def test_second_login_returns_without_waiting_for_stuck_sdk(self) -> None:
        first: list[tuple[bool, str]] = []
        thread = threading.Thread(target=lambda: first.append(self.client.login("key", "secret")), daemon=True)
        thread.start()
        self.assertTrue(self.entered.wait(2))
        self.assertEqual(self.client.login("key", "secret"), (False, "永豐仍在連線中，請稍後查看狀態，勿重複登入"))
        self.assertEqual(self.calls, [False])

        self.release.set()
        thread.join(2)
        self.assertFalse(thread.is_alive())
        self.assertEqual(first, [(True, "登入成功")])

    def test_stuck_login_times_out_and_is_adopted_when_it_connects(self) -> None:
        with patch.object(sinopac_client, "LOGIN_TIMEOUT", 0.1):
            ok, msg = self.client.login("key", "secret")
        self.assertEqual((ok, msg), (False, sinopac_client.LOGIN_TIMEOUT_MESSAGE))
        self.assertEqual(self.client.status()["message"], sinopac_client.LOGIN_TIMEOUT_MESSAGE)
        self.assertTrue(self.client.status()["restartRequired"])
        self.assertTrue(self.client.status()["retryBlocked"])
        # 還卡著時不發起第二次登入
        self.assertEqual(self.client.login("key", "secret"), (False, sinopac_client.LOGIN_STUCK_MESSAGE))
        self.assertEqual(self.calls, [False])

        self.release.set()
        self._wait_gate_free()
        self.assertTrue(self.client.status()["logged_in"])
        self.assertEqual(self.client.status()["message"], "登入成功")
        self.assertFalse(self.client.status()["restartRequired"])
        self.assertFalse(self.client.status()["retryBlocked"])

    def test_stuck_login_does_not_block_logout_and_is_discarded(self) -> None:
        with patch.object(sinopac_client, "LOGIN_TIMEOUT", 0.1):
            self.client.login("key", "secret")

        done = threading.Event()
        threading.Thread(target=lambda: (self.client.logout(), done.set()), daemon=True).start()
        self.assertTrue(done.wait(1), "登入卡住時登出不能跟著卡住")

        self.release.set()
        self._wait_gate_free()
        self.assertFalse(self.client.status()["logged_in"])
        self.assertEqual(self.client.status()["message"], "已登出")
        deadline = time.time() + 2
        while not self.logouts and time.time() < deadline:
            time.sleep(0.01)
        self.assertEqual(self.logouts, [1], "晚到的連線要收掉")


class RecoveryTest(unittest.TestCase):
    def test_expired_token_is_not_reported_as_missing_account_permission(self) -> None:
        class RejectedApi:
            def __init__(self, *, simulation: bool) -> None:
                pass

            def login(self, *, api_key: str, secret_key: str, subscribe_trade: bool):
                raise RuntimeError("TokenError: StatusCode: 401, Detail: Token is expired")

        client = SinopacClient()
        with patch.dict(sys.modules, {"shioaji": types.SimpleNamespace(Shioaji=RejectedApi)}):
            ok, message = client.login("placeholder-key", "placeholder-secret")

        self.assertFalse(ok)
        self.assertIn("登入狀態", message)
        self.assertNotIn("沒有帳務權限", message)

    def test_rejected_key_has_actionable_message_without_exposing_key(self) -> None:
        fake_key = "FAKE_API_KEY_EXAMPLE_1234"

        class RejectedApi:
            def __init__(self, *, simulation: bool) -> None:
                pass

            def login(self, *, api_key: str, secret_key: str, subscribe_trade: bool):
                raise RuntimeError(f"StatusCode: 400, Detail: key: {fake_key} not exist.")

        client = SinopacClient()
        with patch.dict(sys.modules, {"shioaji": types.SimpleNamespace(Shioaji=RejectedApi)}):
            ok, message = client.login(fake_key, "fake-secret")

        self.assertFalse(ok)
        self.assertIn("API Key 不存在或無效", message)
        self.assertEqual(client.status()["message"], message)
        self.assertNotIn(fake_key, message)
        self.assertNotIn("StatusCode", message)

    def test_rejected_login_logs_redacted_raw_error(self) -> None:
        fake_key = "FAKE_API_KEY_EXAMPLE_1234"
        fake_secret = "fake-secret-value"

        class RejectedApi:
            def __init__(self, *, simulation: bool) -> None:
                pass

            def login(self, *, api_key: str, secret_key: str, subscribe_trade: bool):
                raise RuntimeError(
                    f"StatusCode: 503, Detail: upstream unavailable key={fake_key} "
                    f"secret={fake_secret} person=A123456789 token=abcdefghijklmnopqrstuvwxyz0123"
                )

        log_path = sinopac_client.ERROR_LOG_PATH
        log_path.unlink(missing_ok=True)
        client = SinopacClient()
        with patch.dict(sys.modules, {"shioaji": types.SimpleNamespace(Shioaji=RejectedApi)}), \
                patch("builtins.print"):
            ok, _ = client.login(fake_key, fake_secret)

        self.assertFalse(ok)
        logged = log_path.read_text(encoding="utf-8")
        self.assertIn("RuntimeError", logged)
        self.assertIn("StatusCode: 503", logged)
        self.assertIn("upstream unavailable", logged)
        for secret in (fake_key, fake_secret, "A123456789", "abcdefghijklmnopqrstuvwxyz0123"):
            self.assertNotIn(secret, logged)

    def test_rejected_login_blocks_automatic_retry(self) -> None:
        class RejectedApi:
            def __init__(self, *, simulation: bool) -> None:
                pass

            def login(self, *, api_key: str, secret_key: str, subscribe_trade: bool):
                raise RuntimeError("登入遭拒")

        client = SinopacClient()
        with patch.dict(sys.modules, {"shioaji": types.SimpleNamespace(Shioaji=RejectedApi)}):
            self.assertFalse(client.login("key", "secret")[0])
        self.assertTrue(client.status()["retryBlocked"])

    def test_manual_logout_blocks_automatic_login(self) -> None:
        client = SinopacClient()
        client.logout()
        self.assertTrue(client.status()["retryBlocked"])

    def test_restarted_backend_starts_paused_and_says_so(self) -> None:
        with patch.dict(os.environ, {"MYWALLET_SKIP_SINOPAC_AUTO_LOGIN": "1"}):
            status = SinopacClient().status()
        self.assertTrue(status["retryBlocked"])
        self.assertEqual(status["message"], sinopac_client.PAUSED_MESSAGE)

    def test_pause_does_not_survive_a_normal_app_launch(self) -> None:
        # 暫停不寫檔：正常開 App（旗標是 0）就恢復自動登入 —— 維護結束後不必記得去手動登入
        with patch.dict(os.environ, {"MYWALLET_SKIP_SINOPAC_AUTO_LOGIN": "0"}):
            status = SinopacClient().status()
        self.assertFalse(status["retryBlocked"])
        self.assertEqual(status["message"], "尚未登入")

    def test_timeout_blocks_automatic_relogin_until_manual_success(self) -> None:
        from market_data import MarketDataHub

        client = SinopacClient()
        client._retry_blocked = True
        hub = MarketDataHub(types.SimpleNamespace(provider="sinopac", refresh_seconds=15), sinopac=client)
        calls: list[int] = []
        hub.set_login_handlers(sinopac=lambda: (calls.append(1) or True, "登入成功"))

        self.assertFalse(hub.ensure_logged_in("sinopac"))
        self.assertEqual(calls, [])

        client._retry_blocked = False  # 手動登入成功後解除封鎖
        self.assertTrue(hub.ensure_logged_in("sinopac"))
        self.assertEqual(calls, [1])

    def test_restart_pauses_only_automatic_sinopac_login(self) -> None:
        import runtime
        from routers import providers

        cfg = types.SimpleNamespace(
            has_sinopac_credentials=True,
            sinopac_api_key="stored-key",
            sinopac_secret_key="stored-secret",
        )
        with patch.object(runtime.HUB.sinopac, "_retry_blocked", True), patch.object(
            runtime, "CFG", cfg
        ), patch.object(runtime.HUB.sinopac, "login", return_value=(True, "登入成功")) as login:
            self.assertFalse(runtime.login_sinopac()[0])
            login.assert_not_called()
            result = providers.login_sinopac({"apiKey": "new-key", "secretKey": "new-secret", "simulation": True})
            self.assertTrue(result["ok"])
            login.assert_called_once_with("new-key", "new-secret")

    def test_auto_login_ignores_legacy_simulation_setting(self) -> None:
        import runtime

        cfg = types.SimpleNamespace(
            has_sinopac_credentials=True,
            sinopac_api_key="stored-key",
            sinopac_secret_key="stored-secret",
            sinopac_simulation=True,
        )
        with patch.object(runtime, "CFG", cfg), patch.object(
            runtime.HUB.sinopac, "status", return_value={"retryBlocked": False}
        ), patch.object(runtime.HUB.sinopac, "login", return_value=(True, "登入成功")) as login:
            self.assertTrue(runtime.login_sinopac()[0])
            login.assert_called_once_with("stored-key", "stored-secret")


def _session_api(error: Exception, logouts: list[int]):
    """已登入的連線，但 snapshots 一律丟出 `error`（例如永豐夜間 401 斷線之後）。"""

    class SessionApi:
        Contracts = types.SimpleNamespace(Stocks={"2345": types.SimpleNamespace(name="智邦")})

        def snapshots(self, contracts):
            raise error

        def logout(self) -> None:
            logouts.append(1)

    return SessionApi()


def _logged_in_client(api) -> SinopacClient:
    client = SinopacClient()
    client._api = api
    client._logged_in = True
    client._message = "登入成功"
    return client


class QuoteSessionLostTest(unittest.TestCase):
    def test_auth_rejected_quote_marks_disconnected_and_pauses_auto_login(self) -> None:
        logouts: list[int] = []
        api = _session_api(RuntimeError("TokenError: StatusCode: 401, Detail: Token is expired"), logouts)
        client = _logged_in_client(api)

        self.assertEqual(client.quotes(["2345"]), {"2345": None})

        status = client.status()
        self.assertFalse(status["logged_in"])
        self.assertTrue(status["retryBlocked"])
        self.assertEqual(status["message"], sinopac_client.SESSION_LOST_MESSAGE)
        self.assertIn("手動重新登入", status["message"])
        self.assertIsNone(client._api)
        deadline = time.time() + 2
        while not logouts and time.time() < deadline:
            time.sleep(0.01)
        self.assertEqual(logouts, [1])

    def test_auth_rejected_quote_message_does_not_expose_key(self) -> None:
        fake_key = "FAKE_API_KEY_EXAMPLE_1234"
        api = _session_api(RuntimeError(f"StatusCode: 401, Detail: key: {fake_key} unauthorized"), [])
        client = _logged_in_client(api)
        client.quotes(["2345"])
        self.assertNotIn(fake_key, client.status()["message"])

    def test_non_auth_quote_error_keeps_session(self) -> None:
        api = _session_api(TimeoutError("read timed out"), [])
        client = _logged_in_client(api)

        self.assertEqual(client.quotes(["2345"]), {"2345": None})

        status = client.status()
        self.assertTrue(status["logged_in"])
        self.assertFalse(status["retryBlocked"])
        self.assertIs(client._api, api)

    def test_error_from_replaced_session_is_ignored(self) -> None:
        old = _session_api(RuntimeError("StatusCode: 401"), [])
        client = _logged_in_client(old)
        client._api = object()  # 查詢途中使用者手動重新登入
        client._on_quote_error(old, RuntimeError("StatusCode: 401"))
        self.assertTrue(client.status()["logged_in"])
        self.assertFalse(client.status()["retryBlocked"])

    def test_hub_does_not_relogin_after_session_lost(self) -> None:
        from market_data import MarketDataHub

        api = _session_api(RuntimeError("StatusCode: 401, Detail: unauthorized"), [])
        client = _logged_in_client(api)
        fubon = types.SimpleNamespace(
            name="fubon", label="富邦",
            status=lambda: {"logged_in": False, "message": "尚未登入", "retryBlocked": True},
        )
        hub = MarketDataHub(
            types.SimpleNamespace(provider="auto", refresh_seconds=15), fubon=fubon, sinopac=client,
        )
        calls: list[str] = []
        hub.set_login_handlers(
            sinopac=lambda: (calls.append("sinopac") or False, "x"),
            fubon=lambda: (calls.append("fubon") or False, "x"),
        )

        self.assertEqual(hub.quotes(["2345"]), {"2345": None})
        self.assertEqual(hub.status()["activeProvider"], None)
        # 下一輪輪詢：兩家都被暫停，不送任何登入
        self.assertEqual(hub.quotes(["2345"]), {"2345": None})
        self.assertEqual(calls, [])


class ProductionAccountingTest(unittest.TestCase):
    def test_login_uses_production_for_positions_and_balance(self) -> None:
        calls: list[str] = []

        class FakeApi:
            def __init__(self, *, simulation: bool) -> None:
                calls.append(f"simulation={simulation}")
                self.stock_account = object()

            def login(self, *, api_key: str, secret_key: str, subscribe_trade: bool):
                return []

            def logout(self) -> None:
                pass

            def list_positions(self, account: object, *, unit: object):
                calls.append("positions")
                return []

            def account_balance(self):
                calls.append("balance")
                return types.SimpleNamespace(acc_balance=123, errmsg="", status=None)

        sdk = types.SimpleNamespace(Shioaji=FakeApi, Unit=types.SimpleNamespace(Share="share"))
        client = SinopacClient()
        client._wait_contracts = lambda api: (True, "ok")
        with patch.dict(sys.modules, {"shioaji": sdk}):
            self.assertTrue(client.login("key", "secret")[0])
            self.assertTrue(client.positions()["ok"])
            self.assertTrue(client.bank_balance()["ok"])
            self.assertEqual(calls, ["simulation=False", "positions", "balance"])


class BrokerDealsTest(unittest.TestCase):
    def test_explicit_deal_permission_error_names_trading_query(self) -> None:
        class RejectedApi:
            def order_deal_records(self):
                raise RuntimeError("TokenError: StatusCode: 401, Detail: Token doesn't have permission")

        client = SinopacClient()
        client._api = RejectedApi()
        result = client.deal_records()
        self.assertFalse(result["ok"])
        self.assertIn("交易", result["error"])
        self.assertNotIn("沒有帳務權限", result["error"])

    def test_expired_token_on_deal_query_is_not_reported_as_missing_account_permission(self) -> None:
        class ExpiredApi:
            def order_deal_records(self):
                raise RuntimeError("TokenError: StatusCode: 401, Detail: Token is expired")

        client = SinopacClient()
        client._api = ExpiredApi()
        result = client.deal_records()
        self.assertFalse(result["ok"])
        self.assertIn("登入狀態", result["error"])
        self.assertNotIn("沒有帳務權限", result["error"])

    def test_unknown_401_on_deal_query_does_not_claim_account_permission(self) -> None:
        class RejectedApi:
            def order_deal_records(self):
                raise RuntimeError("TokenError: StatusCode: 401, Detail: unauthorized")

        client = SinopacClient()
        client._api = RejectedApi()
        result = client.deal_records()
        self.assertFalse(result["ok"])
        self.assertIn("401", result["error"])
        self.assertNotIn("沒有帳務權限", result["error"])

    def test_stock_fills_only_and_repeated_import_is_idempotent(self) -> None:
        deal = {
            "broker_id": "TEST", "account_id": "ACCOUNT", "ordno": "ORDER",
            "exchange_seq": "FILL", "code": "2330", "action": "Buy",
            "order_lot": "Common", "quantity": 2, "price": 100.5,
            "ts": "2026-09-29T10:01:02", "event_id": "",
        }
        rows = broker_deals.parse_records([
            ("StockOrder", {"code": "2330"}), ("StockDeal", deal),
            ("FuturesDeal", deal),
        ])
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["shares"], 2000)
        self.assertEqual(rows[0]["date"], "2026-09-29")
        self.assertNotIn("account_id", rows[0])
        with tempfile.TemporaryDirectory() as directory, patch.object(
            broker_deals, "DATA_PATH", Path(directory) / "broker_deals.jsonl"
        ):
            self.assertEqual(broker_deals.merge(rows)["added"], 1)
            self.assertEqual(broker_deals.merge(rows)["added"], 0)
            self.assertEqual(len(broker_deals.load()["deals"]), 1)

    def test_odd_lot_is_already_shares_and_invalid_fill_is_error(self) -> None:
        event = {
            "code": "2330", "action": "Sell", "order_lot": "IntradayOdd",
            "quantity": 37, "price": 100, "ts": "2026-09-29T13:00:00",
        }
        self.assertEqual(broker_deals.parse_records([("StockDeal", event)])[0]["shares"], 37)
        with self.assertRaises(broker_deals.BrokerDealError):
            broker_deals.parse_records([("StockDeal", {**event, "price": 0})])

    def test_stock_deal_accepts_sdk_model_and_json_payload(self) -> None:
        event = {
            "code": "2330", "action": "Buy", "order_lot": "Common",
            "quantity": 1, "price": 100.5, "ts": "2026-09-29T10:01:02",
        }

        class SdkDeal:
            def model_dump(self):
                return event

        class LegacyDeal:
            def dict(self):
                return event

        class DictLikeDeal:
            def get(self, key):
                return event.get(key)

        rows = broker_deals.parse_records([
            ("StockDeal", SdkDeal()),
            ("StockDeal", LegacyDeal()),
            ("StockDeal", types.MappingProxyType(event)),
            ("StockDeal", DictLikeDeal()),
            ("StockDeal", types.SimpleNamespace(**event)),
            ("StockDeal", json.dumps(event)),
        ])
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["shares"], 1000)
        with self.assertRaisesRegex(broker_deals.BrokerDealError, "格式不正確（資料型別：list）"):
            broker_deals.parse_records([("StockDeal", [event])])

    def test_client_uses_only_read_query_on_existing_session(self) -> None:
        class FakeApi:
            def order_deal_records(self):
                return [("StockDeal", {"code": "2330"})]

        client = SinopacClient()
        self.assertFalse(client.deal_records()["ok"])
        client._api = FakeApi()
        self.assertTrue(client.deal_records()["ok"])


if __name__ == "__main__":
    unittest.main()
