"""tdcc.TdccSession：OTP 狀態機、密碼不落地、帳密錯只送一次、背景路徑不登入不寄 OTP。"""

from __future__ import annotations

import json
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

import secret_store
import tdcc
import tdcc_client as tc


def ok(body=None, token=None, code="0000"):
    header = {"returnCode": code, "returnMsg": "msg"}
    if token:
        header["tokenID"] = token
    return 200, json.dumps({"responseHeader": header, "responseBody": body or {}}).encode("utf-8")


class ScriptedTransport:
    """依 endpoint 回應。記錄每個請求的 endpoint 與明文欄位（測試用，看不到加密前的值就從 script 對）。"""

    def __init__(self, script: dict[str, list]) -> None:
        self.script = {k: list(v) for k, v in script.items()}
        self.calls: list[str] = []

    def __call__(self, url, headers, body):
        ep = url[len(tc.BASE_URL) :]
        self.calls.append(ep)
        queue = self.script.get(ep) or []
        if not queue:
            raise AssertionError(f"unexpected call to {ep}")
        return queue.pop(0)


TSP006 = {"tspAccountInfos": [{"bankId": "013", "tspAccount": [{"accountNo": "12345678", "currency": "TWD", "balanceAmt": "100"}]}]}


@unittest.skipUnless(tc.available(), "cryptography 未安裝")
class SessionTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self._state = tdcc.STATE_PATH
        self.session = tdcc._reset_for_tests(self.root)
        self.store = secret_store.MemoryBackend()
        secret_store.use_backend(self.store)
        self.transport: ScriptedTransport | None = None
        self._orig_client = tdcc.TdccClient
        test = self

        class PatchedClient(tc.TdccClient):
            def __init__(self, *a, **kw):
                kw["transport"] = test.transport
                super().__init__(*a, **kw)

        tdcc.TdccClient = PatchedClient  # type: ignore[assignment]
        # 既有的測試只看 token 路徑；登入後抓快照另外測（PrefetchTest）
        self._prefetch = mock.patch.object(tdcc, "PREFETCH_AFTER_LOGIN", False)
        self._prefetch.start()

    def tearDown(self) -> None:
        self._prefetch.stop()
        tdcc.TdccClient = self._orig_client  # type: ignore[assignment]
        tdcc.STATE_PATH = self._state
        tdcc.SESSION = tdcc.TdccSession()
        secret_store.use_backend(None)
        secret_store._backend_resolved = False
        self._tmp.cleanup()

    def _script(self, script: dict) -> ScriptedTransport:
        self.transport = ScriptedTransport(script)
        return self.transport

    # ---------- connect ----------

    def test_trusted_device_logs_in_without_otp_and_stores_no_password(self) -> None:
        t = self._script({"CM001": [ok({"tokenID": "t0"})], "AU001": [ok({"isDiffDevice": "N"}, token="t1")]})
        st = self.session.connect("a123456789", "secret-pw")
        self.assertEqual(st["status"], "healthy")
        self.assertTrue(st["hasSession"])
        self.assertEqual(t.calls, ["CM001", "AU001"])
        self.assertEqual(self.store.items["tdcc.session"], b'{"tokenId": "t1"}')
        blob = b"".join(self.store.items.values()) + tdcc.STATE_PATH.read_bytes()
        self.assertNotIn(b"secret-pw", blob)
        ident = json.loads(self.store.items["tdcc.identity"])
        self.assertEqual(ident["userId"], "A123456789")
        self.assertEqual(len(ident["deviceId"]), 16)

    def test_device_id_written_before_first_request_and_kept_for_same_user(self) -> None:
        seen: dict = {}
        test = self

        def transport(url, headers, body):
            if not seen:
                seen["identity"] = test.store.items.get("tdcc.identity")
            return ok({"isDiffDevice": "N"}, token="t")

        self.transport = transport  # type: ignore[assignment]
        self.session.connect("A123456789", "pw")
        self.assertIsNotNone(seen["identity"])  # 第一個請求前就落地
        dev1 = json.loads(self.store.items["tdcc.identity"])["deviceId"]
        self.session.connect("A123456789", "pw")
        self.assertEqual(json.loads(self.store.items["tdcc.identity"])["deviceId"], dev1)
        self.session.connect("B123456789", "pw")
        self.assertNotEqual(json.loads(self.store.items["tdcc.identity"])["deviceId"], dev1)

    def test_new_device_sends_email_otp_then_verifies(self) -> None:
        t = self._script(
            {
                "CM001": [ok({"tokenID": "t0"})],
                "AU001": [ok({"isDiffDevice": "Y"}, token="t1")],
                "AU013": [ok({"otpValidSec": 300})],
                "AU015": [ok({"isMobileValid": "Y"}, token="t2")],
            }
        )
        st = self.session.connect("A123456789", "pw")
        self.assertEqual(st["status"], "awaiting_otp")
        self.assertTrue(st["awaitingOtp"])
        self.assertEqual(st["otpChannel"], "email")
        self.assertFalse(st["hasSession"])
        st2 = self.session.submit_otp("123456")
        self.assertEqual(st2["status"], "healthy")
        self.assertEqual(t.calls, ["CM001", "AU001", "AU013", "AU015"])
        self.assertEqual(json.loads(self.store.items["tdcc.session"])["tokenId"], "t2")

    def test_verification_code_from_login_error_also_triggers_otp(self) -> None:
        self._script({"CM001": [ok()], "AU001": [ok(code="C9999")], "AU013": [ok()]})
        st = self.session.connect("A123456789", "pw")
        self.assertEqual(st["status"], "awaiting_otp")

    def test_sms_second_step(self) -> None:
        t = self._script(
            {
                "CM001": [ok()],
                "AU001": [ok({"isDiffDevice": "Y"})],
                "AU013": [ok()],
                "AU015": [ok({"isMobileValid": "N"}), ok({}, token="final")],
                "AU014": [ok()],
            }
        )
        self.session.connect("A123456789", "pw")
        st = self.session.submit_otp("111111")
        self.assertEqual(st["status"], "awaiting_otp")
        self.assertEqual(st["otpChannel"], "sms")
        st2 = self.session.submit_otp("222222")
        self.assertEqual(st2["status"], "healthy")
        self.assertEqual(t.calls[-3:], ["AU015", "AU014", "AU015"])

    def test_credential_rejected_sends_login_once_and_needs_action(self) -> None:
        t = self._script({"CM001": [ok()], "AU001": [ok(code="E1234"), ok(), ok()]})
        with self.assertRaises(tdcc.TdccUserError) as ctx:
            self.session.connect("A123456789", "wrong")
        self.assertEqual(ctx.exception.status, 502)
        self.assertEqual(t.calls.count("AU001"), 1)
        self.assertEqual(self.session.status()["status"], "needs_action")
        self.assertNotIn("tdcc.session", self.store.items)

    def test_concurrent_connect_does_not_queue_another_login(self) -> None:
        started = threading.Event()
        release = threading.Event()
        calls: list[str] = []
        result: list[dict | Exception] = []

        def transport(url, headers, body):
            endpoint = url[len(tc.BASE_URL) :]
            calls.append(endpoint)
            if endpoint == "AU001":
                started.set()
                if not release.wait(5):
                    raise AssertionError("test transport was not released")
                return ok({"isDiffDevice": "N"}, token="t1")
            return ok({"tokenID": "t0"})

        self.transport = transport  # type: ignore[assignment]

        def first_connect() -> None:
            try:
                result.append(self.session.connect("A123456789", "pw"))
            except Exception as exc:  # noqa: BLE001 — 傳回主執行緒斷言
                result.append(exc)

        worker = threading.Thread(target=first_connect)
        worker.start()
        try:
            self.assertTrue(started.wait(5))
            with self.assertRaises(tdcc.TdccUserError) as ctx:
                self.session.connect("A123456789", "pw")
            self.assertEqual(ctx.exception.code, "CONNECT_IN_PROGRESS")
        finally:
            release.set()
            worker.join(5)
        self.assertFalse(worker.is_alive())
        self.assertEqual(len(result), 1)
        self.assertIsInstance(result[0], dict)
        self.assertEqual(calls, ["CM001", "AU001"])

    def test_wrong_otp_keeps_challenge(self) -> None:
        self._script({"CM001": [ok()], "AU001": [ok({"isDiffDevice": "Y"})], "AU013": [ok()], "AU015": [ok(code="V0001"), ok({}, token="t9")]})
        self.session.connect("A123456789", "pw")
        with self.assertRaises(tdcc.TdccUserError) as ctx:
            self.session.submit_otp("000000")
        self.assertEqual(ctx.exception.status, 400)
        self.assertEqual(self.session.status()["status"], "awaiting_otp")
        self.assertEqual(self.session.submit_otp("123456")["status"], "healthy")

    def test_otp_expired_code(self) -> None:
        self._script({"CM001": [ok()], "AU001": [ok({"isDiffDevice": "Y"})], "AU013": [ok()], "AU015": [ok(code="V0017")]})
        self.session.connect("A123456789", "pw")
        with self.assertRaises(tdcc.TdccUserError) as ctx:
            self.session.submit_otp("123456")
        self.assertEqual(ctx.exception.code, "V0017")

    def test_otp_attempt_cap_survives_reconnect_and_restart(self) -> None:
        t = self._script({"CM001": [ok()], "AU001": [ok({"isDiffDevice": "Y"})], "AU013": [ok()], "AU015": [ok(code="V0001")] * 3})
        self.session.connect("A123456789", "placeholder-password")
        for _ in range(3):
            with self.assertRaises(tdcc.TdccUserError):
                self.session.submit_otp("000000")
        for action in (lambda: self.session.submit_otp("000000"), self.session.resend_otp,
                       lambda: tdcc.TdccSession().connect("A123456789", "placeholder-password")):
            with self.assertRaises(tdcc.TdccUserError) as error:
                action()
            self.assertEqual(error.exception.status, 429)
        self.assertEqual(t.calls.count("AU015"), 3)
        self.assertEqual(t.calls.count("AU001"), 1)
        self.assertFalse(self.session.status()["awaitingOtp"])

    def test_resend_throttle_persists_across_restart(self) -> None:
        self._script({"CM001": [ok()], "AU001": [ok({"isDiffDevice": "Y"})], "AU013": [ok(), ok(), ok(), ok()]})
        self.session.connect("A123456789", "pw")
        with self.assertRaises(tdcc.TdccUserError) as ctx:
            self.session.resend_otp()  # 60 秒內
        self.assertEqual(ctx.exception.status, 429)
        # 把時間撥回去：三次之後 15 分鐘內不能再寄
        state = json.loads(tdcc.STATE_PATH.read_text(encoding="utf-8"))
        state["otpSentAt"] = [time.time() - 500, time.time() - 400, time.time() - 300]
        tdcc.STATE_PATH.write_text(json.dumps(state), encoding="utf-8")
        with self.assertRaises(tdcc.TdccUserError):
            self.session.resend_otp()
        # 節流狀態在檔案裡：新的 session 物件（模擬重載）也看得到
        fresh = tdcc.TdccSession()
        self.assertIsNotNone(fresh.status()["otpResendAvailableAt"])

    def test_challenge_lost_after_restart_becomes_needs_action(self) -> None:
        self._script({"CM001": [ok()], "AU001": [ok({"isDiffDevice": "Y"})], "AU013": [ok()]})
        self.session.connect("A123456789", "pw")
        fresh = tdcc.TdccSession()  # 重載：記憶體裡的 challenge 沒了
        self.assertEqual(fresh.status()["status"], "needs_action")
        with self.assertRaises(tdcc.TdccUserError) as ctx:
            fresh.submit_otp("123456")
        self.assertEqual(ctx.exception.status, 410)

    # ---------- 背景查詢 ----------

    def test_accounts_without_session_needs_verification(self) -> None:
        with self.assertRaises(tdcc.TdccUserError) as ctx:
            self.session.settlement_accounts("salt")
        self.assertEqual(ctx.exception.code, "TDCC_NEEDS_VERIFICATION")

    def test_accounts_uses_token_and_never_logs_in(self) -> None:
        t = self._script({"CM001": [ok()], "AU001": [ok({"isDiffDevice": "N"}, token="t1")], "tsp/TSP006": [ok(TSP006, token="t-rot")]})
        self.session.connect("A123456789", "pw")
        accts = self.session.settlement_accounts("salt")
        self.assertEqual(accts[0]["balance"], 100.0)
        self.assertEqual(t.calls, ["CM001", "AU001", "tsp/TSP006"])
        self.assertEqual(json.loads(self.store.items["tdcc.session"])["tokenId"], "t-rot")
        self.assertIsNotNone(self.session.status()["lastSyncAt"])

    def test_expired_session_clears_token_and_does_not_retry(self) -> None:
        t = self._script({"CM001": [ok()], "AU001": [ok({}, token="t1")], "tsp/TSP006": [ok(code="D0006")], "AU013": [ok()]})
        self.session.connect("A123456789", "pw")
        with self.assertRaises(tdcc.TdccUserError) as ctx:
            self.session.settlement_accounts("salt")
        self.assertEqual(ctx.exception.code, "TDCC_NEEDS_VERIFICATION")
        self.assertNotIn("tdcc.session", self.store.items)
        self.assertEqual(t.calls.count("AU001"), 1)
        self.assertEqual(t.calls.count("AU013"), 0)
        self.assertEqual(self.session.status()["status"], "needs_action")

    def test_d9993_and_d9998_mean_stale_token(self) -> None:
        """集保 App 3.3.8 改版後，舊 token 回 D9993／D9998：當成過期，清 token、不自動重登。"""
        for code, endpoint, query in (
            ("D9993", "tsp/TSP006", lambda: self.session.settlement_accounts("salt")),
            ("D9998", "TR001", self.session.stock_holdings),
        ):
            with self.subTest(code=code):
                t = self._script({"CM001": [ok()], "AU001": [ok({}, token="t1")], endpoint: [ok(code=code)], "AU013": [ok()]})
                self.session.connect("A123456789", "pw")
                with self.assertRaises(tdcc.TdccUserError) as ctx:
                    query()
                self.assertEqual(ctx.exception.code, "TDCC_NEEDS_VERIFICATION")
                self.assertNotIn("tdcc.session", self.store.items)
                self.assertEqual(t.calls, ["CM001", "AU001", endpoint])
                status = self.session.status()
                self.assertEqual(status["status"], "needs_action")
                self.assertEqual(status["lastErrorCode"], code)

    def test_protocol_shape_change_marks_broken_until_rev_bump(self) -> None:
        self._script({"CM001": [ok()], "AU001": [ok({}, token="t1")], "tsp/TSP006": [ok({"unexpected": 1})]})
        self.session.connect("A123456789", "pw")
        with self.assertRaises(tdcc.TdccUserError) as ctx:
            self.session.settlement_accounts("salt")
        self.assertEqual(ctx.exception.code, "BROKEN")
        self.assertEqual(self.session.status()["status"], "broken")
        with self.assertRaises(tdcc.TdccUserError) as ctx2:
            self.session.connect("A123456789", "pw")
        self.assertEqual(ctx2.exception.code, "BROKEN")
        with mock.patch.object(tc, "PROTOCOL_REV", tc.PROTOCOL_REV + 1):
            self.assertEqual(self.session.status()["status"], "needs_action")

    def test_broken_pause_lifts_after_cooldown(self) -> None:
        self._script({"CM001": [ok()], "AU001": [ok({}, token="t1")], "tsp/TSP006": [ok({"unexpected": 1})]})
        self.session.connect("A123456789", "pw")
        with self.assertRaises(tdcc.TdccUserError):
            self.session.settlement_accounts("salt")
        state = json.loads(tdcc.STATE_PATH.read_text(encoding="utf-8"))
        self.assertIsNotNone(state["brokenAt"])
        state["brokenAt"] = time.time() - tdcc.bank_common.BROKEN_COOLDOWN - 1
        tdcc.STATE_PATH.write_text(json.dumps(state), encoding="utf-8")
        self.assertEqual(self.session.status()["status"], "needs_action")

    def test_server_busy_does_not_mark_broken_or_drop_token(self) -> None:
        self._script({"CM001": [ok()], "AU001": [ok({}, token="t1")], "tsp/TSP006": [(503, b""), ok(TSP006)]})
        self.session.connect("A123456789", "pw")
        with self.assertRaises(tdcc.TdccUserError) as ctx:
            self.session.settlement_accounts("salt")
        self.assertIn("稍後再試", str(ctx.exception))
        st = self.session.status()
        self.assertEqual(st["status"], "healthy")
        self.assertTrue(st["hasSession"])
        self.assertEqual(st["lastErrorCode"], "HTTP_503")
        self.assertEqual(self.session.settlement_accounts("salt")[0]["balance"], 100.0)

    def test_reconnect_needs_only_password(self) -> None:
        t = self._script({"CM001": [ok(), ok()], "AU001": [ok({}, token="t1"), ok({}, token="t2")]})
        self.session.connect("A123456789", "pw")
        dev = json.loads(self.store.items["tdcc.identity"])["deviceId"]
        st = self.session.connect("", "pw")
        self.assertEqual(st["status"], "healthy")
        self.assertEqual(json.loads(self.store.items["tdcc.identity"])["deviceId"], dev)
        self.assertEqual(t.calls.count("AU001"), 2)

    def test_first_connect_without_id_asks_for_identity(self) -> None:
        self._script({})
        with self.assertRaises(tdcc.TdccUserError) as ctx:
            self.session.connect(None, "pw")
        self.assertEqual(ctx.exception.code, "TDCC_NEEDS_IDENTITY")

    def test_disconnect_and_forget(self) -> None:
        self._script({"CM001": [ok()], "AU001": [ok({}, token="t1")]})
        self.session.connect("A123456789", "pw")
        st = self.session.disconnect()
        self.assertEqual(st["status"], "needs_action")
        self.assertTrue(st["configured"])
        self.assertFalse(st["hasSession"])
        st2 = self.session.disconnect(forget_device=True)
        self.assertEqual(st2["status"], "unconfigured")
        self.assertFalse(st2["configured"])
        self.assertEqual(self.store.items, {})

    def test_status_has_no_identifiers(self) -> None:
        self._script({"CM001": [ok()], "AU001": [ok({}, token="t1")]})
        self.session.connect("A123456789", "pw")
        dumped = json.dumps(self.session.status())
        self.assertNotIn("A123456789", dumped)
        self.assertNotIn("t1", dumped)


@unittest.skipUnless(tc.available(), "cryptography 未安裝")
class PrefetchTest(unittest.TestCase):
    """登入成功當下就抓快照：之後 token 死了，這次同步照樣用得到。"""

    _script = SessionTest._script
    tearDown = SessionTest.tearDown

    def setUp(self) -> None:
        SessionTest.setUp(self)  # type: ignore[arg-type]
        self._prefetch.stop()
        self._prefetch = mock.patch.object(tdcc, "PREFETCH_AFTER_LOGIN", True)
        self._prefetch.start()

    def test_login_fetches_balances_and_positions_once(self) -> None:
        t = self._script(
            {
                "CM001": [ok()],
                "AU001": [ok({"isDiffDevice": "N"}, token="t1")],
                "tsp/TSP006": [ok(TSP006, token="t2")],
                "TR001": [ok({"accountList": []})],
            }
        )
        st = self.session.connect("A123456789", "pw")
        self.assertIsNotNone(st["snapshotAt"])
        self.assertEqual(t.calls, ["CM001", "AU001", "tsp/TSP006", "TR001"])
        self.assertEqual(json.loads(self.store.items["tdcc.session"])["tokenId"], "t2")
        # 比對與套用都用快照，不再打集保
        self.assertEqual(self.session.settlement_accounts("salt")[0]["balance"], 100.0)
        self.session.settlement_accounts("salt")
        self.assertEqual(t.calls.count("tsp/TSP006"), 1)

    def test_snapshot_survives_dead_token(self) -> None:
        self._script({"CM001": [ok()], "AU001": [ok({}, token="t1")], "tsp/TSP006": [ok(TSP006)], "TR001": [ok({"accountList": []})]})
        self.session.connect("A123456789", "pw")
        secret_store.delete("tdcc.session")  # 集保閒置登出：token 沒了
        self.assertEqual(self.session.settlement_accounts("salt")[0]["balance"], 100.0)

    def test_expired_snapshot_falls_back_to_token(self) -> None:
        t = self._script({"CM001": [ok()], "AU001": [ok({}, token="t1")], "tsp/TSP006": [ok(TSP006), ok(code="T8000")], "TR001": [ok({"accountList": []})]})
        self.session.connect("A123456789", "pw")
        self.session._snapshot["at"] -= tdcc.bank_common.SNAPSHOT_TTL + 1  # type: ignore[index]
        with self.assertRaises(tdcc.TdccUserError) as ctx:
            self.session.settlement_accounts("salt")
        self.assertEqual(ctx.exception.code, "TDCC_NEEDS_VERIFICATION")
        self.assertIn("重新登入", str(ctx.exception))
        self.assertEqual(t.calls.count("AU001"), 1)  # 絕不自動重登

    def test_prefetch_failure_does_not_fail_login(self) -> None:
        self._script({"CM001": [ok()], "AU001": [ok({}, token="t1")], "tsp/TSP006": [(503, b"")]})
        st = self.session.connect("A123456789", "pw")
        self.assertEqual(st["status"], "healthy")
        self.assertIsNone(st["snapshotAt"])

    def test_otp_login_also_prefetches(self) -> None:
        self._script(
            {
                "CM001": [ok()],
                "AU001": [ok({"isDiffDevice": "Y"}, token="t1")],
                "AU013": [ok()],
                "AU015": [ok({"isMobileValid": "Y"}, token="t2")],
                "tsp/TSP006": [ok(TSP006)],
                "TR001": [ok({"accountList": []})],
            }
        )
        self.session.connect("A123456789", "pw")
        st = self.session.submit_otp("123456")
        self.assertIsNotNone(st["snapshotAt"])

    def test_disconnect_drops_snapshot(self) -> None:
        self._script({"CM001": [ok()], "AU001": [ok({}, token="t1")], "tsp/TSP006": [ok(TSP006)], "TR001": [ok({"accountList": []})]})
        self.session.connect("A123456789", "pw")
        self.session.disconnect()
        with self.assertRaises(tdcc.TdccUserError):
            self.session.settlement_accounts("salt")


if __name__ == "__main__":
    unittest.main()
