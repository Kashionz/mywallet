"""secret_store：記憶體後端往返（CI）、Windows 上的真實 DPAPI 往返與密文不含明文。"""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

import secret_store as ss


class MemoryTest(unittest.TestCase):
    def setUp(self) -> None:
        ss.use_backend(ss.MemoryBackend())

    def tearDown(self) -> None:
        ss.use_backend(None)
        ss._backend_resolved = False

    def test_roundtrip_delete(self) -> None:
        self.assertTrue(ss.available())
        ss.put("k", {"a": "中文", "n": 1})
        self.assertEqual(ss.get("k"), {"a": "中文", "n": 1})
        ss.delete("k")
        self.assertIsNone(ss.get("k"))

    def test_unavailable_raises_on_put_and_returns_none_on_get(self) -> None:
        ss.use_backend(None)
        self.assertFalse(ss.available())
        with self.assertRaises(ss.SecretStoreUnavailable):
            ss.put("k", {})
        self.assertIsNone(ss.get("k"))


@unittest.skipUnless(sys.platform == "win32", "DPAPI 只有 Windows")
class DpapiTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self._dir = ss.SECRETS_DIR
        ss.SECRETS_DIR = Path(self._tmp.name) / "secrets"
        ss.use_backend(ss._DpapiBackend())

    def tearDown(self) -> None:
        ss.SECRETS_DIR = self._dir
        ss.use_backend(None)
        ss._backend_resolved = False
        self._tmp.cleanup()

    def test_roundtrip_and_ciphertext_is_opaque(self) -> None:
        ss.put("tdcc.identity", {"userId": "A123456789", "deviceId": "deadbeefdeadbeef"})
        blob = (ss.SECRETS_DIR / "tdcc.identity.dpapi").read_bytes()
        self.assertNotIn(b"A123456789", blob)
        self.assertNotIn(b"deadbeef", blob)
        self.assertEqual(ss.get("tdcc.identity")["userId"], "A123456789")
        # entropy 綁 name：換個名字讀同一份密文要失敗
        (ss.SECRETS_DIR / "other.dpapi").write_bytes(blob)
        self.assertIsNone(ss.get("other"))
        ss.delete("tdcc.identity")
        self.assertIsNone(ss.get("tdcc.identity"))


if __name__ == "__main__":
    unittest.main()
