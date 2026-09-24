"""routers/export：只存前端給的檔案，檔名與大小收緊、不覆蓋既有檔案。"""

from __future__ import annotations

import base64
import tempfile
import unittest
from pathlib import Path

from fastapi import HTTPException

from routers import export as api

NAME = "mywallet-data-export-2026-09-24.json"


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


class SaveExportTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        api.TARGET_DIR = Path(self._tmp.name)

    def tearDown(self) -> None:
        api.TARGET_DIR = None
        self._tmp.cleanup()

    def test_writes_file_and_returns_full_path(self) -> None:
        out = api.save_export({"fileName": NAME, "contentBase64": b64(b'{"a":1}')})
        path = Path(out["path"])
        self.assertEqual(path.read_bytes(), b'{"a":1}')
        self.assertEqual(path.parent, Path(self._tmp.name))
        self.assertEqual(out["fileName"], NAME)

    def test_never_overwrites(self) -> None:
        first = api.save_export({"fileName": NAME, "contentBase64": b64(b"1")})
        second = api.save_export({"fileName": NAME, "contentBase64": b64(b"2")})
        self.assertEqual(Path(first["path"]).read_bytes(), b"1")
        self.assertEqual(Path(second["path"]).name, "mywallet-data-export-2026-09-24 (2).json")

    def test_rejects_paths_and_other_names(self) -> None:
        for bad in ("../x.json", r"C:\x.json", "mywallet-data-export-2026-09-24.exe", "evil.zip", ""):
            with self.subTest(bad=bad), self.assertRaises(HTTPException) as ctx:
                api.save_export({"fileName": bad, "contentBase64": b64(b"x")})
            self.assertEqual(ctx.exception.status_code, 400)
        self.assertEqual(list(Path(self._tmp.name).iterdir()), [])

    def test_rejects_bad_or_empty_content(self) -> None:
        for bad in ("***", ""):
            with self.subTest(bad=bad), self.assertRaises(HTTPException):
                api.save_export({"fileName": NAME, "contentBase64": bad})

    def test_size_cap(self) -> None:
        big = b64(b"0" * (api.MAX_BYTES + 1))
        with self.assertRaises(HTTPException) as ctx:
            api.save_export({"fileName": NAME, "contentBase64": big})
        self.assertEqual(ctx.exception.status_code, 413)

    def test_zip_allowed(self) -> None:
        out = api.save_export({"fileName": "mywallet-data-export-2026-09-24.zip", "contentBase64": b64(b"PK")})
        self.assertTrue(out["path"].endswith(".zip"))


if __name__ == "__main__":
    unittest.main()
