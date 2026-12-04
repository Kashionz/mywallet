"""使用者個人資料（顯示名稱＋頭像）：本機快取、驗證規則與雲端轉送／降級。

python -m unittest test_profile -v
"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi import HTTPException

import cloud_proxy
import profile_logic
import runtime
import user_profile
from routers import profile as profile_api

PNG = "data:image/png;base64,iVBORw0KGgo="
JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
DEFAULT = {"displayName": "", "avatar": "", "updatedAt": None}


class _TempProfile(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / "profile.json"
        self.path_patch = mock.patch.object(user_profile, "PROFILE_PATH", self.path)
        self.path_patch.start()

    def tearDown(self) -> None:
        self.path_patch.stop()
        self.temp.cleanup()


class ProfileLogicTest(unittest.TestCase):
    def test_name_is_trimmed_and_limited_to_24_code_points(self) -> None:
        self.assertEqual(profile_logic.parse_display_name("  小明  "), "小明")
        # emoji 是一個 code point；24 個剛好可以
        self.assertEqual(len(profile_logic.parse_display_name("😀" * 24)), 24)
        # 前後空白不算在 24 字內
        self.assertEqual(profile_logic.parse_display_name(" " + "字" * 24 + " "), "字" * 24)
        with self.assertRaises(profile_logic.ProfileError):
            profile_logic.parse_display_name("字" * 25)
        with self.assertRaises(profile_logic.ProfileError):
            profile_logic.parse_display_name(123)
        with self.assertRaises(profile_logic.ProfileError):
            profile_logic.parse_display_name(None)

    def test_avatar_accepts_only_small_image_data_urls(self) -> None:
        for ok in ("", PNG, JPEG, "data:image/webp;base64,UklGRg=="):
            self.assertEqual(profile_logic.parse_avatar(ok), ok)
        too_long = "data:image/png;base64," + "A" * profile_logic.MAX_AVATAR_LENGTH
        for bad in (
            "https://example.com/a.png",
            "data:image/gif;base64,R0lGOD==",
            "data:image/svg+xml;base64,PHN2Zz4=",
            "data:image/png;base64,abc def",
            PNG + "\n",
            too_long,
            None,
            42,
        ):
            with self.assertRaises(profile_logic.ProfileError, msg=repr(bad)[:40]):
                profile_logic.parse_avatar(bad)
        exact = "data:image/png;base64,"
        exact += "A" * (profile_logic.MAX_AVATAR_LENGTH - len(exact))
        self.assertEqual(profile_logic.parse_avatar(exact), exact)

    def test_parse_update_keeps_only_present_known_keys(self) -> None:
        self.assertEqual(
            profile_logic.parse_update({"displayName": " A ", "email": "x", "updatedAt": "y"}),
            {"displayName": "A"},
        )
        self.assertEqual(profile_logic.parse_update({}), {})
        for bad in ([], "name", None, 3):
            with self.assertRaises(profile_logic.ProfileError):
                profile_logic.parse_update(bad)


class LocalProfileTest(_TempProfile):
    def test_defaults_when_never_set(self) -> None:
        self.assertEqual(profile_api.get_profile(), DEFAULT)

    def test_corrupt_file_reads_as_defaults(self) -> None:
        self.path.write_text("{nope", "utf-8")
        self.assertEqual(user_profile.load(), DEFAULT)

    def test_partial_update_and_clear_avatar(self) -> None:
        first = user_profile.update({"displayName": "  小明 ", "avatar": PNG})
        self.assertEqual((first["displayName"], first["avatar"]), ("小明", PNG))
        self.assertTrue(first["updatedAt"].endswith("Z"))
        self.assertEqual(json.loads(self.path.read_text("utf-8")), first)

        renamed = user_profile.update({"displayName": "大明"})
        self.assertEqual((renamed["displayName"], renamed["avatar"]), ("大明", PNG))

        cleared = user_profile.update({"avatar": ""})
        self.assertEqual((cleared["displayName"], cleared["avatar"]), ("大明", ""))
        self.assertEqual(user_profile.load(), cleared)

    def test_empty_update_is_a_noop(self) -> None:
        self.assertEqual(user_profile.update({"other": 1}), DEFAULT)
        self.assertFalse(self.path.exists())


class ProfileRouteTest(_TempProfile):
    """`PUT /api/profile` 的三條路：本機、雲端轉送、舊雲端降級成本機。"""

    class Ready:
        cloud_ready = True
        cloud_base_url = "https://cloud.example"
        cloud_agent_token = "tok"
        cloud_enabled = True

    class Off:
        cloud_ready = False
        cloud_enabled = False
        cloud_base_url = ""
        cloud_agent_token = ""

    def setUp(self) -> None:
        super().setUp()
        self._cfg = runtime.CFG
        runtime.CFG = self.Off()  # type: ignore[assignment]

    def tearDown(self) -> None:
        runtime.CFG = self._cfg
        super().tearDown()

    def assert_400(self, body) -> None:
        with self.assertRaises(HTTPException) as ctx:
            profile_api.update_profile(body)
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertTrue(ctx.exception.detail)

    # ── 未啟用雲端 ────────────────────────────────────────────────────────

    def test_cloud_off_writes_locally(self) -> None:
        with mock.patch.object(runtime, "cloud_write") as write:
            out = profile_api.update_profile({"displayName": "小明", "avatar": PNG})
        write.assert_not_called()
        self.assertEqual((out["displayName"], out["avatar"]), ("小明", PNG))
        self.assertEqual(profile_api.get_profile(), out)

        out = profile_api.update_profile({"avatar": ""})
        self.assertEqual((out["displayName"], out["avatar"]), ("小明", ""))

    def test_validation_errors_are_400(self) -> None:
        self.assert_400(["not", "an", "object"])
        self.assert_400({"displayName": "字" * 25})
        self.assert_400({"displayName": 5})
        self.assert_400({"avatar": "https://example.com/a.png"})
        self.assert_400({"avatar": "data:image/gif;base64,R0lGOD=="})
        self.assertEqual(profile_api.get_profile(), DEFAULT)

    def test_invalid_body_never_reaches_the_cloud(self) -> None:
        runtime.CFG = self.Ready()  # type: ignore[assignment]
        with mock.patch.object(runtime, "cloud_write") as write:
            self.assert_400({"displayName": "字" * 25})
        write.assert_not_called()

    # ── 雲端轉送 ──────────────────────────────────────────────────────────

    def test_cloud_on_forwards_validated_changes_and_returns_cloud_profile(self) -> None:
        runtime.CFG = self.Ready()  # type: ignore[assignment]
        cloud_res = {"displayName": "小明", "avatar": "", "updatedAt": "2026-12-04T00:00:00.000Z"}
        with mock.patch.object(runtime, "cloud_write", return_value=cloud_res) as write:
            with mock.patch.object(runtime.AGENT, "pull_now") as pull:
                out = profile_api.update_profile({"displayName": "  小明 ", "junk": 1})
        write.assert_called_once_with("/api/profile", "PUT", {"displayName": "小明"})
        pull.assert_called_once()
        self.assertEqual(out, cloud_res)

    def test_pull_failure_still_caches_the_cloud_response(self) -> None:
        runtime.CFG = self.Ready()  # type: ignore[assignment]
        cloud_res = {"displayName": "小明", "avatar": PNG, "updatedAt": "2026-12-04T00:00:00.000Z"}
        with mock.patch.object(runtime, "cloud_write", return_value=cloud_res):
            with mock.patch.object(runtime.AGENT, "pull_now", side_effect=RuntimeError("down")):
                profile_api.update_profile({"displayName": "小明", "avatar": PNG})
        self.assertEqual(user_profile.load(), cloud_res)

    # ── 舊雲端（還沒部署 /api/profile）→ 改寫本機 ─────────────────────────

    def test_old_cloud_404_falls_back_to_local(self) -> None:
        runtime.CFG = self.Ready()  # type: ignore[assignment]
        missing = HTTPException(status_code=404, detail="Not Found")
        with mock.patch.object(runtime, "cloud_write", side_effect=missing):
            out = profile_api.update_profile({"displayName": "小明"})
        self.assertEqual(out["displayName"], "小明")
        self.assertEqual(user_profile.load()["displayName"], "小明")

    def test_old_cloud_405_falls_back_to_local(self) -> None:
        runtime.CFG = self.Ready()  # type: ignore[assignment]
        resp = mock.Mock()
        resp.status_code = 405
        resp.ok = False
        resp.content = b'{"detail":"Method Not Allowed"}'
        resp.json.return_value = {"detail": "Method Not Allowed"}
        resp.text = ""
        with mock.patch("requests.put", return_value=resp):
            out = profile_api.update_profile({"avatar": PNG})
        self.assertEqual(out["avatar"], PNG)
        self.assertEqual(user_profile.load()["avatar"], PNG)

    def test_other_cloud_errors_are_not_swallowed(self) -> None:
        runtime.CFG = self.Ready()  # type: ignore[assignment]
        for exc in (
            HTTPException(status_code=502, detail="連不上雲端：timeout"),
            HTTPException(status_code=400, detail="顯示名稱不可超過 24 個字"),
        ):
            with mock.patch.object(runtime, "cloud_write", side_effect=exc):
                with self.assertRaises(HTTPException) as ctx:
                    profile_api.update_profile({"displayName": "小明"})
            self.assertEqual(ctx.exception.status_code, exc.status_code)
        self.assertEqual(user_profile.load(), DEFAULT)


class CloudEndpointMissingTest(unittest.TestCase):
    """405 仍是一般的 502（既有端點不變），只是多了可以精準接住的型別。"""

    def setUp(self) -> None:
        self._cfg = runtime.CFG
        runtime.CFG = ProfileRouteTest.Ready()  # type: ignore[assignment]

    def tearDown(self) -> None:
        runtime.CFG = self._cfg

    def test_405_is_a_502_cloud_endpoint_missing(self) -> None:
        resp = mock.Mock()
        resp.status_code = 405
        resp.ok = False
        resp.content = b""
        resp.text = ""
        with mock.patch("requests.post", return_value=resp):
            with self.assertRaises(cloud_proxy.CloudEndpointMissing) as ctx:
                runtime.cloud_write("/api/stocks", "POST", {"version": 1})
        self.assertEqual(ctx.exception.status_code, 502)
        self.assertIn("雲端尚不支援", ctx.exception.detail)


if __name__ == "__main__":
    unittest.main()
