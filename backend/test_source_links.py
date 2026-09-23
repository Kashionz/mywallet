"""source_links sidecar：一對一、pending/unknown 對帳、unlink、稽核 log 壓縮。"""

from __future__ import annotations

import tempfile
import time
import unittest
from pathlib import Path

import source_links as sl


class SourceLinksTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self._paths = (sl.DATA_PATH, sl.LOG_PATH)
        sl._reset_for_tests(Path(self._tmp.name))

    def tearDown(self) -> None:
        sl.DATA_PATH, sl.LOG_PATH = self._paths
        self._tmp.cleanup()

    def test_salt_is_stable_once_written(self) -> None:
        a = sl.salt()
        b = sl.salt()
        self.assertEqual(a, b)
        self.assertEqual(len(a), 32)

    def test_bind_one_to_one(self) -> None:
        sl.bind("cash-a", "sinopac", "k1", "永豐")
        with self.assertRaises(ValueError):
            sl.bind("cash-b", "sinopac", "k1", "永豐")  # 同 key 綁第二列
        with self.assertRaises(ValueError):
            sl.bind("cash-a", "tdcc", "k2", "集保")  # 同列綁第二個來源
        # 同一組重綁是 no-op（保留 linkedAt）
        first = sl.load()["cash"]["cash-a"]["linkedAt"]
        sl.bind("cash-a", "sinopac", "k1", "永豐", state="active")
        self.assertEqual(sl.load()["cash"]["cash-a"]["linkedAt"], first)
        self.assertEqual(sl.links_for("sinopac")["cash-a"]["state"], "active")
        self.assertEqual(sl.links_for("tdcc"), {})

    def test_activate_and_touch(self) -> None:
        sl.bind("cash-a", "sinopac", "k1", "永豐")
        sl.activate({"cash-a": 123.0})
        ln = sl.load()["cash"]["cash-a"]
        self.assertEqual(ln["state"], "active")
        self.assertEqual(ln["lastAppliedAmount"], 123.0)
        t = ln["lastSyncedAt"]
        time.sleep(0.01)
        sl.touch_synced(["cash-a"])
        ln2 = sl.load()["cash"]["cash-a"]
        self.assertGreater(ln2["lastSyncedAt"], t)
        self.assertEqual(ln2["lastAppliedAmount"], 123.0)

    def test_reconcile_pending_and_unknown(self) -> None:
        sl.bind("cash-ok", "sinopac", "k1", "a")  # pending，列存在 → active
        sl.bind("cash-gone", "sinopac", "k2", "b")  # pending，列不存在、剛建立 → 留著
        sl.bind("cash-old", "sinopac", "k3", "c")
        data = sl.load()
        data["cash"]["cash-old"]["linkedAt"] = time.time() - sl.STALE_PENDING_SECONDS - 1
        sl.save(data)
        sl.bind("cash-unk", "sinopac", "k4", "d", state="unknown")

        out = sl.reconcile({"cash-ok"})
        self.assertEqual(out["cash-ok"]["state"], "active")
        self.assertEqual(out["cash-gone"]["state"], "pending")
        self.assertNotIn("cash-old", out)  # 過期殘留丟掉
        self.assertEqual(out["cash-unk"]["state"], "unknown")  # 不知道結果，留著
        # 下一次 pull 看到那列了 → active
        out2 = sl.reconcile({"cash-ok", "cash-unk"})
        self.assertEqual(out2["cash-unk"]["state"], "active")

    def test_drop_unlink_ignore(self) -> None:
        sl.bind("cash-a", "sinopac", "k1", "a")
        sl.drop(["cash-a"])
        self.assertEqual(sl.load()["cash"], {})
        sl.bind("cash-a", "sinopac", "k1", "a", state="active")
        self.assertTrue(sl.unlink("cash-a"))
        self.assertFalse(sl.unlink("cash-a"))
        sl.set_ignored("k9", True)
        self.assertEqual(sl.load()["ignored"], ["k9"])
        sl.set_ignored("k9", False)
        self.assertEqual(sl.load()["ignored"], [])

    def test_summary_shape(self) -> None:
        sl.bind("cash-a", "sinopac", "k1", "永豐", state="active")
        s = sl.summary()
        self.assertEqual(set(s["cash-a"]), {"source", "key", "label", "state", "lastSyncedAt", "lastAppliedAmount"})

    def test_log_append_and_compact(self) -> None:
        sl.append_log([{"at": 1, "cashId": "x"}])
        self.assertEqual(len(sl.read_log()), 1)
        sl.append_log([{"at": i} for i in range(sl.LOG_COMPACT_THRESHOLD + 10)])
        rows = sl.read_log()
        self.assertEqual(len(rows), sl.LOG_KEEP)
        self.assertEqual(rows[-1]["at"], sl.LOG_COMPACT_THRESHOLD + 9)

    def test_corrupt_file_falls_back_to_empty(self) -> None:
        sl.DATA_PATH.write_text("{not json", encoding="utf-8")
        self.assertEqual(sl.load()["cash"], {})


if __name__ == "__main__":
    unittest.main()
