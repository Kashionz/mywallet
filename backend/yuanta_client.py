"""元大 SPARK API 帳務封裝（透過子行程）。

元大的 SDK 是 .NET 8 元件、事件驅動，實測在 uvicorn 的執行緒池裡呼叫時收不到
回呼（獨立行程完全正常）。加上把 CLR 載進後端行程有「DLL 崩潰會拖垮整個後端」
的風險，所以改成每次查詢都跑一個 `yuanta_worker.py` 子行程，透過 JSON 溝通。

代價是每次查詢都要重新登入（約 5–10 秒）。以 30 分鐘的更新間隔與「按需同步」
的使用方式來說完全可以接受，換來的是隔離性與可靠性。

這個 App 只用元大的帳務功能（庫存與餘額），不下單、不取行情。
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent
WORKER = BASE_DIR / "yuanta_worker.py"

# 子行程要重新登入，給寬一點
TIMEOUT = 90.0


class YuantaClient:
    """元大帳務用戶端。每個方法都是一次獨立的子行程呼叫。"""

    name = "yuanta"
    label = "元大"

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._logged_in = False
        self._message = "尚未連線"
        self._accounts: list[str] = []

    # ---------- 狀態 ----------

    @staticmethod
    def sdk_available() -> bool:
        try:
            import pythonnet  # noqa: F401
        except Exception:
            return False
        return WORKER.exists()

    def status(self) -> dict[str, Any]:
        with self._lock:
            return {
                "provider": self.name,
                "label": self.label,
                "sdk_installed": self.sdk_available(),
                "logged_in": self._logged_in,
                "message": self._message,
                "accounts": list(self._accounts),
            }

    # ---------- 子行程 ----------

    def _run(self, command: str) -> dict[str, Any]:
        if not WORKER.exists():
            return {"ok": False, "error": f"找不到 {WORKER.name}"}

        # 明確要求子行程用 UTF-8 輸出，Windows 預設碼頁會讓中文訊息變亂碼
        env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1")

        try:
            proc = subprocess.run(
                [sys.executable, str(WORKER), command],
                cwd=str(BASE_DIR),
                capture_output=True,
                timeout=TIMEOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                env=env,
            )
        except subprocess.TimeoutExpired:
            return {"ok": False, "error": f"元大子行程逾時（{TIMEOUT:.0f} 秒）"}
        except Exception as exc:
            return {"ok": False, "error": f"啟動元大子行程失敗：{type(exc).__name__}: {exc}"}

        # SDK 的雜訊都在 stderr，結果是 stdout 的最後一行 JSON
        payload: dict[str, Any] | None = None
        for line in reversed((proc.stdout or "").strip().splitlines()):
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                payload = json.loads(line)
                break
            except json.JSONDecodeError:
                continue

        if payload is None:
            tail = (proc.stderr or proc.stdout or "").strip().splitlines()[-3:]
            detail = " / ".join(t.strip() for t in tail) or "沒有輸出"
            return {"ok": False, "error": f"元大子行程沒有回傳結果：{detail}"}

        return payload

    def _remember(self, result: dict[str, Any]) -> None:
        """把子行程的結果反映到連線狀態上，讓設定面板看得到。"""
        with self._lock:
            if result.get("ok"):
                self._logged_in = True
                self._message = str(result.get("message") or "連線正常")
                if isinstance(result.get("accounts"), list):
                    self._accounts = [str(a) for a in result["accounts"]]
            else:
                self._logged_in = False
                self._message = str(result.get("error") or "連線失敗")

    # ---------- 對外介面 ----------

    def login(
        self,
        account: str = "",
        password: str = "",
        sdk_path: str = "",
        simulation: bool = False,
    ) -> tuple[bool, str]:
        """驗證連線。實際帳密由子行程自己從 config.ini 讀，避免經過命令列。"""
        result = self._run("login")
        self._remember(result)
        with self._lock:
            return bool(result.get("ok")), self._message

    def logout(self) -> None:
        """子行程結束時連線就斷了，這裡只是清掉狀態。"""
        with self._lock:
            self._logged_in = False
            self._message = "已登出"
            self._accounts = []

    def positions(self) -> dict[str, Any]:
        result = self._run("positions")
        self._remember(result)
        result.setdefault("positions", [])
        result.setdefault("error", "")
        return result

    def bank_balance(self) -> dict[str, Any]:
        result = self._run("balance")
        # 餘額查不到不代表連線壞了，所以不更新登入狀態
        result.setdefault("error", "")
        return result
