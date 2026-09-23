"""玉山：加密（可解回原文）、登入封包、9017 走使用者確認、解析與遮罩、connector 快照。"""

from __future__ import annotations

import base64
import json
import tempfile
import unittest
from pathlib import Path

import esun
import esun_client as ec
import esun_logic as el
import secret_store
from bank_common import BankUserError

try:
    from cryptography.hazmat.primitives import padding, serialization
    from cryptography.hazmat.primitives.asymmetric import padding as apadding, rsa
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

    CRYPTO = True
except Exception:  # noqa: BLE001
    CRYPTO = False


def env(code="0000", rs=None, message="ok"):
    return {"rsStatus": {"code": code, "message": message}, "rsData": rs if rs is not None else {}}


class FakeTransport:
    """依 path 回應。記錄每次請求。"""

    def __init__(self, script: dict[str, list]) -> None:
        self.script = {k: list(v) for k, v in script.items()}
        self.calls: list[tuple[str, str, dict, Any]] = []

    def __call__(self, method, url, headers, body, cookies):
        path = url[len(ec.ORIGIN) :]
        parsed = json.loads(body.decode("utf-8")) if body else None
        self.calls.append((method, path, headers, parsed))
        queue = self.script.get(path) or []
        if not queue:
            raise AssertionError(f"unexpected {method} {path}")
        item = queue.pop(0)
        if isinstance(item, tuple):
            status, payload, res_headers, set_cookies = item
        else:
            status, payload, res_headers, set_cookies = 200, item, {"content-type": "application/json"}, {}
        body_bytes = payload.encode("utf-8") if isinstance(payload, str) else json.dumps(payload).encode("utf-8")
        return status, res_headers, body_bytes, set_cookies


from typing import Any  # noqa: E402


@unittest.skipUnless(CRYPTO, "cryptography 未安裝")
class CryptoTest(unittest.TestCase):
    def test_username_aes_roundtrip(self) -> None:
        key = b"k" * 32
        iv = b"i" * 16
        out = ec.encrypt_username("user01", base64.b64encode(key).decode(), base64.b64encode(iv).decode(), "F123")
        cipher_b64, factory = out.rsplit("__", 1)
        self.assertEqual(factory, "F123")
        dec = Cipher(algorithms.AES(key), modes.CBC(iv)).decryptor()
        padded = dec.update(base64.b64decode(cipher_b64)) + dec.finalize()
        un = padding.PKCS7(128).unpadder()
        self.assertEqual(un.update(padded) + un.finalize(), b"user01")

    def test_password_rsa_pkcs1_format_and_pem_variants(self) -> None:
        priv = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        pkcs1_pem = priv.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.PKCS1).decode()
        spki_pem = priv.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
        for pem in (pkcs1_pem, spki_pem):
            out = ec.encrypt_password("p@ss", "20260923", pem)
            length, b64 = out.split(",", 1)
            self.assertEqual(length, "4")
            self.assertEqual(priv.decrypt(base64.b64decode(b64), apadding.PKCS1v15()), b"p@ss20260923")


AES_KEY_B64 = base64.b64encode(b"k" * 32).decode()
IV_B64 = base64.b64encode(b"i" * 16).decode()


def _pem() -> str:
    priv = rsa.generate_private_key(public_exponent=65537, key_size=1024)
    return priv.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.PKCS1).decode()


def login_script(login_env, pem):
    return {
        ec.HOME_PATH: [(200, "<html/>", {"content-type": "text/html"}, {"JSESSIONID": "s1"})],
        ec.LOGIN_INIT_PATH: [(200, env(rs={"txn": "T1"}), {"content-type": "application/json", "txnduptoken": "dup1"}, {})],
        ec.AES_DATA_PATH: [env(rs={"publickey": AES_KEY_B64, "iv": IV_B64, "factory": "F1"})],
        ec.E2E_DATA_PATH: [env(rs={"publickey": pem, "timefactor": "20260923120000"})],
        ec.LOGIN_CHECK_PATH: [login_env],
    }


@unittest.skipUnless(CRYPTO, "cryptography 未安裝")
class SessionTest(unittest.TestCase):
    def test_login_sends_encrypted_fields_and_txnduptoken(self) -> None:
        pem = _pem()
        t = FakeTransport(login_script((200, env(rs={"targetTaskId": "X"}), {"content-type": "application/json"}, {"LOGINKEY": "L"}), pem))
        s = ec.EsunSession(transport=t, clock=lambda: 1_700_000_000.0)
        s.login("a123456789", "user01", "pw")
        self.assertTrue(s.logged_in)
        method, path, headers, body = t.calls[-1]
        self.assertEqual((method, path), ("POST", ec.LOGIN_CHECK_PATH))
        self.assertEqual(headers["txnduptoken"], "dup1")  # 從 initData 回應帶回來
        self.assertEqual(body["rqData"]["custid"], "A123456789")
        self.assertTrue(body["rqData"]["name"].endswith("__F1"))
        self.assertTrue(body["rqData"]["pxsswd"].startswith("2,"))
        self.assertNotIn("user01", json.dumps(body))
        self.assertNotIn("pw", body["rqData"]["pxsswd"])
        self.assertEqual(body["rqData"]["targetTaskId"], "T1")
        self.assertNotIn("duplicateLogin", body["rqData"])
        self.assertEqual(s.cookies.get("LOGINKEY"), "L")

    def test_duplicate_login_needs_user_confirm(self) -> None:
        pem = _pem()
        t = FakeTransport(login_script(env(code="9017", message="已在別處登入"), pem))
        s = ec.EsunSession(transport=t)
        with self.assertRaises(ec.EsunConfirmRequired):
            s.login("A", "u", "p")
        self.assertFalse(s.logged_in)
        # 使用者確認後重送一次
        for k, v in login_script(env(rs={"targetTaskId": "X"}), pem).items():
            t.script[k] = v
        s.login("A", "u", "p", confirm_duplicate=True)
        self.assertEqual(t.calls[-1][3]["rqData"]["duplicateLogin"], "Y")
        self.assertTrue(s.logged_in)
        with self.assertRaises(ec.EsunError) as ctx:
            s.login("A", "u", "p")
        self.assertEqual(ctx.exception.code, "LOGIN_ATTEMPTS")

    def test_non_json_means_session_lost(self) -> None:
        t = FakeTransport({ec.ACCOUNT_OVERVIEW_PATH: [(200, "<html>login</html>", {"content-type": "text/html"}, {})]})
        with self.assertRaises(ec.EsunError) as ctx:
            ec.EsunSession(transport=t).account_overview()
        self.assertEqual(ctx.exception.code, "NOT_JSON")

    def test_3018_is_empty_and_whitelist(self) -> None:
        t = FakeTransport({ec.CREDIT_CARD_OVERVIEW_PATH: [env(code="3018")]})
        s = ec.EsunSession(transport=t)
        self.assertEqual(s.credit_card_overview(), {})
        with self.assertRaises(ec.EsunError) as ctx:
            s._request("POST", "/fao01/fao01002/search/findTxDetails.json", b"{}")
        self.assertEqual(ctx.exception.code, "FORBIDDEN_PATH")


OVERVIEW = {
    "twDetails": [{"account": "0081234567890", "accountType": "401", "accountTypeName": "活期儲蓄存款", "aliasName": "薪轉", "amount": 12345.5, "currency": "TWD"}],
    "frDetails": [{"account": "0089876543210", "accountType": "A01", "name": "外幣綜合", "currencyList": [{"cur": "USD", "amount": 12.34}, {"cur": "JPY", "amount": 5000}]}],
}
CARD_OVERVIEW = {"trsam": 200000, "useam": 150000, "tamt": 8000, "mimpy": 800, "paydt": "01150805", "intdt": "01150720", "lstym": 11507, "bills": [{"bym6": 11507, "tamt": 8000, "mimpy": 800, "payam": 2000, "cucid": "TWD"}, {"bym6": 11506, "tamt": 5000, "payam": 5000}]}
CARD_DETAIL = {"creditCardList": [{"cardNo": "4311********1204", "cardNoDesc": "玉山 Pi 卡"}]}


class LogicTest(unittest.TestCase):
    def test_deposits(self) -> None:
        out = el.deposit_accounts(OVERVIEW, "s", "t")
        self.assertEqual(len(out), 3)
        self.assertEqual(out[0]["label"], "玉山銀行 薪轉 …7890")
        self.assertEqual(out[0]["balance"], 12345.5)
        self.assertEqual(out[1]["currency"], "USD")
        self.assertEqual(out[1]["balance"], 12.34)  # 外幣小數保留
        self.assertEqual(out[2]["label"], "玉山銀行 外幣綜合 …3210（JPY）")
        self.assertNotIn("0081234567890", json.dumps(out, ensure_ascii=False))
        self.assertNotEqual(out[1]["key"], out[2]["key"])

    def test_cards(self) -> None:
        out = el.credit_cards(CARD_OVERVIEW, CARD_DETAIL, "t")
        self.assertEqual(len(out), 1)
        c = out[0]
        self.assertEqual(c["remainingDue"], 6000.0)  # 8000 − 2000
        self.assertEqual(c["paymentDueDate"], "2026-08-05")
        self.assertEqual(c["statementClosingDate"], "2026-07-20")
        self.assertEqual(c["billingPeriod"], "2026-07")
        self.assertEqual(c["outstanding"], 50000.0)
        self.assertEqual(c["cards"], ["1204"])
        self.assertNotIn("4311", json.dumps(out))

    def test_no_cards_is_empty_and_shape_errors(self) -> None:
        self.assertEqual(el.credit_cards({}, {}, "t"), [])
        with self.assertRaises(el.EsunProtocolError):
            el.deposit_accounts({}, "s", "t")
        with self.assertRaises(el.EsunProtocolError):
            el.deposit_accounts({"twDetails": [{"account": "1"}]}, "s", "t")


@unittest.skipUnless(CRYPTO, "cryptography 未安裝")
class ConnectorTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.conn = esun._reset_for_tests(Path(self._tmp.name))
        self.store = secret_store.MemoryBackend()
        secret_store.use_backend(self.store)
        self._orig = esun.EsunSession
        test = self

        class Patched(ec.EsunSession):
            def __init__(self, *a, **kw):
                kw["transport"] = test.transport
                super().__init__(*a, **kw)

        esun.EsunSession = Patched  # type: ignore[assignment]

    def tearDown(self) -> None:
        esun.EsunSession = self._orig  # type: ignore[assignment]
        esun.CONNECTOR = esun.EsunConnector()
        secret_store.use_backend(None)
        secret_store._backend_resolved = False
        self._tmp.cleanup()

    def test_fetch_caches_snapshot_and_never_stores_password(self) -> None:
        pem = _pem()
        script = login_script(env(rs={"targetTaskId": "X"}), pem)
        script[ec.ACCOUNT_OVERVIEW_PATH] = [env(rs=OVERVIEW)]
        script[ec.CREDIT_CARD_OVERVIEW_PATH] = [env(rs=CARD_OVERVIEW)]
        script[ec.CREDIT_CARD_DETAIL_PATH] = [env(rs=CARD_DETAIL)]
        self.transport = FakeTransport(script)
        snap = self.conn.fetch("secret-pw", user_id="a123456789", account="user01", salt="s")
        self.assertEqual(len(snap["accounts"]), 3)
        self.assertEqual(snap["cards"][0]["remainingDue"], 6000.0)
        self.assertIs(self.conn.snapshot(), snap)
        self.assertNotIn(b"secret-pw", b"".join(self.store.items.values()))
        st = self.conn.status()
        self.assertTrue(st["configured"] and st["snapshotFresh"] and st["experimental"])

    def test_confirm_flow(self) -> None:
        pem = _pem()
        self.transport = FakeTransport(login_script(env(code="9017"), pem))
        with self.assertRaises(BankUserError) as ctx:
            self.conn.fetch("pw", user_id="A123456789", account="u", salt="s")
        self.assertEqual(ctx.exception.code, "ESUN_CONFIRM_REQUIRED")
        script = login_script(env(rs={"targetTaskId": "X"}), pem)
        script[ec.ACCOUNT_OVERVIEW_PATH] = [env(rs=OVERVIEW)]
        script[ec.CREDIT_CARD_OVERVIEW_PATH] = [env(rs=CARD_OVERVIEW)]
        script[ec.CREDIT_CARD_DETAIL_PATH] = [env(rs=CARD_DETAIL)]
        self.transport = FakeTransport(script)
        self.conn.fetch("pw", confirm=True, salt="s")
        self.assertEqual(self.transport.calls[-4][3]["rqData"]["duplicateLogin"], "Y")

    def test_without_snapshot_needs_query(self) -> None:
        with self.assertRaises(BankUserError) as ctx:
            self.conn.snapshot()
        self.assertEqual(ctx.exception.code, "ESUN_NEEDS_QUERY")


if __name__ == "__main__":
    unittest.main()
