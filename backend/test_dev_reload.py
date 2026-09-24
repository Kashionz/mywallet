"""開發模式自動重載（dev_reload）的整合測試。

真的起 supervisor ＋ worker 兩個行程，改檔，確認 worker 換了一個、跑的是新
程式碼。Windows 上用跟 `lib.rs` 一樣的 `CREATE_NO_WINDOW` 起 —— uvicorn 原本
的 Ctrl+C 重啟就是在這個條件下卡死的（見 dev_reload.py）。

app 是一支極小的 ASGI（不 import runtime，不碰券商與使用者資料），用
`TINY_MODE` 模擬兩種關不掉的 worker：lifespan 關閉卡住（券商登出不回來）與
留下非 daemon 執行緒（SDK）。
"""

from __future__ import annotations

import os
import signal
import socket
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest
import urllib.request
from pathlib import Path

BACKEND = Path(__file__).resolve().parent

TINY_APP = """\
import os, threading, time

VERSION = {version}
MODE = os.environ.get("TINY_MODE", "")


async def app(scope, receive, send):
    if scope["type"] == "lifespan":
        while True:
            msg = await receive()
            if msg["type"] == "lifespan.startup":
                if MODE == "thread":
                    threading.Thread(target=time.sleep, args=(3600,), name="sdk-like").start()
                await send({{"type": "lifespan.startup.complete"}})
            elif msg["type"] == "lifespan.shutdown":
                if MODE == "hang":
                    time.sleep(3600)
                await send({{"type": "lifespan.shutdown.complete"}})
                return
    body = f"{{os.getpid()}} {{VERSION}}".encode()
    await send({{"type": "http.response.start", "status": 200, "headers": []}})
    await send({{"type": "http.response.body", "body": body}})
"""

RUNNER = textwrap.dedent(
    """\
    import sys
    import dev_reload
    dev_reload.run(
        "tinyapp:app", host="127.0.0.1", port=int(sys.argv[1]), log_level="warning",
        reload_dirs=[sys.argv[2]], stop_timeout=float(sys.argv[3]),
    )
    """
)


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class DevReloadTest(unittest.TestCase):
    def start(self, mode: str, stop_timeout: float) -> None:
        self.dir = Path(tempfile.mkdtemp(prefix="mywallet-reload-test-"))
        self.app_file = self.dir / "tinyapp.py"
        self.app_file.write_text(TINY_APP.format(version=1), encoding="utf-8")
        self.port = free_port()
        self.log_path = self.dir / "out.log"
        self.log = open(self.log_path, "wb")
        env = dict(
            os.environ,
            TINY_MODE=mode,
            PYTHONPATH=str(self.dir),
            PYTHONUNBUFFERED="1",
            PYTHONIOENCODING="utf-8",
        )
        kwargs: dict = {}
        if sys.platform == "win32":
            kwargs["creationflags"] = 0x0800_0000  # CREATE_NO_WINDOW，同 lib.rs
        else:
            kwargs["start_new_session"] = True
        self.proc = subprocess.Popen(
            [sys.executable, "-c", RUNNER, str(self.port), str(self.dir), str(stop_timeout)],
            cwd=BACKEND,
            env=env,
            stdout=self.log,
            stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
            **kwargs,
        )
        self.addCleanup(self.stop)

    def stop(self) -> None:
        if sys.platform == "win32":
            subprocess.run(
                ["taskkill", "/PID", str(self.proc.pid), "/T", "/F"],
                capture_output=True,
            )
        else:
            try:
                os.killpg(self.proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        self.proc.wait(10)
        self.log.close()

    def output(self) -> str:
        return self.log_path.read_text(encoding="utf-8", errors="replace")

    def get(self) -> tuple[int, int] | None:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/", timeout=1) as r:
                pid, version = r.read().decode().split()
                return int(pid), int(version)
        except OSError:
            return None

    def wait_for(self, pred, timeout: float) -> tuple[int, int]:
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            got = self.get()
            if got is not None and pred(got):
                return got
            time.sleep(0.2)
        self.fail(f"{timeout}s 內沒有等到預期的回應；後端輸出：\n{self.output()}")

    def edit_app(self) -> None:
        self.app_file.write_text(TINY_APP.format(version=2), encoding="utf-8")
        # 檔案系統的 mtime 解析度可能很粗，往後推確保偵測得到
        later = time.time() + 2
        os.utime(self.app_file, (later, later))

    def reload_once(self, mode: str, stop_timeout: float, within: float) -> str:
        self.start(mode, stop_timeout)
        old_pid, _ = self.wait_for(lambda g: True, 30)
        # StatReload 第一輪掃描（啟動後約 0.25 秒）才記下 mtime 基準。Linux 上
        # spawn 快，worker 可能比那一輪先回應；這時改檔會被當成基準，永遠偵測不到
        time.sleep(1.5)
        self.edit_app()
        new_pid, version = self.wait_for(lambda g: g[1] == 2, within)
        self.assertNotEqual(new_pid, old_pid)
        # 只重啟一次：StatReload 的 mtime 基準有清掉，不會每一輪都再偵測到同一個變更
        time.sleep(1.5)
        out = self.output()
        self.assertEqual(out.count("後端已重新載入"), 1, out)
        return out

    def test_reload_replaces_worker(self) -> None:
        out = self.reload_once("", stop_timeout=10, within=10)
        self.assertNotIn("強制結束", out)

    def test_hanging_shutdown_is_killed_and_reported(self) -> None:
        out = self.reload_once("hang", stop_timeout=1.5, within=15)
        self.assertIn("強制結束", out)

    def test_lingering_thread_is_named_and_killed(self) -> None:
        out = self.reload_once("thread", stop_timeout=1.5, within=15)
        self.assertIn("sdk-like", out)
        self.assertIn("強制結束", out)


if __name__ == "__main__":
    unittest.main()
