"""本機 AI 分析歷史測試。"""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import ai_history


class AiHistoryTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.path_patch = patch.object(
            ai_history, "DATA_PATH", Path(self.temp.name) / "ai_analyses.json"
        )
        self.path_patch.start()

    def tearDown(self) -> None:
        self.path_patch.stop()
        self.temp.cleanup()

    @staticmethod
    def result(index: int) -> dict:
        return {
            "summary": f"摘要 {index}",
            "riskLevel": "medium",
            "highlights": [],
            "suggestions": [],
            "disclaimer": "僅供參考",
            "model": "test-model",
        }

    def test_save_and_load_latest_first(self) -> None:
        first = ai_history.save(self.result(1))
        second = ai_history.save(self.result(2))
        loaded = ai_history.load()

        self.assertTrue(first["id"].startswith("aia-"))
        self.assertTrue(first["createdAt"].endswith("Z"))
        self.assertEqual([row["id"] for row in loaded["analyses"]], [second["id"], first["id"]])
        self.assertNotIn("portfolio", ai_history.DATA_PATH.read_text("utf-8"))

    def test_keeps_only_twenty_records(self) -> None:
        for index in range(25):
            ai_history.save(self.result(index))

        loaded = ai_history.load(limit=99)
        self.assertEqual(loaded["count"], 20)
        self.assertEqual(len(loaded["analyses"]), 20)
        self.assertEqual(loaded["analyses"][0]["summary"], "摘要 24")


if __name__ == "__main__":
    unittest.main()
