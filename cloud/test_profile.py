"""雲端使用者個人資料（顯示名稱＋頭像）：`GET`／`PUT /api/profile`、agent pull 與遷移匯入。

python -m unittest test_profile -v
"""

from __future__ import annotations

import unittest

from _testenv import AGENT_HEADERS, OWNER, forget_google, reset_db, use_google, with_import_version

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402

PNG = "data:image/png;base64,iVBORw0KGgo="
WEBP = "data:image/webp;base64,UklGRg=="
DEFAULT = {"displayName": "", "avatar": "", "updatedAt": None}
EMPTY_PORTFOLIO = {"stocks": [], "cash": []}


class ProfileEndpointTest(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)
        self.client.__enter__()
        reset_db()

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)
        forget_google()

    def login(self) -> None:
        use_google(OWNER)
        self.client.get("/auth/callback", follow_redirects=False)

    def put(self, body, **kwargs):
        return self.client.put("/api/profile", json=body, **kwargs)

    def test_defaults_when_never_set(self) -> None:
        self.login()
        r = self.client.get("/api/profile")
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json(), DEFAULT)

    def test_partial_updates(self) -> None:
        self.login()
        before = self.client.get("/api/snapshot").json()["version"]

        first = self.put({"displayName": "  小明  ", "avatar": PNG, "email": "ignored"})
        self.assertEqual(first.status_code, 200, first.text)
        body = first.json()
        self.assertEqual(set(body), {"displayName", "avatar", "updatedAt"})
        self.assertEqual((body["displayName"], body["avatar"]), ("小明", PNG))
        self.assertRegex(body["updatedAt"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$")

        renamed = self.put({"displayName": "大明"}).json()
        self.assertEqual((renamed["displayName"], renamed["avatar"]), ("大明", PNG))

        swapped = self.put({"avatar": WEBP}).json()
        self.assertEqual((swapped["displayName"], swapped["avatar"]), ("大明", WEBP))

        cleared = self.put({"avatar": ""}).json()
        self.assertEqual((cleared["displayName"], cleared["avatar"]), ("大明", ""))
        self.assertEqual(self.client.get("/api/profile").json(), cleared)

        # 個人資料不是持倉，不 bump version
        self.assertEqual(self.client.get("/api/snapshot").json()["version"], before)

    def test_empty_update_changes_nothing(self) -> None:
        self.login()
        r = self.put({"unknown": 1})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json(), DEFAULT)

    def test_validation(self) -> None:
        self.login()
        too_long_avatar = "data:image/png;base64," + "A" * 65536
        for bad in (
            {"displayName": "字" * 25},
            {"displayName": 12},
            {"displayName": None},
            {"avatar": "https://example.com/a.png"},
            {"avatar": "data:image/gif;base64,R0lGOD=="},
            {"avatar": "data:image/png;base64,not base64!"},
            {"avatar": too_long_avatar},
            ["not", "an", "object"],
            "string",
        ):
            r = self.put(bad)
            self.assertEqual(r.status_code, 400, f"{str(bad)[:40]} → {r.text[:80]}")
            self.assertTrue(r.json()["detail"])
        # 24 個字（含 emoji，以 code point 計）剛好可以
        ok = self.put({"displayName": "😀" * 24})
        self.assertEqual(ok.status_code, 200, ok.text)
        self.assertEqual(ok.json()["displayName"], "😀" * 24)

    def test_failed_validation_does_not_partially_write(self) -> None:
        self.login()
        r = self.put({"displayName": "小明", "avatar": "https://example.com/a.png"})
        self.assertEqual(r.status_code, 400)
        self.assertEqual(self.client.get("/api/profile").json(), DEFAULT)

    def test_auth(self) -> None:
        # 匿名：讀寫都不行
        self.assertEqual(self.client.get("/api/profile").status_code, 401)
        self.assertEqual(self.put({"displayName": "x"}).status_code, 401)
        self.assertEqual(
            self.client.get("/api/profile", headers={"Authorization": "Bearer wrong"}).status_code,
            401,
        )

        # agent（本機 App 轉送）可讀寫
        r = self.put({"displayName": "從桌面改"}, headers=AGENT_HEADERS)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(
            self.client.get("/api/profile", headers=AGENT_HEADERS).json()["displayName"],
            "從桌面改",
        )

        # session（瀏覽器）可讀寫，看到的是同一份
        self.login()
        self.assertEqual(self.client.get("/api/profile").json()["displayName"], "從桌面改")
        r = self.put({"displayName": "從網頁改"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(
            self.client.get("/api/profile", headers=AGENT_HEADERS).json()["displayName"],
            "從網頁改",
        )

    def test_google_login_does_not_overwrite_profile(self) -> None:
        """自訂名字不放在 User.name —— 那一欄每次登入都會被 Google 蓋回去。"""
        self.login()
        self.put({"displayName": "自己取的名字"})
        self.client.post("/auth/logout")
        self.login()
        self.assertEqual(self.client.get("/api/profile").json()["displayName"], "自己取的名字")

    def test_agent_pull_includes_profile(self) -> None:
        pull = self.client.get("/api/agent/portfolio", headers=AGENT_HEADERS).json()
        self.assertEqual(pull["profile"], DEFAULT)

        saved = self.put({"displayName": "小明", "avatar": PNG}, headers=AGENT_HEADERS).json()
        pull = self.client.get("/api/agent/portfolio", headers=AGENT_HEADERS).json()
        self.assertEqual(pull["profile"], saved)
        export = self.client.get("/api/agent/export", headers=AGENT_HEADERS).json()
        self.assertEqual(export["profile"], saved)

    def test_import_carries_profile(self) -> None:
        r = self.client.post(
            "/api/agent/import",
            headers=AGENT_HEADERS,
            json=with_import_version(
                self.client,
                {"portfolio": EMPTY_PORTFOLIO, "profile": {"displayName": "遷移", "avatar": PNG}},
            ),
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["profile"]["displayName"], "遷移")
        got = self.client.get("/api/profile", headers=AGENT_HEADERS).json()
        self.assertEqual((got["displayName"], got["avatar"]), ("遷移", PNG))

        # 不帶 profile 的匯入不動它
        r = self.client.post(
            "/api/agent/import", headers=AGENT_HEADERS, json=with_import_version(self.client, {"portfolio": EMPTY_PORTFOLIO})
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.assertIsNone(r.json()["profile"])
        self.assertEqual(self.client.get("/api/profile", headers=AGENT_HEADERS).json(), got)

    def test_import_rejects_invalid_profile(self) -> None:
        r = self.client.post(
            "/api/agent/import",
            headers=AGENT_HEADERS,
            json=with_import_version(
                self.client, {"portfolio": EMPTY_PORTFOLIO, "profile": {"displayName": "字" * 25}}
            ),
        )
        self.assertEqual(r.status_code, 400, r.text)
        self.assertEqual(self.client.get("/api/profile", headers=AGENT_HEADERS).json(), DEFAULT)


if __name__ == "__main__":
    unittest.main()
