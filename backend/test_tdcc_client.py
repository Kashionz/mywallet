"""tdcc_client：加密對 golden vector、簽章與送出是同一份 bytes、端點白名單、OTP 與登入閘門。"""

from __future__ import annotations

import base64
import json
import re
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

import requests

import tdcc_client as tc

GOLDEN = json.loads((Path(__file__).parent / "fixtures" / "tdcc_golden.json").read_text(encoding="utf-8"))
FIXED = datetime(2026, 9, 23, 8, 15, 0, 123000, tzinfo=timezone.utc)


class FakeTransport:
    def __init__(self, responses: list[tuple[int, dict] | Exception]) -> None:
        self.responses = list(responses)
        self.calls: list[tuple[str, dict, bytes]] = []

    def __call__(self, url: str, headers: dict, body: bytes) -> tuple[int, bytes]:
        self.calls.append((url, headers, body))
        item = self.responses.pop(0)
        if isinstance(item, Exception):
            raise item
        status, payload = item
        return status, json.dumps(payload, ensure_ascii=False).encode("utf-8")


def ok(body: dict | None = None, token: str | None = None, code: str = "0000") -> tuple[int, dict]:
    header: dict = {"returnCode": code, "returnMsg": "ok"}
    if token:
        header["tokenID"] = token
    return 200, {"responseHeader": header, "responseBody": body or {}}


@unittest.skipUnless(tc.available(), "cryptography 未安裝")
class GoldenVectorTest(unittest.TestCase):
    def test_timestamp_format(self) -> None:
        self.assertEqual(tc.timestamp(FIXED), GOLDEN["ts"])

    def test_key_derivation(self) -> None:
        self.assertEqual(tc.derive_key(GOLDEN["ts"], GOLDEN["devType"]), GOLDEN["key"])
        self.assertEqual(len(tc.derive_key("20260101T000000000Z", "Android:14")), 32)

    def test_aes_matches_upstream(self) -> None:
        key = GOLDEN["key"]
        self.assertEqual(tc.aes_encrypt(key, GOLDEN["userId"]), GOLDEN["userIdCipher"])
        self.assertEqual(tc.aes_encrypt(key, GOLDEN["password"]), GOLDEN["loginCodeCipher"])

    def test_iv_is_ascii_zeros_not_null_bytes(self) -> None:
        self.assertEqual(tc.AES_IV, b"0000000000000000")
        self.assertNotEqual(tc.AES_IV, bytes(16))

    def test_signature_and_sequence(self) -> None:
        self.assertEqual(tc.signature(GOLDEN["bodyJson"].encode("utf-8")), GOLDEN["signature"])
        self.assertEqual(tc.signature(GOLDEN["ts"].encode("ascii")), GOLDEN["emptySignature"])
        self.assertEqual(tc.sequence(GOLDEN["ts"]), GOLDEN["sequence"])

    def test_login_envelope_bytes_match_upstream(self) -> None:
        """整個 AU001 封包：加密欄位、body JSON、header 的 sequence/signature 全部對上。"""
        t = FakeTransport([ok(token="tok-2")])
        c = tc.TdccClient("devid0123456789ab", "Android:14", "SM-G991B", token_id="tok-1", transport=t, clock=lambda: FIXED)
        c.login(GOLDEN["userId"], GOLDEN["password"])
        url, headers, body = t.calls[0]
        self.assertEqual(url, tc.BASE_URL + "AU001")
        self.assertEqual(headers["User-Agent"], "okhttp/4.9.3")
        env = json.loads(body.decode("utf-8"))
        self.assertEqual(json.dumps(env["requestBody"], separators=(",", ":"), ensure_ascii=False), GOLDEN["bodyJson"])
        self.assertEqual(env["requestHeader"]["signature"], GOLDEN["signature"])
        self.assertEqual(env["requestHeader"]["sequence"], GOLDEN["sequence"])
        self.assertEqual(env["requestHeader"]["tokenID"], "tok-1")
        self.assertEqual(env["requestHeader"]["devID"], "devid0123456789ab")
        # 明文不在封包裡
        self.assertNotIn(GOLDEN["userId"], body.decode("utf-8"))
        self.assertNotIn("p@ss", body.decode("utf-8"))
        # 回應的 tokenID 被採用
        self.assertEqual(c.token_id, "tok-2")

    def test_empty_body_signs_timestamp(self) -> None:
        t = FakeTransport([ok({"tokenID": "init"})])
        c = tc.TdccClient("dev", transport=t, clock=lambda: FIXED)
        c.initial_token()
        env = json.loads(t.calls[0][2].decode("utf-8"))
        self.assertEqual(env["requestBody"], {})
        self.assertEqual(env["requestHeader"]["signature"], GOLDEN["emptySignature"])
        self.assertEqual(c.token_id, "init")


class GuardTest(unittest.TestCase):
    def test_transport_network_failures_have_recoverable_error_codes(self) -> None:
        for failure, code in (
            (requests.exceptions.ReadTimeout("timed out"), "NETWORK_TIMEOUT"),
            (requests.exceptions.ConnectionError("unreachable"), "NETWORK_ERROR"),
        ):
            with self.subTest(code=code), mock.patch.object(requests, "post", side_effect=failure):
                with self.assertRaises(tc.TdccError) as ctx:
                    tc._requests_transport(tc.BASE_URL + "CM001", {}, b"{}")
                self.assertEqual(ctx.exception.code, code)
                self.assertFalse(ctx.exception.is_protocol)

    def test_server_busy_is_transient_not_protocol(self) -> None:
        for status in (500, 502, 503, 429):
            with self.subTest(status=status):
                t = FakeTransport([(status, {})])
                with self.assertRaises(tc.TdccError) as ctx:
                    tc.TdccClient("dev", transport=t).bank_balances()
                self.assertTrue(ctx.exception.is_transient)
                self.assertFalse(ctx.exception.is_protocol)

    def test_endpoint_whitelist_has_no_write_or_history_endpoints(self) -> None:
        for ep in tc.ENDPOINTS:
            self.assertIsNone(re.search(r"transfer|payment|pay|remit|TSP007|TR002|TR087", ep, re.I), ep)
        src = Path(tc.__file__).read_text(encoding="utf-8")
        for forbidden in ("tsp/TSP007", '"TR002"', '"TR087"'):
            self.assertNotIn(forbidden, src)

    def test_unknown_endpoint_never_hits_transport(self) -> None:
        t = FakeTransport([])
        c = tc.TdccClient("dev", transport=t)
        with self.assertRaises(tc.TdccError) as ctx:
            c._post("TSP007", {})
        self.assertEqual(ctx.exception.code, "FORBIDDEN_ENDPOINT")
        self.assertEqual(t.calls, [])

    @unittest.skipUnless(tc.available(), "cryptography 未安裝")
    def test_otp_send_requires_user_trigger(self) -> None:
        t = FakeTransport([])
        c = tc.TdccClient("dev", transport=t)
        with self.assertRaises(tc.TdccError) as ctx:
            c.request_email_otp("A123456789", user_triggered=False)
        self.assertEqual(ctx.exception.code, "OTP_NOT_USER_TRIGGERED")
        with self.assertRaises(tc.TdccError):
            c.request_mobile_otp("A123456789", user_triggered=False)
        self.assertEqual(t.calls, [])

    @unittest.skipUnless(tc.available(), "cryptography 未安裝")
    def test_login_attempt_cap(self) -> None:
        t = FakeTransport([ok(), ok(), ok()])
        c = tc.TdccClient("dev", transport=t)
        c.max_login_attempts = 1
        c.login("A123456789", "x")
        with self.assertRaises(tc.TdccError) as ctx:
            c.login("A123456789", "x")
        self.assertEqual(ctx.exception.code, "LOGIN_ATTEMPTS")
        self.assertEqual(len(t.calls), 1)

    def test_non_0000_raises_with_code(self) -> None:
        t = FakeTransport([ok(code="D0006")])
        c = tc.TdccClient("dev", transport=t)
        with self.assertRaises(tc.TdccError) as ctx:
            c.bank_balances()
        self.assertTrue(ctx.exception.session_expired)

    def test_http_error_and_bad_json_are_protocol_errors(self) -> None:
        t = FakeTransport([(404, {})])
        with self.assertRaises(tc.TdccError) as ctx:
            tc.TdccClient("dev", transport=t).bank_balances()
        self.assertTrue(ctx.exception.is_protocol)

        def bad(url, headers, body):
            return 200, b"<html>maintenance</html>"

        with self.assertRaises(tc.TdccError) as ctx2:
            tc.TdccClient("dev", transport=bad).bank_balances()
        self.assertEqual(ctx2.exception.code, "BAD_JSON")

    def test_dumps_matches_js_stringify(self) -> None:
        self.assertEqual(tc.dumps({"a": "中", "b": 1}), '{"a":"中","b":1}'.encode("utf-8"))

    def test_base64_no_newlines(self) -> None:
        self.assertNotIn("\n", tc.signature(b"x" * 1000))
        self.assertNotIn("\n", base64.b64encode(b"y" * 100).decode())


if __name__ == "__main__":
    unittest.main()
