"""用隔離的 Docker 專案實測 PostgreSQL、自架 HTTP、重啟與備份還原。"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import socket
import subprocess
import tempfile
import uuid
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import selfhost


def free_port() -> int:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def main() -> int:
    # namespace 只能由本次隨機 ID 產生；清理絕不使用正式自架專案名稱。
    namespace = f"mywallet-verify-{uuid.uuid4().hex[:10]}"
    projects = [namespace, f"{namespace}-restore"]
    token = "placeholder-selfhost-verification-agent"
    with tempfile.TemporaryDirectory(prefix="mywallet-selfhost-verify-") as temp:
        folder = Path(temp)
        config = selfhost.read_env(selfhost.HOME / ".env.example")
        config.update(BASE_URL="https://home.example.ts.net", ALLOWED_EMAIL="owner@example.com",
                      GOOGLE_CLIENT_ID="placeholder.apps.googleusercontent.com",
                      GOOGLE_CLIENT_SECRET="placeholder-google-secret", SESSION_SECRET="s" * 48,
                      POSTGRES_PASSWORD="p" * 48, AGENT_TOKEN_HASH=hashlib.sha256(token.encode()).hexdigest())
        bases = []
        ports = []
        bot_ports = []
        for project in projects:
            ports.append(free_port())
            bot_ports.append(free_port())
            config["SELFHOST_PORT"] = str(ports[-1])
            # 兩個隔離專案會同時在跑，bot 也要各自的 port，更不能撞到正式服務的預設值。
            config["BOT_PORT"] = str(bot_ports[-1])
            path = folder / f"{project}.env"
            path.write_text("".join(f"{key}='{value}'\n" for key, value in config.items()), encoding="utf-8")
            bases.append(selfhost.compose_args(path, project))
        log_path = selfhost.ROOT / "selfhost-integration.log"
        with log_path.open("w", encoding="utf-8") as log:
            def run(command):
                return subprocess.run(command, stdout=log, stderr=subprocess.STDOUT, check=True)

            def request(index, path, data=None, authenticated=True):
                headers = {"Authorization": f"Bearer {token}"} if authenticated else {}
                if data is not None:
                    headers["Content-Type"] = "application/json"
                response = urlopen(Request(f"http://127.0.0.1:{ports[index]}{path}",
                    data=json.dumps(data).encode() if data is not None else None, headers=headers), timeout=15)
                return json.load(response)

            try:
                model = json.loads(subprocess.check_output([*bases[0], "config", "--format", "json"], text=True))
                assert not model["services"]["db"].get("ports"), "資料庫不應發布連接埠"
                assert all(port["host_ip"] == "127.0.0.1" for port in model["services"]["app"]["ports"])
                assert model["services"]["app"]["environment"]["DEV"] == "false"
                assert model["services"]["app"]["read_only"]
                bot = model["services"]["bot"]
                assert all(port["host_ip"] == "127.0.0.1" for port in bot["ports"]) and bot["read_only"]
                assert set(bot["environment"]) == {"DATABASE_URL", "ALLOWED_EMAIL", "BOT_BASE_URL", "BOT_OAUTH_REDIRECT_HOSTS", "DEV"}, "bot 不應拿到主服務的機密"
                print("Compose 入口與唯讀設定通過；開始建置隔離測試服務", flush=True)
                run([*bases[0], "up", "--build", "--detach", "--wait", "--wait-timeout", "120"])
                health = request(0, "/api/health", authenticated=False)
                assert health["schemaVersion"] >= 13
                request(0, "/api/health/db", authenticated=False)
                for path in ("/api/me", "/api/agent/export"):
                    try:
                        request(0, path, authenticated=False)
                    except HTTPError as error:
                        assert error.code == 401
                    else:
                        raise AssertionError("未認證請求未被拒絕")
                # bot 服務：健康檢查公開、其餘一律要 bot token；agent token 進不來，主服務的路徑也不存在。
                with urlopen(f"http://127.0.0.1:{bot_ports[0]}/healthz", timeout=15) as response:
                    assert json.load(response) == {"ok": True}
                for path, expected in (("/v1/tools", 401), ("/api/health", 404), ("/", 404)):
                    try:
                        urlopen(Request(f"http://127.0.0.1:{bot_ports[0]}{path}", headers={"Authorization": f"Bearer {token}"}), timeout=15)
                    except HTTPError as error:
                        assert error.code == expected
                    else:
                        raise AssertionError("bot 服務未拒絕請求")
                original = request(0, "/api/agent/export")
                result = request(0, "/api/agent/import", {
                    "version": original["version"],
                    "portfolio": {"stocks": [], "cash": [{"id": "fixture-cash", "currency": "TWD", "amount": 1234, "institution": "測試佔位", "note": ""}], "targets": {"cash": 100}},
                })
                assert result["version"] == original["version"] + 1
                expected = request(0, "/api/agent/export")
                with urlopen(f"http://127.0.0.1:{ports[0]}/", timeout=15) as response:
                    assert b"<html" in response.read()
                run([*bases[0], "restart", "app"])
                run([*bases[0], "up", "--detach", "--wait", "--wait-timeout", "120"])
                current = request(0, "/api/agent/export")
                assert current["version"] == expected["version"] and current["cash"] == expected["cash"]
                print("真實 PostgreSQL、HTTP 門禁、匯入版本鎖與重啟持久化通過", flush=True)
                dump = selfhost.backup(bases[0], folder / "backups")
                try:
                    selfhost.restore(bases[0], dump, True)
                except ValueError:
                    pass
                else:
                    raise AssertionError("不可還原到正在使用的資料庫")
                run([*bases[1], "up", "--detach", "--wait", "db"])
                selfhost.restore(bases[1], dump, True)
                # 同一份測試映像供還原專案使用，不額外建另一個版本。
                run(["docker", "tag", f"{projects[0]}-app", f"{projects[1]}-app"])
                run([*bases[1], "up", "--no-build", "--detach", "--wait", "--wait-timeout", "120"])
                restored = request(1, "/api/agent/export")
                assert restored["version"] == expected["version"] and restored["cash"] == expected["cash"]
                print("二進位備份、空資料庫原子還原及還原後 HTTP 資料一致性通過", flush=True)
                # 重建資料庫容器也必須沿用 named volume，不能只驗證 app 重啟。
                run([*bases[1], "stop", "app"])
                run([*bases[1], "up", "--detach", "--force-recreate", "--wait", "db"])
                run([*bases[1], "up", "--detach", "--wait", "--wait-timeout", "120", "app"])
                recreated = request(1, "/api/agent/export")
                assert recreated["version"] == expected["version"] and recreated["cash"] == expected["cash"]
                print("重建 PostgreSQL 容器後的 volume 持久化與 HTTP 資料一致性通過", flush=True)
                return 0
            finally:
                for project, base in zip(projects, bases):
                    assert project.startswith("mywallet-verify-") and project != "mywallet-home"
                    subprocess.run([*base, "down", "--volumes", "--remove-orphans"], stdout=log, stderr=subprocess.STDOUT)
                    subprocess.run(["docker", "image", "rm", f"{project}-app"], stdout=log, stderr=subprocess.STDOUT)


if __name__ == "__main__":
    raise SystemExit(main())
