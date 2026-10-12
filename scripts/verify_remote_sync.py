"""以隔離 PostgreSQL 與待驗收映像驗證遠端同步 HTTP；沒有真實帳號。"""
from __future__ import annotations

import hashlib
import json
import socket
import subprocess
import time
import uuid
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


def main() -> None:
    prefix = "mywallet-sync-verify-" + uuid.uuid4().hex[:10]
    database, app, network = prefix + "-db", prefix + "-app", prefix + "-net"
    agent_token, user_token = "placeholder-agent", "placeholder-user"
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]

    def docker(*args, **kwargs):
        return subprocess.run(["docker", *args], check=True, capture_output=True, text=True, **kwargs)

    def request(path, body=None, token=user_token):
        headers = {"Authorization": "Bearer " + token} if token else {}
        if body is not None:
            headers["Content-Type"] = "application/json"
        with urlopen(Request(f"http://127.0.0.1:{port}{path}",
            data=json.dumps(body).encode() if body is not None else None, headers=headers), timeout=10) as response:
            return json.load(response)

    def rejected(path, body, token, code):
        try:
            request(path, body, token)
        except HTTPError as error:
            assert error.code == code, (path, error.code)
        else:
            raise AssertionError("請求未被拒絕：" + path)

    try:
        docker("network", "create", "--internal", network)
        docker("run", "-d", "--name", database, "--network", network,
               "--tmpfs", "/var/lib/postgresql:rw,size=256m", "-e", "POSTGRES_USER=fixture",
               "-e", "POSTGRES_PASSWORD=placeholder", "-e", "POSTGRES_DB=fixture", "postgres:18-alpine")
        for _ in range(60):
            ready = subprocess.run(["docker", "exec", database, "pg_isready", "-U", "fixture"], capture_output=True)
            if ready.returncode == 0:
                break
            time.sleep(1)
        else:
            raise AssertionError("測試資料庫啟動逾時")
        # OrbStack 的 internal network 不發布主機 port；與正式服務相同，app
        # 額外接一般 bridge，資料庫仍只有隔離網路且完全不發布 port。
        docker("create", "--name", app, "--network", "bridge", "--read-only", "--tmpfs", "/tmp",
               "--cap-drop", "ALL", "-p", f"127.0.0.1:{port}:8080",
               "-e", f"DATABASE_URL=postgresql://fixture:placeholder@{database}:5432/fixture",
               "-e", "BASE_URL=https://fixture.invalid", "-e", "ALLOWED_EMAIL=owner@example.com",
               "-e", "GOOGLE_CLIENT_ID=placeholder", "-e", "GOOGLE_CLIENT_SECRET=placeholder",
               "-e", "SESSION_SECRET=" + "s" * 48,
               "-e", "AGENT_TOKEN_HASH=" + hashlib.sha256(agent_token.encode()).hexdigest(),
               "mywallet-home-app:sync-review")
        docker("network", "connect", network, app)
        docker("start", app)
        for _ in range(60):
            try:
                health = request("/api/health", token=None)
                if health["schemaVersion"] >= 14:
                    break
            except (URLError, OSError):
                pass
            time.sleep(1)
        else:
            raise AssertionError("測試 app 啟動逾時")
        request("/api/agent/heartbeat", {}, agent_token)
        seed = '''
import asyncio, hashlib, os
from datetime import datetime, timedelta, timezone
from sqlalchemy import select
from app import db
from app.models import User, SessionToken
assert os.environ['BASE_URL'] == 'https://fixture.invalid'
async def seed():
    async with db.session_factory()() as s:
        user = (await s.execute(select(User).where(User.email == 'owner@example.com'))).scalar_one()
        s.add(SessionToken(id='fixture-session', user_id=user.id,
            token_hash=hashlib.sha256(b'placeholder-user').hexdigest(),
            expires_at=datetime.now(timezone.utc) + timedelta(minutes=20)))
        await s.commit()
asyncio.run(seed())
'''
        docker("exec", "-i", app, "python", "-", input=seed)
        rejected("/api/jobs", {"kind": "quotes.refresh", "payload": {}}, agent_token, 401)
        rejected("/api/agent/jobs/claim", {}, user_token, 401)
        rejected("/api/jobs", {"kind": "cash.plan", "payload": {"source": "esun"}}, user_token, 400)
        kinds = ["quotes.refresh", "cash.plan", "cash.apply", "tdcc.reconcile", "tdcc.map",
                 "binance.status", "binance.plan", "binance.apply", "deals.sync", "card.transactions", "card.import"]
        request("/api/agent/jobs/claim", {"kinds": kinds}, agent_token)
        version = request("/api/snapshot")["version"]
        cases = {kind: {} for kind in kinds}
        cases.update({"cash.plan": {"source": "esun"},
            "cash.apply": {"source": "tdcc", "keys": ["fixture-key"], "version": version},
            "tdcc.map": {"map": {"9A92": "sinopac"}},
            "binance.apply": {"symbols": ["BTC"], "costs": {"BTC": 100}, "version": version},
            "card.transactions": {"liabilityId": "fixture-card"},
            "card.import": {"liabilityId": "fixture-card", "ids": ["fixture-row"], "category": "其他", "version": version}})
        for kind, payload in cases.items():
            job = request("/api/jobs", {"kind": kind, "payload": payload})
            rejected("/api/jobs", {"kind": kind, "payload": payload}, user_token, 400)
            claimed = request("/api/agent/jobs/claim", {"kinds": kinds}, agent_token)["job"]
            assert claimed["id"] == job["id"]
            request(f"/api/agent/jobs/{job['id']}/result", {"ok": True, "result": {"fixture": True}}, agent_token)
            assert request(f"/api/jobs/{job['id']}")["status"] == "done"
        rejected("/api/jobs", {"kind": "cash.plan", "payload": {"source": "esun", "password": "placeholder"}}, user_token, 400)
        snap = request("/api/snapshot")
        assert snap["capabilities"]["remoteSyncTools"] and not snap["capabilities"]["brokerActions"]
        print("隔離 PostgreSQL 18：schema 14、11 種同步指令、角色門禁、防重送與憑證拒絕通過", flush=True)
    except Exception:
        # 此容器只裝佔位設定與假資料，診斷不讀正式容器或環境變數。
        diagnostics = subprocess.run(["docker", "logs", "--tail", "45", app], capture_output=True, text=True)
        print(diagnostics.stdout + diagnostics.stderr, flush=True)
        raise
    finally:
        # 只清本次隨機名稱的容器與網路，不存取正式服務／資料磁碟。
        for name in (app, database):
            assert name.startswith(prefix) and prefix.startswith("mywallet-sync-verify-")
            subprocess.run(["docker", "rm", "-f", "-v", name], capture_output=True)
        subprocess.run(["docker", "network", "rm", network], capture_output=True)


if __name__ == "__main__":
    main()
