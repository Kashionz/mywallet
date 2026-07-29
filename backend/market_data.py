"""行情來源調度：富邦為主、永豐為備援。

模式（config.ini 的 [app] provider）：
- auto    ：優先用富邦，富邦沒連上或某檔取不到價時自動退到永豐
- fubon   ：只用富邦
- sinopac ：只用永豐
"""

from __future__ import annotations

import threading
from typing import Any

import settings
from fubon_client import FubonClient
from sinopac_client import SinopacClient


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

    # ---------- 設定 ----------

    def apply_config(self, cfg: settings.Settings) -> None:
        with self._lock:
            try:
                self.fubon.cache_seconds = cfg.refresh_seconds
                self.sinopac.cache_seconds = cfg.refresh_seconds
            except AttributeError:
                pass
            self.provider = cfg.provider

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
        }

    def _active_provider(self, fubon: dict, sinopac: dict) -> str | None:
        if self.provider == settings.PROVIDER_FUBON:
            return "fubon" if fubon["logged_in"] else None
        if self.provider == settings.PROVIDER_SINOPAC:
            return "sinopac" if sinopac["logged_in"] else None
        if fubon["logged_in"]:
            return "fubon"
        if sinopac["logged_in"]:
            return "sinopac"
        return None

    def _summary(self, fubon: dict, sinopac: dict) -> str:
        active = self._active_provider(fubon, sinopac)
        if active == "fubon":
            return f"富邦行情連線中（{fubon['message']}）"
        if active == "sinopac":
            note = "（富邦未連線，已改用備援）" if self.provider == settings.PROVIDER_AUTO else ""
            return f"永豐行情連線中{note}"
        if self.provider == settings.PROVIDER_FUBON:
            return f"富邦：{fubon['message']}"
        if self.provider == settings.PROVIDER_SINOPAC:
            return f"永豐：{sinopac['message']}"
        return f"富邦：{fubon['message']}；永豐：{sinopac['message']}"

    # ---------- 報價 ----------

    def _order(self) -> list[Any]:
        if self.provider == settings.PROVIDER_FUBON:
            return [self.fubon]
        if self.provider == settings.PROVIDER_SINOPAC:
            return [self.sinopac]
        return [self.fubon, self.sinopac]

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
            if not client.status()["logged_in"]:
                continue
            try:
                got = client.quotes(remaining)
            except Exception:
                continue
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
