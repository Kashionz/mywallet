"""開發模式的自動重載（`MYWALLET_RELOAD=1`，`npm run app` 的 debug 建置）。

**為什麼不直接 `uvicorn.run(reload=True)`。** uvicorn 在 Windows 上重啟 worker
的方式是 `os.kill(worker_pid, CTRL_C_EVENT)`，接著**無逾時**地 `join()`。在
Tauri 起的後端上這條路從來沒有成功過，下面兩個原因各自就足以卡死：

1. `lib.rs` 用 `CREATE_NO_WINDOW` 起後端，supervisor 自己是一個隱藏主控台的
   根行程。這時指定 worker pid 的 `GenerateConsoleCtrlEvent` 會落在
   supervisor 身上，worker 收不到（實測，2026-09-24）。
2. 從 Git Bash 跑 `npm run app` 時，整棵行程樹都繼承了「忽略 Ctrl+C」旗標
   （PEB `ConsoleFlags`），誰都收不到。

症狀是 log 印一次 `StatReload detected changes ... Reloading...` 之後
supervisor 永遠卡在 `join()`：舊 worker 繼續用舊程式碼服務，之後的修改也不再
偵測。跟 lifespan 裡的券商登出無關 —— 空的 FastAPI app 一樣卡。

這裡改成不靠主控台訊號：supervisor 用 `multiprocessing.Event` 通知 worker，
worker 的監看執行緒設 `server.should_exit`，走 uvicorn 正常的關閉流程（含
lifespan 的 agent 停止與券商登出）。`STOP_TIMEOUT` 秒內沒結束（登出卡住、SDK
留下非 daemon 執行緒）就 `kill()`，並把這件事印出來 —— 寧可硬砍舊的，也
不要安靜地繼續跑舊程式碼。

只有 reload 模式走這裡；release 建置是 `uvicorn.run(app)`，不經過這個檔案。
"""

from __future__ import annotations

import functools
import multiprocessing
import threading
from socket import socket
from typing import Any

import uvicorn
from uvicorn._subprocess import get_subprocess
from uvicorn.supervisors.statreload import StatReload

# 秒。shioaji 登出偶爾要好幾秒；超過這個數字就當成卡住。
STOP_TIMEOUT = 10.0

_spawn = multiprocessing.get_context("spawn")


def _serve(server: uvicorn.Server, stop: Any, sockets: list[socket] | None = None) -> None:
    """worker 行程的進入點。spawn 要 pickle 它，所以必須是模組層級函式。"""

    def watch() -> None:
        stop.wait()
        server.should_exit = True

    threading.Thread(target=watch, daemon=True, name="reload-stop").start()
    server.run(sockets=sockets)
    # 回到這裡代表 uvicorn 已經關乾淨。還活著的非 daemon 執行緒會讓直譯器
    # 等著不結束，supervisor 最後只能 kill() —— 先講出是誰。
    lingering = [
        t.name
        for t in threading.enumerate()
        if not t.daemon and t is not threading.main_thread()
    ]
    if lingering:
        print(
            f"[mywallet] 後端已關閉，但這些執行緒還在跑：{', '.join(lingering)}",
            flush=True,
        )


# 固定用 StatReload，不用會依有沒有裝 watchfiles 而換人的 ChangeReload：
# restart() 要替它做簿記（見下面），換成別的監看器那段就不對了。
class _Reload(StatReload):
    def __init__(
        self,
        config: uvicorn.Config,
        server: uvicorn.Server,
        sockets: list[socket],
        stop_timeout: float,
    ) -> None:
        # 同一個 Event 給每一代 worker 用：停完 clear()，下一代 spawn 時再傳一次
        self._stop = _spawn.Event()
        self._stop_timeout = stop_timeout
        super().__init__(
            config,
            target=functools.partial(_serve, server, self._stop),
            sockets=sockets,
        )

    def _stop_worker(self) -> None:
        self._stop.set()
        self.process.join(self._stop_timeout)
        if self.process.is_alive():
            print(
                f"[mywallet] 舊的後端行程 {self.process.pid} 在 "
                f"{self._stop_timeout:g} 秒內沒有結束（多半是券商登出卡住），強制結束",
                flush=True,
            )
            # 不是 terminate()：Unix 上那是 SIGTERM，uvicorn 會攔下來當成「請
            # 正常關閉」—— 卡在 lifespan 裡的 worker 照樣不會結束
            self.process.kill()
            self.process.join()
        self._stop.clear()

    def restart(self) -> None:
        # 不呼叫 super().restart()（那條就是送 Ctrl+C 的路），但 StatReload 的
        # restart() 還負責清掉 mtime 基準 —— 它偵測到變更後不會更新基準，不清的話
        # 每一輪都會再偵測到同一個變更，無限重啟。
        self.mtimes = {}
        old = self.process.pid
        self._stop_worker()
        self.process = get_subprocess(
            config=self.config, target=self.target, sockets=self.sockets
        )
        self.process.start()
        print(f"[mywallet] 後端已重新載入（{old} → {self.process.pid}）", flush=True)

    def shutdown(self) -> None:
        self._stop_worker()
        # 父類別接著 join（已經結束，立刻返回）、關 socket、印結束訊息
        super().shutdown()


def run(
    app: str,
    *,
    host: str,
    port: int,
    log_level: str,
    reload_dirs: list[str],
    stop_timeout: float = STOP_TIMEOUT,
) -> None:
    """等同 `uvicorn.run(app, reload=True, ...)`，只換掉重啟 worker 的方式。"""
    config = uvicorn.Config(
        app,
        host=host,
        port=port,
        log_level=log_level,
        reload=True,
        reload_dirs=reload_dirs,
    )
    server = uvicorn.Server(config)
    sock = config.bind_socket()
    try:
        _Reload(config, server, [sock], stop_timeout).run()
    except KeyboardInterrupt:
        pass
