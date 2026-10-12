"""自架工具不覆蓋資料、不洩漏機密，備份保持二進位與原子完成。"""
import contextlib
import importlib.util
import io
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("selfhost", Path(__file__).with_name("selfhost.py"))
selfhost = importlib.util.module_from_spec(spec)
spec.loader.exec_module(selfhost)


def values():
    return dict(BASE_URL="https://home.example.ts.net", ALLOWED_EMAIL="owner@example.com",
                GOOGLE_CLIENT_ID="placeholder.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET="placeholder-secret",
                SESSION_SECRET="s" * 48, AGENT_TOKEN_HASH="a" * 64, POSTGRES_PASSWORD="p" * 48,
                SELFHOST_PORT="18756", BOT_PORT="18757")


class SelfhostTest(unittest.TestCase):
    def test_config_rejects_placeholders_http_bad_password_and_bad_port(self):
        selfhost.validate(values())
        for key, value in [("BASE_URL", "http://home.example"), ("BASE_URL", "https://home.example/path"),
                           ("GOOGLE_CLIENT_SECRET", "__填寫__"), ("POSTGRES_PASSWORD", "bad@password"),
                           ("SELFHOST_PORT", "875"), ("SELFHOST_PORT", "not-a-port"), ("AGENT_TOKEN_HASH", "not-a-hash"),
                           ("BOT_PORT", "875"), ("BOT_PORT", "not-a-port"), ("BOT_PORT", "18756"),
                           ("BOT_BASE_URL", "http://bot.example.ts.net:8443"),
                           ("BOT_BASE_URL", "https://bot.example.ts.net:8443/mcp"),
                           ("BOT_BASE_URL", "https://home.example.ts.net"),
                           ("BOT_OAUTH_REDIRECT_HOSTS", "https://grok.com"), ("BOT_OAUTH_REDIRECT_HOSTS", "grok.com, x.ai")]:
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                selfhost.validate({**values(), key: value})
        selfhost.validate({**values(), "BOT_BASE_URL": "https://home.example.ts.net:8443",
                           "BOT_OAUTH_REDIRECT_HOSTS": "grok.com,x.ai"})
        # 舊的設定檔沒有 BOT_PORT：用預設值，但預設值也不能撞到主服務。
        legacy = {key: value for key, value in values().items() if key != "BOT_PORT"}
        selfhost.validate(legacy)
        with self.assertRaises(ValueError):
            selfhost.validate({**legacy, "SELFHOST_PORT": "18757"})

    def test_initialization_never_overwrites_existing_config_or_prints_secrets(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / ".env"
            output = io.StringIO()
            with patch.object(selfhost.getpass, "getpass", side_effect=["placeholder-secret", "a" * 64, ""]), contextlib.redirect_stdout(output):
                selfhost.initialize(path, "https://home.example.ts.net", "owner@example.com", "placeholder.apps.googleusercontent.com")
            original = path.read_bytes()
            selfhost.validate(selfhost.read_env(path))
            if os.name == "posix":
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertNotIn("placeholder-secret", output.getvalue())
            with patch.object(selfhost.getpass, "getpass", side_effect=["different-secret", "b" * 64, ""]), self.assertRaises(FileExistsError):
                selfhost.initialize(path, "https://home.example.ts.net", "owner@example.com", "placeholder.apps.googleusercontent.com")
            self.assertEqual(path.read_bytes(), original)

    def test_binary_backup_has_no_password_in_command(self):
        payload = b"PGDMP\x00\xff\r\n\x80"
        def dump(command, *, stdout, check):
            stdout.write(payload)
            self.assertIn("--format=custom", command)
            self.assertFalse(any("password" in argument.lower() for argument in command))
        with tempfile.TemporaryDirectory() as temp, patch.object(selfhost.subprocess, "run", side_effect=dump), contextlib.redirect_stdout(io.StringIO()):
            path = selfhost.backup(["docker", "compose"], Path(temp) / "backups")
            self.assertEqual(path.read_bytes(), payload)
            if os.name == "posix":
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
                self.assertEqual(path.parent.stat().st_mode & 0o777, 0o700)
            self.assertEqual(list(path.parent.glob("*.partial")), [])

    def test_failed_backup_is_not_left_as_a_complete_file(self):
        def fail(command, *, stdout, check):
            stdout.write(b"partial")
            raise subprocess.CalledProcessError(1, command)
        with tempfile.TemporaryDirectory() as temp, patch.object(selfhost.subprocess, "run", side_effect=fail):
            directory = Path(temp) / "backups"
            with self.assertRaises(subprocess.CalledProcessError):
                selfhost.backup(["docker", "compose"], directory)
            self.assertEqual(list(directory.iterdir()), [])

    def test_restore_requires_confirmation_and_custom_format(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "backup.dump"
            path.write_bytes(b"not-an-archive")
            with patch.object(selfhost.subprocess, "run") as run:
                for confirmed in (False, True):
                    with self.assertRaises(ValueError):
                        selfhost.restore([], path, confirmed)
                run.assert_not_called()

    def test_restore_refuses_running_app_or_existing_tables(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "backup.dump"
            path.write_bytes(b"PGDMPplaceholder")
            for responses in (["app-container"], ["bot-container"], ["", "1"]):
                with patch.object(selfhost.subprocess, "check_output", side_effect=responses) as check, patch.object(selfhost.subprocess, "run") as run:
                    with self.assertRaises(ValueError):
                        selfhost.restore([], path, True)
                    run.assert_not_called()
                    # bot 也會寫資料庫，檢查「還在跑的服務」時不能漏掉它
                    self.assertEqual(check.call_args_list[0].args[0][-2:], ["app", "bot"])

    def test_compose_publishes_only_loopback_and_keeps_secrets_from_bot(self):
        text = selfhost.COMPOSE.read_text(encoding="utf-8")
        published = re.findall(r'^\s+- "([^"]*:8080)"$', text, re.MULTILINE)
        self.assertEqual(published, ["127.0.0.1:${SELFHOST_PORT:-18756}:8080", "127.0.0.1:${BOT_PORT:-18757}:8080"])
        bot = text.split("\n  bot:\n", 1)[1].split("\nnetworks:\n", 1)[0]
        self.assertIn("app.bot_app:app", bot)
        for secret in ("GOOGLE_CLIENT_SECRET", "SESSION_SECRET", "AGENT_TOKEN_HASH", "OPENAI_API_KEY"):
            self.assertNotIn(secret, bot)
        for hardening in ("read_only: true", "cap_drop: [ALL]", "no-new-privileges:true", "healthcheck:", "logging: *logging"):
            self.assertIn(hardening, bot)

    def test_restore_into_empty_db_is_atomic_and_does_not_start_app(self):
        payload = b"PGDMP\x00\xff"
        def restore(command, *, stdin, check):
            self.assertEqual(stdin.read(), payload)
            self.assertIn("--single-transaction", command)
            self.assertIn("--exit-on-error", command)
            self.assertNotIn("--clean", command)
            self.assertNotIn("up", command)
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "backup.dump"
            path.write_bytes(payload)
            with patch.object(selfhost.subprocess, "check_output", side_effect=["", "0"]), patch.object(selfhost.subprocess, "run", side_effect=restore), contextlib.redirect_stdout(io.StringIO()):
                selfhost.restore([], path, True)

    def test_compose_project_cannot_inject_command_flags(self):
        with self.assertRaises(ValueError):
            selfhost.compose_args(Path(".env"), "--other-project")


if __name__ == "__main__":
    unittest.main()
