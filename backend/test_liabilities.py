"""還款流水帳適配器的單元測試：python -m unittest test_liabilities -v"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import liabilities
import portfolio

SEED = {
    "version": 1,
    "stocks": [],
    "cash": [{"id": "c1", "institution": "台銀", "currency": "TWD", "amount": 100000.0}],
    "liabilities": [
        {
            "id": "lia-card",
            "kind": "card",
            "institution": "國泰 CUBE 卡",
            "currency": "TWD",
            "balance": 8000.0,
            "rate": 0.0,
            "monthlyPayment": 0.0,
            "dueDay": 15,
            "cashId": "c1",
            "note": "",
        }
    ],
    "targets": {"stock": 70, "cash": 30},
}


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self._pf, self._bk = portfolio.DATA_PATH, portfolio.BACKUP_DIR
        self._rp = liabilities.DATA_PATH
        portfolio.DATA_PATH = root / "portfolio.json"
        portfolio.BACKUP_DIR = root / "backups"
        liabilities.DATA_PATH = root / "repayments.jsonl"
        portfolio.DATA_PATH.write_text(json.dumps(SEED), encoding="utf-8")

    def tearDown(self):
        portfolio.DATA_PATH, portfolio.BACKUP_DIR = self._pf, self._bk
        liabilities.DATA_PATH = self._rp
        self.tmp.cleanup()


class TestRecord(Base):
    def test_record_moves_cash_and_balance_and_appends_row(self):
        out = liabilities.record(
            {"liabilityId": "lia-card", "cashId": "c1", "amount": 8000, "date": "2026-08-15"}
        )
        self.assertEqual(out["repayment"]["principal"], 8000.0)
        data = portfolio.load()
        self.assertEqual(data["cash"][0]["amount"], 92000.0)
        self.assertEqual(data["liabilities"][0]["balance"], 0.0)
        self.assertEqual(liabilities.load()["summary"]["count"], 1)

    def test_record_rejects_over_balance(self):
        with self.assertRaises(liabilities.LiabilityError):
            liabilities.record({"liabilityId": "lia-card", "cashId": "c1", "amount": 9000})
        # 失敗不得留下半套：現金與餘額都不能動
        data = portfolio.load()
        self.assertEqual(data["cash"][0]["amount"], 100000.0)
        self.assertEqual(data["liabilities"][0]["balance"], 8000.0)
        self.assertEqual(liabilities.load()["summary"]["count"], 0)


class TestUpdateDelete(Base):
    def test_update_reverses_then_applies(self):
        first = liabilities.record(
            {"liabilityId": "lia-card", "cashId": "c1", "amount": 3000, "date": "2026-08-15"}
        )
        liabilities.update(
            first["repayment"]["id"],
            {"liabilityId": "lia-card", "cashId": "c1", "amount": 5000, "date": "2026-08-15"},
        )
        data = portfolio.load()
        self.assertEqual(data["cash"][0]["amount"], 95000.0)
        self.assertEqual(data["liabilities"][0]["balance"], 3000.0)
        rows = liabilities.load()["repayments"]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["amount"], 5000.0)
        self.assertEqual(rows[0]["id"], first["repayment"]["id"])

    def test_delete_removes_row_but_restores_nothing(self):
        first = liabilities.record(
            {"liabilityId": "lia-card", "cashId": "c1", "amount": 3000, "date": "2026-08-15"}
        )
        liabilities.delete(first["repayment"]["id"])
        self.assertEqual(liabilities.load()["summary"]["count"], 0)
        data = portfolio.load()
        self.assertEqual(data["cash"][0]["amount"], 97000.0)
        self.assertEqual(data["liabilities"][0]["balance"], 5000.0)

    def test_delete_unknown_raises(self):
        with self.assertRaises(liabilities.LiabilityError):
            liabilities.delete("rep-nope")

    def test_update_unknown_raises(self):
        with self.assertRaises(liabilities.LiabilityError):
            liabilities.update(
                "rep-nope", {"liabilityId": "lia-card", "cashId": "c1", "amount": 100}
            )


class TestReplaceAll(Base):
    def test_replace_all_overwrites_file(self):
        liabilities.record({"liabilityId": "lia-card", "cashId": "c1", "amount": 1000})
        liabilities.replace_all([{"id": "rep-x", "date": "2026-01-01", "amount": 5}])
        rows = liabilities.load()["repayments"]
        self.assertEqual([r["id"] for r in rows], ["rep-x"])

    def test_replace_all_rejects_non_list(self):
        with self.assertRaises(liabilities.LiabilityError):
            liabilities.replace_all({"nope": 1})


class TestRows(Base):
    def test_rows_returns_plain_list(self):
        liabilities.record({"liabilityId": "lia-card", "cashId": "c1", "amount": 1000})
        self.assertEqual(len(liabilities.rows()), 1)

    def test_preview_does_not_write(self):
        out = liabilities.preview({"liabilityId": "lia-card", "cashId": "c1", "amount": 1000})
        self.assertEqual(out["balanceAfter"], 7000.0)
        self.assertEqual(portfolio.load()["liabilities"][0]["balance"], 8000.0)
        self.assertEqual(liabilities.load()["summary"]["count"], 0)


if __name__ == "__main__":
    unittest.main()
