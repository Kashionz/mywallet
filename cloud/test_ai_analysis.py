"""雲端 AI 分析保存與讀取端點測試；模型呼叫一律 mock。"""

from __future__ import annotations

import unittest
from unittest.mock import patch

from _testenv import OWNER, forget_google, reset_db, use_google
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402


RESULT = {
    "summary": "整體配置尚可。",
    "riskLevel": "medium",
    "highlights": [],
    "suggestions": [],
    "disclaimer": "僅供參考。",
    "model": "test-model",
    "usage": {"total_tokens": 10},
}


class AiAnalysisEndpointTest(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)
        self.client.__enter__()
        reset_db()
        use_google(OWNER)
        self.client.get("/auth/callback", follow_redirects=False)

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)
        forget_google()

    def test_analysis_is_saved_and_restored(self) -> None:
        with patch("app.main.ai_analysis.analyze", return_value=RESULT):
            created = self.client.post("/api/ai/analyze")
        self.assertEqual(created.status_code, 200, created.text)
        record = created.json()
        self.assertTrue(record["id"].startswith("aia-"))
        self.assertIn("createdAt", record)

        listed = self.client.get("/api/ai/analyses").json()
        self.assertEqual(listed["count"], 1)
        self.assertEqual(listed["analyses"][0]["id"], record["id"])
        self.assertNotIn("portfolio", listed["analyses"][0])

    def test_history_requires_login(self) -> None:
        self.client.post("/auth/logout")
        self.assertEqual(self.client.get("/api/ai/analyses").status_code, 401)


if __name__ == "__main__":
    unittest.main()
