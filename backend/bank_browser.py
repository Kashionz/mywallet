"""直連銀行共用的瀏覽器底層：Playwright 的 guarded import、找本機 Edge、遮罩身分證字號、
以及**一條專屬執行緒**。本機專用。

- 不下載 Playwright 自帶的瀏覽器，用這台電腦裝好的 Microsoft Edge（`channel="msedge"`）。
- Playwright 的 sync API 綁執行緒：物件只能在建立它的那條執行緒用，FastAPI 的同步端點卻
  每次落在不同的 threadpool 執行緒。所以所有瀏覽器操作都丟給 `WORKER`（佇列，一次一件事）。
  玉山與國泰共用同一條 —— 兩家本來就不會同時查。
- 不錄影、不截圖、不存 HAR、不開 Playwright 的 debug log（它會把輸入的字印出來）。
"""

from __future__ import annotations

import queue
import re
import shutil
import threading
from pathlib import Path
from typing import Any, Callable

try:  # 沒裝 playwright 時只有直連銀行停用
    from playwright.sync_api import Error as PlaywrightError
    from playwright.sync_api import TimeoutError as PlaywrightTimeout
    from playwright.sync_api import sync_playwright

    PW_OK = True
except Exception:  # noqa: BLE001
    PW_OK = False
    PlaywrightError = Exception  # type: ignore[assignment,misc]
    PlaywrightTimeout = Exception  # type: ignore[assignment,misc]
    sync_playwright = None  # type: ignore[assignment]

_ID_RE = re.compile(r"[A-Za-z][12]\d{8}")


def available() -> bool:
    return PW_OK


def edge_path() -> str | None:
    """找這台電腦的 Edge。找不到就不能用（我們不下載 Playwright 自帶的瀏覽器）。"""
    for p in (
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ):
        if Path(p).exists():
            return p
    return shutil.which("msedge") or shutil.which("microsoft-edge")


def mask(text: str) -> str:
    """例外訊息裡的身分證字號一律遮掉（A1******89）。"""
    return _ID_RE.sub(lambda m: m.group(0)[:2] + "******" + m.group(0)[-2:], text or "")


class WorkerTimeout(Exception):
    """專屬執行緒在時限內沒有做完。"""


class _Worker:
    """所有 Playwright 呼叫都在這條執行緒上跑。一次一件事（佇列）。"""

    def __init__(self) -> None:
        self._q: queue.Queue[tuple[Callable[[], Any], queue.Queue[tuple[bool, Any]]]] = queue.Queue()
        self._thread: threading.Thread | None = None
        self._lock = threading.Lock()

    def _loop(self) -> None:
        while True:
            fn, reply = self._q.get()
            try:
                reply.put((True, fn()))
            except BaseException as exc:  # noqa: BLE001  原樣交回呼叫端
                reply.put((False, exc))

    def run(
        self,
        fn: Callable[[], Any],
        timeout: float = 180.0,
        on_timeout: Callable[[], BaseException] | None = None,
    ) -> Any:
        """在專屬執行緒上跑 `fn`。逾時丟 `on_timeout()`（各家銀行自己的錯誤型別），沒給就丟 WorkerTimeout。"""
        with self._lock:
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(target=self._loop, name="bank-browser", daemon=True)
                self._thread.start()
        reply: queue.Queue[tuple[bool, Any]] = queue.Queue()
        self._q.put((fn, reply))
        try:
            ok, value = reply.get(timeout=timeout)
        except queue.Empty as exc:
            raise (on_timeout() if on_timeout else WorkerTimeout("瀏覽器沒有回應")) from exc
        if ok:
            return value
        raise value


WORKER = _Worker()
