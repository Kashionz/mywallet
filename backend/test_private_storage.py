"""Unix 私有儲存不依賴 umask，並修正保留的遷移副本。"""
import os
import stat
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import portfolio
import settings


@unittest.skipUnless(os.name == "posix", "Unix 權限只在 Unix 驗證")
class PrivateStorageTest(unittest.TestCase):
    def mode(self, path): return stat.S_IMODE(path.stat().st_mode)

    def test_config_portfolio_temps_and_backups_are_private_under_open_umask(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            previous = os.umask(0)
            try:
                with patch.object(portfolio, "DATA_PATH", root / "data/portfolio.json"), patch.object(portfolio, "BACKUP_DIR", root / "data/backups"), patch.object(settings, "CONFIG_PATH", root / "config.ini"):
                    settings.save_section("fubon", {"password": "placeholder-password"})
                    portfolio.save(portfolio.EMPTY)
                    # 內容相同的第二次存檔會直接略過、不留備份；換一點內容才會真的寫一份備份
                    portfolio.save({**portfolio.EMPTY, "targets": {"stock": 60, "cash": 40}})
                self.assertEqual(self.mode(root / "config.ini"), 0o600)
                self.assertEqual(self.mode(root / "data"), 0o700)
                self.assertEqual(self.mode(root / "data/backups"), 0o700)
                for path in (root / "data").rglob("*"):
                    self.assertEqual(self.mode(path), 0o700 if path.is_dir() else 0o600)
                self.assertEqual(list(root.rglob("*.tmp")), [])
            finally:
                os.umask(previous)

    def test_migration_repairs_source_destination_and_retained_backups(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp) / "backend"
            data = base / "data/backups"
            data.mkdir(parents=True)
            (base / "config.ini").write_text("[fubon]\npassword=placeholder\n")
            (data / "old.json").write_text("{}")
            (base / "config.ini").chmod(0o644)
            (data / "old.json").chmod(0o644)
            destination = Path(temp) / "private"
            with patch.object(settings, "BASE_DIR", base), patch.dict(os.environ, {"MYWALLET_DATA_DIR": str(destination)}):
                settings.migrate_legacy_data_dir()
            for path in (base / "config.ini", data / "old.json", destination / "config.ini", destination / "backups/old.json"):
                self.assertEqual(self.mode(path), 0o600)
            self.assertEqual(self.mode(destination), 0o700)
