"""家用主機設定、啟動與二進位備份；不讀桌面版券商設定。"""
from __future__ import annotations

import argparse
import getpass
import os
from pathlib import Path
import re
import secrets
import subprocess
from datetime import datetime, timezone
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
HOME = ROOT / "cloud" / "selfhost"
COMPOSE = HOME / "compose.yaml"
REQUIRED = ("BASE_URL", "ALLOWED_EMAIL", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET",
            "SESSION_SECRET", "AGENT_TOKEN_HASH", "POSTGRES_PASSWORD")


def read_env(path: Path) -> dict[str, str]:
    """接受範本與初始化工具產生的單行 dotenv，不執行 shell 展開。"""
    values = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        key, separator, value = line.partition("=")
        if not separator:
            raise ValueError("設定檔含無效行")
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        values[key.strip()] = value
    return values


def validate(values: dict[str, str]) -> None:
    missing = [key for key in REQUIRED if not values.get(key) or values[key].startswith("__")]
    if missing:
        raise ValueError("請完成設定：" + "、".join(missing))
    url = urlsplit(values["BASE_URL"])
    if (url.scheme != "https" or not url.hostname or url.username or url.password
            or url.path not in ("", "/") or url.query or url.fragment):
        raise ValueError("BASE_URL 必須是沒有路徑與帳密的 HTTPS 網址")
    if "@" not in values["ALLOWED_EMAIL"] or values["ALLOWED_EMAIL"] == "you@example.com":
        raise ValueError("請設定自己的登入白名單")
    if len(values["SESSION_SECRET"]) < 32:
        raise ValueError("SESSION_SECRET 長度至少 32 字元")
    if not re.fullmatch(r"[a-fA-F0-9]{64}", values["AGENT_TOKEN_HASH"]):
        raise ValueError("AGENT_TOKEN_HASH 必須是 64 位 SHA-256 十六進位字串")
    if not re.fullmatch(r"[A-Za-z0-9_-]{32,}", values["POSTGRES_PASSWORD"]):
        raise ValueError("POSTGRES_PASSWORD 請使用初始化工具產生的 URL 安全密碼")
    ports = {key: values.get(key) or default for key, default in (("SELFHOST_PORT", "18756"), ("BOT_PORT", "18757"))}
    for key, port in ports.items():
        if not re.fullmatch(r"[0-9]+", port) or not 1024 <= int(port) <= 65535:
            raise ValueError(f"{key} 必須在 1024 到 65535 之間")
    # 兩個 port 的暴露範圍不同（私人 Serve／公開 Funnel），撞在一起就分不開了。
    if int(ports["SELFHOST_PORT"]) == int(ports["BOT_PORT"]):
        raise ValueError("BOT_PORT 不可與 SELFHOST_PORT 相同")
    bot_url = values.get("BOT_BASE_URL", "")
    if bot_url:
        url = urlsplit(bot_url)
        if (url.scheme != "https" or not url.hostname or url.username or url.password
                or url.path not in ("", "/") or url.query or url.fragment):
            raise ValueError("BOT_BASE_URL 必須是沒有路徑與帳密的 HTTPS 網址")
        # 主服務的網址只在私人網路；把它填成 bot 的對外網址等於宣告兩者是同一個入口。
        if bot_url.rstrip("/") == values["BASE_URL"].rstrip("/"):
            raise ValueError("BOT_BASE_URL 不可與 BASE_URL 相同")
    hosts = values.get("BOT_OAUTH_REDIRECT_HOSTS", "")
    if hosts and not re.fullmatch(r"[A-Za-z0-9.-]+(,[A-Za-z0-9.-]+)*", hosts):
        raise ValueError("BOT_OAUTH_REDIRECT_HOSTS 必須是逗號分隔的主機名稱")


def initialize(path: Path, base_url: str | None, email: str | None, client_id: str | None) -> None:
    if path.exists() or path.is_symlink():
        raise FileExistsError("既有設定檔不覆寫")
    values = read_env(HOME / ".env.example")
    values["BASE_URL"] = base_url or input("正式 HTTPS 網址：").strip()
    values["ALLOWED_EMAIL"] = email or input("允許登入的 Google email：").strip()
    values["GOOGLE_CLIENT_ID"] = client_id or input("Google OAuth Client ID：").strip()
    values["GOOGLE_CLIENT_SECRET"] = getpass.getpass("既有 Google OAuth Client Secret（不顯示）：").strip()
    values["AGENT_TOKEN_HASH"] = getpass.getpass("既有 AGENT_TOKEN_HASH（不顯示）：").strip()
    previous_session = getpass.getpass("既有 SESSION_SECRET（留空產生新金鑰，瀏覽器需重新登入）：").strip()
    values["SESSION_SECRET"] = previous_session or secrets.token_urlsafe(48)
    values["POSTGRES_PASSWORD"] = secrets.token_urlsafe(48)
    validate(values)
    if any(any(char in value for char in "'\r\n\x00") for value in values.values()):
        raise ValueError("設定值不可含單引號或換行")
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as stream:
        stream.write("# 家用主機私有設定，請勿提交或傳送。\n")
        stream.writelines(f"{key}='{value}'\n" for key, value in values.items())
    print(f"已建立設定檔：{path}（未輸出機密）")


def compose_args(env_path: Path, project: str) -> list[str]:
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", project):
        raise ValueError("專案名稱只能使用小寫英數、底線與連字號")
    return ["docker", "compose", "--project-name", project, "--env-file", str(env_path), "--file", str(COMPOSE)]


def database_command(base: list[str], *command: str) -> list[str]:
    return [*base, "exec", "-T", "db", *command]


def backup(base: list[str], directory: Path) -> Path:
    if directory.is_symlink():
        raise ValueError("備份目錄不可是符號連結")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if os.name == "posix":
        directory.chmod(0o700)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    path = directory / f"mywallet-{stamp}.dump"
    partial = path.with_suffix(".partial")
    fd = os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        # 直接以二進位寫檔，避開 Windows PowerShell 舊版重新編碼 stdout 的問題。
        with os.fdopen(fd, "wb") as stream:
            subprocess.run(database_command(base, "pg_dump", "-U", "mywallet", "-d", "mywallet", "--format=custom", "--no-owner", "--no-privileges"), stdout=stream, check=True)
        partial.replace(path)
    finally:
        partial.unlink(missing_ok=True)
    print(f"已完成備份：{path}")
    return path


def restore(base: list[str], path: Path, confirmed: bool) -> None:
    if not confirmed:
        raise ValueError("還原需加 --confirm-restore，且目標資料庫必須是空的")
    with path.open("rb") as stream:
        if stream.read(5) != b"PGDMP":
            raise ValueError("請提供 pg_dump custom 格式的備份")
    # bot 服務也會寫同一個資料庫，一併檢查。
    active = subprocess.check_output([*base, "ps", "--status", "running", "--quiet", "app", "bot"], text=True).strip()
    if active:
        raise ValueError("請先停止目標 app 與 bot，避免還原時寫入資料")
    count = subprocess.check_output(database_command(base, "psql", "-U", "mywallet", "-d", "mywallet", "-At", "-c", "SELECT count(*) FROM pg_tables WHERE schemaname='public'"), text=True).strip()
    if count != "0":
        raise ValueError("目標資料庫已有資料；請使用新的 Compose 專案還原，工具不覆蓋既有資料")
    with path.open("rb") as stream:
        subprocess.run(database_command(base, "pg_restore", "-U", "mywallet", "-d", "mywallet", "--single-transaction", "--exit-on-error", "--no-owner", "--no-privileges"), stdin=stream, check=True)
    print("還原完成；尚未啟動 app，請驗證後再切換正式連線")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path, default=HOME / ".env")
    parser.add_argument("--project-name", default="mywallet-home")
    commands = parser.add_subparsers(dest="command", required=True)
    init = commands.add_parser("init", help="互動建立私有設定；既有檔案不覆寫")
    init.add_argument("--base-url")
    init.add_argument("--email")
    init.add_argument("--google-client-id")
    commands.add_parser("check", help="只驗證設定與 Compose，不啟動服務")
    commands.add_parser("up", help="建置並啟動家用主機服務")
    dump = commands.add_parser("backup", help="建立私有 PostgreSQL custom 備份")
    dump.add_argument("--directory", type=Path, default=HOME / "backups")
    load = commands.add_parser("restore", help="只還原到空資料庫；不覆蓋既有資料")
    load.add_argument("file", type=Path)
    load.add_argument("--confirm-restore", action="store_true")
    args = parser.parse_args()
    try:
        env_path = args.env_file.resolve()
        if args.command == "init":
            initialize(env_path, args.base_url, args.email, args.google_client_id)
            return 0
        values = read_env(env_path)
        validate(values)
        if os.name == "posix" and env_path.stat().st_mode & 0o077:
            raise ValueError("設定檔權限過寬；請先 chmod 600 設定檔")
        base = compose_args(env_path, args.project_name)
        subprocess.run([*base, "config", "--quiet"], check=True)
        if args.command == "check":
            print("設定與 Compose 檢查通過（未啟動服務、未輸出機密）")
        elif args.command == "up":
            subprocess.run([*base, "up", "--build", "--detach", "--wait"], check=True)
        elif args.command == "backup":
            backup(base, args.directory.absolute())
        elif args.command == "restore":
            restore(base, args.file.resolve(), args.confirm_restore)
        return 0
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        # 不回顯外部命令的完整參數或環境內容。
        print(str(exc) if isinstance(exc, ValueError) else "操作失敗，請檢查檔案、Docker 狀態與服務是否已啟動")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
