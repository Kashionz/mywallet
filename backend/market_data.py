"""行情來源調度：永豐為主、富邦為備援。

模式（config.ini 的 [app] provider）：
- auto    ：優先用永豐，永豐沒連上或某檔取不到價時自動退到富邦
- fubon   ：只用富邦
- sinopac ：只用永豐
"""

from __future__ import annotations

import threading
import time
from typing import Any, Callable

import settings
from fubon_client import FubonClient
from sinopac_client import SinopacClient

# 重新登入的最短間隔，避免帳號被券商端擋
RELOGIN_COOLDOWN = 60.0

LoginFn = Callable[[], "tuple[bool, str]"]


class MarketDataHub:
    def __init__(
        self,
        cfg: settings.Settings,
        fubon: Any = None,
        sinopac: Any = None,
    ) -> None:
        self._lock = threading.RLock()
        # 參數可注入替身，方便測試
        self.fubon = fubon or FubonClient(cache_seconds=cfg.refresh_seconds)
        self.sinopac = sinopac or SinopacClient(cache_seconds=cfg.refresh_seconds)
        self.provider = cfg.provider
        self._sinopac_auto_login = bool(
            getattr(cfg, "auto_login", True) and getattr(cfg, "sinopac_auto_login", True)
        )

        # 由 main.py 注入的重新登入函式
        self._login: dict[str, LoginFn] = {}
        self._last_attempt: dict[str, float] = {}
        self._relogins: dict[str, int] = {}

    def set_login_handlers(self, **handlers: LoginFn) -> None:
        self._login.update(handlers)

    def ensure_logged_in(self, name: str) -> bool:
        """需要帳務資料時用：沒連線就試著登入一次。"""
        client = self.client(name)
        if client.status()["logged_in"]:
            return True
        return self._try_relogin(name)

    def _try_relogin(self, name: str) -> bool:
        """視情況重新登入。冷卻期內不重試，避免連續打券商。"""
        # 設定關閉自動登入時，行情輪詢與帳務查詢也不可偷偷發起永豐登入。
        if name == settings.PROVIDER_SINOPAC and not self._sinopac_auto_login:
            return False
        # SDK 原生連線逾時後，不再由行情輪詢反覆啟動登入。
        # 使用者仍可從設定手動登入；成功後 client 會解除封鎖。
        if self.client(name).status().get("retryBlocked"):
            return False
        fn = self._login.get(name)
        if fn is None:
            return False

        with self._lock:
            now = time.time()
            if now - self._last_attempt.get(name, 0.0) < RELOGIN_COOLDOWN:
                return False
            self._last_attempt[name] = now

        try:
            ok, msg = fn()
        except Exception as exc:
            print(f"[mywallet] {name} 重新登入時發生例外：{exc}")
            return False

        if ok:
            with self._lock:
                self._relogins[name] = self._relogins.get(name, 0) + 1
        print(f"[mywallet] {name} 重新登入{'成功' if ok else '失敗'}：{msg}")
        return ok

    # ---------- 設定 ----------

    def apply_config(self, cfg: settings.Settings) -> None:
        with self._lock:
            try:
                self.fubon.cache_seconds = cfg.refresh_seconds
                self.sinopac.cache_seconds = cfg.refresh_seconds
            except AttributeError:
                pass
            self.provider = cfg.provider
            self._sinopac_auto_login = bool(
                getattr(cfg, "auto_login", True) and getattr(cfg, "sinopac_auto_login", True)
            )

    def set_provider(self, provider: str) -> str:
        with self._lock:
            if provider in settings.VALID_PROVIDERS:
                self.provider = provider
            return self.provider

    def client(self, name: str):
        return self.sinopac if name == settings.PROVIDER_SINOPAC else self.fubon

    def clear_cache(self) -> None:
        self.fubon.clear_cache()
        self.sinopac.clear_cache()

    # ---------- 狀態 ----------

    def status(self) -> dict[str, Any]:
        fubon = self.fubon.status()
        sinopac = self.sinopac.status()
        return {
            "provider": self.provider,
            "activeProvider": self._active_provider(fubon, sinopac),
            "providers": {"fubon": fubon, "sinopac": sinopac},
            # 為了讓 UI 有一個「整體是否連上行情」的簡單旗標
            "logged_in": bool(fubon["logged_in"] or sinopac["logged_in"]),
            "message": self._summary(fubon, sinopac),
            "relogins": dict(self._relogins),
        }

    def _active_provider(self, fubon: dict, sinopac: dict) -> str | None:
        if self.provider == settings.PROVIDER_FUBON:
            return "fubon" if fubon["logged_in"] else None
        if self.provider == settings.PROVIDER_SINOPAC:
            return "sinopac" if sinopac["logged_in"] else None
        # auto：永豐優先
        if sinopac["logged_in"]:
            return "sinopac"
        if fubon["logged_in"]:
            return "fubon"
        return None

    def _summary(self, fubon: dict, sinopac: dict) -> str:
        active = self._active_provider(fubon, sinopac)
        if active == "sinopac":
            return f"永豐行情連線中（{sinopac['message']}）"
        if active == "fubon":
            note = "（永豐未連線，已改用備援）" if self.provider == settings.PROVIDER_AUTO else ""
            return f"富邦行情連線中{note}" if note else f"富邦行情連線中（{fubon['message']}）"
        if self.provider == settings.PROVIDER_FUBON:
            return f"富邦：{fubon['message']}"
        if self.provider == settings.PROVIDER_SINOPAC:
            return f"永豐：{sinopac['message']}"
        return f"永豐：{sinopac['message']}；富邦：{fubon['message']}"

    # ---------- 報價 ----------

    def _order(self) -> list[Any]:
        if self.provider == settings.PROVIDER_FUBON:
            return [self.fubon]
        if self.provider == settings.PROVIDER_SINOPAC:
            return [self.sinopac]
        # auto：永豐先、富邦備援
        return [self.sinopac, self.fubon]

    def quotes(self, symbols: list[str]) -> dict[str, dict[str, Any] | None]:
        """依模式依序嘗試各來源，每筆報價會帶上 source 欄位。"""
        wanted = [str(s).strip() for s in symbols if str(s).strip()]
        result: dict[str, dict[str, Any] | None] = {s: None for s in wanted}
        if not wanted:
            return result

        remaining = list(wanted)
        for client in self._order():
            if not remaining:
                break

            # 沒登入就試著登入。auto 模式下備援來源可「按需上線」——
            # 啟動時主來源成功的話備援不會登入，等主來源掛了才在這裡補登。
            if not client.status()["logged_in"] and not self._try_relogin(client.name):
                continue

            got = self._fetch(client, remaining)

            # 永豐空報價也可能是休市或流量額度，不可據此自動重新登入。
            # 富邦沿用既有的備援重連機制。
            if client.name != settings.PROVIDER_SINOPAC and not any(
                v and v.get("price") is not None for v in got.values()
            ):
                if self._try_relogin(client.name):
                    got = self._fetch(client, remaining)

            still: list[str] = []
            for sym in remaining:
                q = got.get(sym)
                if q and q.get("price") is not None:
                    q = dict(q)
                    q["source"] = client.name
                    q["sourceLabel"] = client.label
                    result[sym] = q
                else:
                    still.append(sym)
            remaining = still

        return result

    @staticmethod
    def _fetch(client: Any, symbols: list[str]) -> dict[str, Any]:
        try:
            return client.quotes(symbols) or {}
        except Exception as exc:
            print(f"[mywallet] {client.name} 取價失敗：{exc}")
            return {}
