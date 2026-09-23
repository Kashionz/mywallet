"""ctbc_client：PIN 加密對 node-forge 產的 golden vector、封包 header、確認流程、白名單。"""

from __future__ import annotations

import json
import unittest

import ctbc_client as cc

# node-forge（上游用的函式庫）以固定亂數 0x07 跑同一段 makeEncryptPINClear 得到的值
FORGE_RND = lambda n: bytes([7]) * n  # noqa: E731
FORGE_CIPHER_HEX = "3c0431f9f6ca5978793b07b34f69c5d7d7d8bc58542962d373069f4631e33807"


class FakeTransport:
    def __init__(self, script: list) -> None:
        self.script = list(script)
        self.calls: list[tuple[str, dict, dict | None]] = []

    def __call__(self, url, headers, body):
        parsed = json.loads(body.decode("utf-8")) if body else None
        self.calls.append((url, headers, parsed))
        item = self.script.pop(0)
        status, res_headers, payload = item if len(item) == 3 else (item[0], {}, item[1])
        return status, res_headers, json.dumps(payload).encode("utf-8")


BOOT = [
    (200, {"access_token": "acc"}),
    (200, {"statusCode": "0000"}),
    (200, {"x-auth-token": "xa1"}, {"success": True, "token": "t1", "rsData": {"seed": "s1"}}),
]


@unittest.skipUnless(cc.available(), "cryptography 未安裝")
class PinTest(unittest.TestCase):
    def test_matches_forge_golden_vector(self) -> None:
        out = cc.encrypt_pin("demo-user", rnd=FORGE_RND)
        cipher_hex, wrapped = out.split("|")
        self.assertEqual(cipher_hex, FORGE_CIPHER_HEX)
        self.assertEqual(len(wrapped), 512)  # RSA-2048 → 256 bytes → 512 hex

    def test_plaintext_not_in_output_and_random_each_time(self) -> None:
        a = cc.encrypt_pin("secret-pw")
        b = cc.encrypt_pin("secret-pw")
        self.assertNotEqual(a, b)
        self.assertNotIn("secret", a)
        with self.assertRaises(cc.CtbcError):
            cc.encrypt_pin("")


@unittest.skipUnless(cc.available(), "cryptography 未安裝")
class SessionTest(unittest.TestCase):
    def test_bootstrap_and_login_headers(self) -> None:
        t = FakeTransport(BOOT + [(200, {"code": "0000", "token": "t2", "rsData": {}})])
        s = cc.CtbcSession("11111111-2222-3333-4444-555555555555", transport=t, clock=lambda: 1_700_000_000.0)
        s.bootstrap()
        s.login("A123456789", "user01", "pw")
        self.assertTrue(s.logged_in)
        url0, h0, _ = t.calls[0]
        self.assertIn("/oauth/token?grant_type=client_credentials", url0)
        _, h_hs, body_hs = t.calls[2]
        self.assertEqual(h_hs["X-Request-Type"], "handshakewb")
        self.assertEqual(h_hs["Authorization"], "Bearer acc")
        self.assertEqual(h_hs["deviceCode"], "11111111-2222-3333-4444-555555555555")
        self.assertEqual(len(h_hs["checksum"]), 64)
        url_l, h_l, body_l = t.calls[3]
        self.assertEqual(url_l, cc.RESOURCE_ENDPOINT)
        self.assertEqual(h_l["x-auth-token"], "xa1")
        self.assertEqual(h_l["X-Request-Type"], "preLogin")
        self.assertNotIn("X-Requested-With", h_l)  # token 已不是 mfpInit
        self.assertEqual(body_l["token"], "t1")
        self.assertEqual(body_l["seed"], "s1")
        self.assertEqual(body_l["resource"], cc.LOGIN_RESOURCE)
        rq = body_l["rqData"]
        self.assertEqual(rq["custId"], "A123456789")  # 身分證明文（跟 App 一樣）
        self.assertNotIn("user01", json.dumps(rq))
        self.assertNotIn("pw", rq["pin"])
        self.assertIn("|", rq["pin"])

    def test_duplicate_login_is_a_user_confirm_not_auto_resend(self) -> None:
        t = FakeTransport(BOOT + [(200, {"code": "0000", "rsData": {"dupLoginCheckTimestamp": "20260923"}})])
        s = cc.CtbcSession("dev", transport=t)
        s.bootstrap()
        with self.assertRaises(cc.CtbcConfirmRequired) as ctx:
            s.login("A", "u", "p")
        self.assertEqual(ctx.exception.kind, "duplicate-login")
        self.assertEqual(len(t.calls), 4)  # 沒有自動重送
        self.assertFalse(s.logged_in)
        # 使用者確認後重送一次，帶時間戳
        t.script.append((200, {"code": "0000", "rsData": {}}))
        s.login("A", "u", "p", confirm={"kind": "duplicate-login", "timestamp": "20260923"})
        self.assertEqual(t.calls[-1][2]["rqData"]["dupLoginCheckTimestamp"], "20260923")
        self.assertTrue(s.logged_in)

    def test_login_attempt_cap(self) -> None:
        t = FakeTransport(BOOT + [(200, {"code": "0000", "rsData": {}})] * 3)
        s = cc.CtbcSession("dev", transport=t)
        s.bootstrap()
        s.login("A", "u", "p")
        s.logged_in = False
        s.login("A", "u", "p")
        with self.assertRaises(cc.CtbcError) as ctx:
            s.login("A", "u", "p")
        self.assertEqual(ctx.exception.code, "LOGIN_ATTEMPTS")

    def test_verification_codes_and_flags(self) -> None:
        t = FakeTransport(BOOT + [(200, {"code": "4002", "rsData": {}})])
        s = cc.CtbcSession("dev", transport=t)
        s.bootstrap()
        with self.assertRaises(cc.CtbcVerificationRequired):
            s.login("A", "u", "p")
        t2 = FakeTransport(BOOT + [(200, {"code": "0000", "rsData": {"needBindDevice": True}})])
        s2 = cc.CtbcSession("dev", transport=t2)
        s2.bootstrap()
        with self.assertRaises(cc.CtbcVerificationRequired):
            s2.login("A", "u", "p")

    def test_resource_whitelist_and_failure_codes(self) -> None:
        t = FakeTransport(BOOT)
        s = cc.CtbcSession("dev", transport=t)
        s.bootstrap()
        with self.assertRaises(cc.CtbcError) as ctx:
            s.resource("/twrbm-transfer/xx001/010", {})
        self.assertEqual(ctx.exception.code, "FORBIDDEN_RESOURCE")
        t.script.append((200, {"code": "1234", "message": "系統維護中"}))
        with self.assertRaises(cc.CtbcError) as ctx2:
            s.deposit_overview()
        self.assertEqual(ctx2.exception.code, "1234")
        # 8888 在非登入資源視為成功
        t.script.append((200, {"code": "8888", "rsData": {"x": 1}}))
        self.assertEqual(s.deposit_overview()["rsData"], {"x": 1})

    def test_no_write_resources_in_module(self) -> None:
        import re
        from pathlib import Path

        src = Path(cc.__file__).read_text(encoding="utf-8")
        for r in cc.RESOURCES:
            self.assertIsNone(re.search(r"transfer|remit|pay|轉帳|繳費", r, re.I), r)
        self.assertNotIn("/twrbm-transfer", src)

    def test_http_and_json_errors_are_protocol(self) -> None:
        t = FakeTransport([(500, {})])
        with self.assertRaises(cc.CtbcError) as ctx:
            cc.CtbcSession("dev", transport=t).bootstrap()
        self.assertTrue(ctx.exception.is_protocol)


if __name__ == "__main__":
    unittest.main()
