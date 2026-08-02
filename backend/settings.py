"""config.ini 讀寫。"""

from __future__ import annotations

import configparser
from dataclasses import dataclass
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent
CONFIG_PATH = BASE_DIR / "config.ini"
EXAMPLE_PATH = BASE_DIR / "config.example.ini"

# 行情來源模式
PROVIDER_AUTO = "auto"
PROVIDER_FUBON = "fubon"
PROVIDER_SINOPAC = "sinopac"
VALID_PROVIDERS = (PROVIDER_AUTO, PROVIDER_FUBON, PROVIDER_SINOPAC)

DEFAULTS: dict[str, dict[str, str]] = {
    "fubon": {
        "account_id": "",
        "password": "",
        "cert_path": "",
        "cert_password": "",
        "auto_login": "true",
    },
    "sinopac": {
        "api_key": "",
        "secret_key": "",
        "simulation": "false",
        "auto_login": "true",
    },
    "app": {
        "host": "127.0.0.1",
        "port": "8756",
        "refresh_seconds": "10",
        "provider": PROVIDER_AUTO,
        "auto_login": "true",
    },
    "yuanta": {
        "account": "",
        "password": "",
        "sdk_path": "",
        "simulation": "false",
        "auto_login": "false",
    },
    "fees": {
        "discount": "0.6",
        "min_fee": "20",
    },
    "fx": {
        "jpy_twd": "0.213",
        "usd_twd": "32.0",
        "cache_minutes": "30",
    },
    # 雲端同步。預設關閉 —— 本機功能完全不依賴雲端，這是那條退路的實作。
    #
    # agent_token 是機密（明文），config.ini 本來就被 .gitignore 擋著。
    # 雲端只存它的 sha256，弄丟明文就重產一次、兩邊一起換。
    "cloud": {
        "enabled": "false",
        "base_url": "",
        "agent_token": "",
    },
}


@dataclass
class Settings:
    # 富邦
    account_id: str
    password: str
    cert_path: str
    cert_password: str
    fubon_auto_login: bool
    # 永豐
    sinopac_api_key: str
    sinopac_secret_key: str
    sinopac_simulation: bool
    sinopac_auto_login: bool
    # 一般
    host: str
    port: int
    refresh_seconds: int
    provider: str
    auto_login: bool
    # 元大（僅帳務，不取行情）
    yuanta_account: str
    yuanta_password: str
    yuanta_sdk_path: str
    yuanta_simulation: bool
    yuanta_auto_login: bool
    # 交易成本
    fee_discount: float
    min_fee: float
    # 匯率
    fallback_jpy_twd: float
    fallback_usd_twd: float
    fx_cache_minutes: int
    # 雲端同步
    cloud_enabled: bool
    cloud_base_url: str
    cloud_agent_token: str

    @property
    def cloud_ready(self) -> bool:
        """設定齊全到可以推送。三個條件缺一不可，缺了就當成沒開。"""
        return bool(self.cloud_enabled and self.cloud_base_url and self.cloud_agent_token)

    @property
    def has_fubon_credentials(self) -> bool:
        return bool(self.account_id and self.password and self.cert_path)

    @property
    def has_sinopac_credentials(self) -> bool:
        return bool(self.sinopac_api_key and self.sinopac_secret_key)

    @property
    def has_yuanta_credentials(self) -> bool:
        return bool(self.yuanta_account and self.yuanta_password and self.yuanta_sdk_path)


def _parser() -> configparser.ConfigParser:
    # interpolation=None：密碼中若含 '%' 不會被誤判為變數語法
    cp = configparser.ConfigParser(interpolation=None)
    cp.optionxform = str  # type: ignore[assignment]
    cp.read_dict(DEFAULTS)
    if CONFIG_PATH.exists():
        cp.read(CONFIG_PATH, encoding="utf-8")
    elif EXAMPLE_PATH.exists():
        cp.read(EXAMPLE_PATH, encoding="utf-8")
    return cp


def _as_bool(raw: str) -> bool:
    return str(raw).strip().lower() in {"1", "true", "yes", "on"}


def _as_num(raw: str, fallback: float) -> float:
    try:
        return float(str(raw).strip())
    except (TypeError, ValueError):
        return fallback


def load() -> Settings:
    cp = _parser()
    f, s, a, x, c = cp["fubon"], cp["sinopac"], cp["app"], cp["fx"], cp["fees"]
    y, cl = cp["yuanta"], cp["cloud"]

    provider = a.get("provider", PROVIDER_AUTO).strip().lower()
    if provider not in VALID_PROVIDERS:
        provider = PROVIDER_AUTO

    return Settings(
        account_id=f.get("account_id", "").strip(),
        password=f.get("password", "").strip(),
        cert_path=f.get("cert_path", "").strip(),
        cert_password=f.get("cert_password", ""),
        fubon_auto_login=_as_bool(f.get("auto_login", "true")),
        sinopac_api_key=s.get("api_key", "").strip(),
        sinopac_secret_key=s.get("secret_key", "").strip(),
        sinopac_simulation=_as_bool(s.get("simulation", "false")),
        sinopac_auto_login=_as_bool(s.get("auto_login", "true")),
        host=a.get("host", "127.0.0.1").strip(),
        port=int(_as_num(a.get("port", "8756"), 8756)),
        refresh_seconds=max(3, int(_as_num(a.get("refresh_seconds", "10"), 10))),
        provider=provider,
        auto_login=_as_bool(a.get("auto_login", "true")),
        yuanta_account=y.get("account", "").strip().upper(),
        yuanta_password=y.get("password", "").strip(),
        yuanta_sdk_path=y.get("sdk_path", "").strip(),
        yuanta_simulation=_as_bool(y.get("simulation", "false")),
        yuanta_auto_login=_as_bool(y.get("auto_login", "false")),
        fee_discount=max(0.1, min(1.0, _as_num(c.get("discount", "0.6"), 0.6))),
        min_fee=max(0.0, _as_num(c.get("min_fee", "20"), 20.0)),
        fallback_jpy_twd=_as_num(x.get("jpy_twd", "0.213"), 0.213),
        fallback_usd_twd=_as_num(x.get("usd_twd", "32.0"), 32.0),
        fx_cache_minutes=int(_as_num(x.get("cache_minutes", "30"), 30)),
        cloud_enabled=_as_bool(cl.get("enabled", "false")),
        cloud_base_url=cl.get("base_url", "").strip().rstrip("/"),
        cloud_agent_token=cl.get("agent_token", "").strip(),
    )


def save_section(section: str, values: dict[str, Any]) -> None:
    """只更新指定區塊的指定欄位，其餘設定原樣保留。"""
    cp = _parser()
    if section not in cp:
        cp.add_section(section)
    for key, value in values.items():
        if value is None:
            continue
        if isinstance(value, bool):
            value = "true" if value else "false"
        cp[section][key] = str(value)
    with CONFIG_PATH.open("w", encoding="utf-8") as fh:
        cp.write(fh)


def save_credentials(
    account_id: str,
    password: str,
    cert_path: str,
    cert_password: str,
) -> None:
    save_section(
        "fubon",
        {
            "account_id": account_id,
            "password": password,
            "cert_path": cert_path,
            "cert_password": cert_password,
        },
    )


def save_sinopac(api_key: str, secret_key: str, simulation: bool | None = None) -> None:
    values: dict[str, Any] = {"api_key": api_key, "secret_key": secret_key}
    if simulation is not None:
        values["simulation"] = simulation
    save_section("sinopac", values)


def save_yuanta(
    account: str,
    password: str,
    sdk_path: str,
    simulation: bool | None = None,
) -> None:
    values: dict[str, Any] = {
        "account": account,
        "password": password,
        "sdk_path": sdk_path,
    }
    if simulation is not None:
        values["simulation"] = simulation
    save_section("yuanta", values)


def save_provider(provider: str) -> str:
    provider = (provider or "").strip().lower()
    if provider not in VALID_PROVIDERS:
        provider = PROVIDER_AUTO
    save_section("app", {"provider": provider})
    return provider
