"""券商「開啟 App 時自動登入」開關：只寫該券商區塊的 auto_login，不登入。"""

from __future__ import annotations

import configparser
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi import HTTPException

import runtime
import settings
from routers import providers as api


class SaveAutoLoginTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.path = Path(self._tmp.name) / "config.ini"
        self.path.write_text(
            "[sinopac]\napi_key = placeholder-key\nauto_login = false\n\n"
            "[fubon]\nauto_login = true\n",
            encoding="utf-8",
        )
        patcher = mock.patch.object(settings, "CONFIG_PATH", self.path)
        patcher.start()
        self.addCleanup(patcher.stop)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _read(self) -> configparser.ConfigParser:
        cp = configparser.ConfigParser(interpolation=None)
        cp.read(self.path, encoding="utf-8")
        return cp

    def test_only_touches_that_providers_auto_login(self) -> None:
        settings.save_auto_login("sinopac", True)
        cp = self._read()
        self.assertEqual(cp["sinopac"]["auto_login"], "true")
        self.assertEqual(cp["sinopac"]["api_key"], "placeholder-key")
        self.assertEqual(cp["fubon"]["auto_login"], "true")

        settings.save_auto_login("fubon", False)
        cp = self._read()
        self.assertEqual(cp["fubon"]["auto_login"], "false")
        self.assertEqual(cp["sinopac"]["auto_login"], "true")

    def test_rejects_other_providers(self) -> None:
        for bad in ("auto", "binance", "app", ""):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                settings.save_auto_login(bad, True)


class AutoLoginRouteTest(unittest.TestCase):
    def setUp(self) -> None:
        self.save = mock.patch.object(settings, "save_auto_login").start()
        self.reload = mock.patch.object(runtime, "reload_config").start()
        self.hub = mock.patch.object(runtime, "HUB").start()
        self.hub.status.return_value = {"providers": {}}
        self.addCleanup(mock.patch.stopall)

    def test_saves_and_reloads_without_logging_in(self) -> None:
        out = api.set_auto_login("sinopac", {"enabled": True})
        self.save.assert_called_once_with("sinopac", True)
        self.reload.assert_called_once()
        self.assertTrue(out["ok"])
        self.assertTrue(out["autoLogin"])
        self.hub.sinopac.login.assert_not_called()
        self.hub.fubon.login.assert_not_called()

    def test_unknown_provider_is_404(self) -> None:
        with self.assertRaises(HTTPException) as ctx:
            api.set_auto_login("yuanta", {"enabled": True})
        self.assertEqual(ctx.exception.status_code, 404)
        self.save.assert_not_called()

    def test_enabled_must_be_bool(self) -> None:
        for bad in ({}, {"enabled": "true"}, {"enabled": 1}, {"enabled": None}):
            with self.subTest(body=bad), self.assertRaises(HTTPException) as ctx:
                api.set_auto_login("sinopac", bad)
            self.assertEqual(ctx.exception.status_code, 400)
        self.save.assert_not_called()


if __name__ == "__main__":
    unittest.main()
