"""config.ini 讀寫。"""

from __future__ import annotations

import configparser
import io
import os
import shutil
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import fees
import portfolio

# 本機產生的其他流水、狀態、SDK log 也採私有預設；不影響 Windows ACL。
if os.name == "posix":
    os.umask(0o077)

BASE_DIR = Path(__file__).resolve().parent
EXAMPLE_PATH = BASE_DIR / "config.example.ini"


def resolve_config_path() -> Path:
    """設定檔路徑。

    與持倉 JSON 同一套規則：`MYWALLET_DATA_DIR` 有設時寫進 Application Support，
    否則維持 `backend/config.ini`（CLI / 開發）。
    """
    env = (os.environ.get("MYWALLET_DATA_DIR") or "").strip()
    if env:
        return Path(env) / "config.ini"
    return BASE_DIR / "config.ini"


CONFIG_PATH = resolve_config_path()
_lock = threading.RLock()

# 舊版把資料寫在 backend/ 旁邊；打包後那裡是唯讀（macOS）或會被重建（Tauri resource）。
# 首次啟用 MYWALLET_DATA_DIR 時把舊檔複製過去，舊的保留不刪。
_LEGACY_DATA_NAMES = (
    "portfolio.json",
    "history.jsonl",
    "trades.jsonl",
    "repayments.jsonl",
    "dividends.jsonl",
    "fx_transfers.jsonl",
    "cloud_meta.json",
    "ai_analyses.json",
    "source_links.json",
    "cash_sync_log.jsonl",
    "tdcc_state.json",
    "esun_state.json",
    "secrets",
    "backups",
)


def migrate_legacy_data_dir() -> None:
    """若設了 MYWALLET_DATA_DIR 且目標還空、舊路徑有資料，就複製過去。"""
    portfolio.private_tree(portfolio.resolve_data_dir())
    env = (os.environ.get("MYWALLET_DATA_DIR") or "").strip()
    if not env:
        return
    dest_root = Path(env)
    try:
        portfolio.private_dir(dest_root)
        portfolio.private_tree(dest_root)
    except OSError:
        return

    legacy_config = BASE_DIR / "config.ini"
    portfolio.private_tree(legacy_config)
    new_config = dest_root / "config.ini"
    if legacy_config.is_file() and not new_config.exists():
        try:
            portfolio.private_write(new_config, legacy_config.read_bytes())
        except OSError:
            pass

    legacy_data = BASE_DIR / "data"
    portfolio.private_tree(legacy_data)
    if not legacy_data.is_dir():
        return
    for name in _LEGACY_DATA_NAMES:
        src = legacy_data / name
        dst = dest_root / name
        if not src.exists() or dst.exists():
            continue
        try:
            if src.is_dir():
                shutil.copytree(src, dst)
            else:
                portfolio.private_write(dst, src.read_bytes())
            portfolio.private_tree(dst)
        except OSError:
            pass


# import 時就做：runtime 載入 settings 時會立刻 load()，資料必須先到位
migrate_legacy_data_dir()
# 遷移後重新解析（CONFIG_PATH 在 migrate 前已綁定；若剛複製出 config，路徑本身不變）
CONFIG_PATH = resolve_config_path()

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
        "auto_login": "true",
    },
    "binance": {"api_key": "", "secret_key": ""},
    "app": {
        "host": "127.0.0.1",
        "port": "8756",
        "refresh_seconds": "10",
        "provider": PROVIDER_AUTO,
        "auto_login": "true",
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
    # AI 資產健檢。金鑰只由後端讀取，不會進 snapshot 或前端 bundle。
    "openai": {
        "api_key": "",
        "model": "gpt-5.6-terra",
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
    sinopac_auto_login: bool
    # 幣安現貨唯讀查詢
    binance_api_key: str
    binance_secret_key: str
    # 一般
    host: str
    port: int
    refresh_seconds: int
    provider: str
    auto_login: bool
    # 交易成本：各券商的費率表（`fees.table()`），未指定券商用 default
    fee_table: dict[str, Any]
    # 匯率
    fallback_jpy_twd: float
    fallback_usd_twd: float
    fx_cache_minutes: int
    # 雲端同步
    cloud_enabled: bool
    cloud_base_url: str
    cloud_agent_token: str
    # AI 資產健檢
    openai_api_key: str
    openai_model: str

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


def _parser() -> configparser.ConfigParser:
    # interpolation=None：密碼中若含 '%' 不會被誤判為變數語法
    with _lock:
        cp = configparser.ConfigParser(interpolation=None)
        cp.optionxform = str  # type: ignore[assignment]
        cp.read_dict(DEFAULTS)
        if CONFIG_PATH.exists():
            portfolio.private_tree(CONFIG_PATH)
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
    # 測試或晚到的環境變數：每次 load 再確認一次遷移與路徑
    global CONFIG_PATH
    with _lock:
        migrate_legacy_data_dir()
        CONFIG_PATH = resolve_config_path()
        cp = _parser()
    f, s, a, x, c = cp["fubon"], cp["sinopac"], cp["app"], cp["fx"], cp["fees"]
    cl = cp["cloud"]
    bn = cp["binance"]
    ai = cp["openai"]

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
        sinopac_auto_login=_as_bool(s.get("auto_login", "true")),
        binance_api_key=bn.get("api_key", "").strip(),
        binance_secret_key=bn.get("secret_key", "").strip(),
        host=a.get("host", "127.0.0.1").strip(),
        port=int(_as_num(a.get("port", "8756"), 8756)),
        refresh_seconds=max(3, int(_as_num(a.get("refresh_seconds", "10"), 10))),
        provider=provider,
        auto_login=_as_bool(a.get("auto_login", "true")),
        fee_table=_fee_table(cp),
        fallback_jpy_twd=_as_num(x.get("jpy_twd", "0.213"), 0.213),
        fallback_usd_twd=_as_num(x.get("usd_twd", "32.0"), 32.0),
        fx_cache_minutes=int(_as_num(x.get("cache_minutes", "30"), 30)),
        cloud_enabled=_as_bool(cl.get("enabled", "false")),
        cloud_base_url=cl.get("base_url", "").strip().rstrip("/"),
        cloud_agent_token=cl.get("agent_token", "").strip(),
        # 環境變數優先，方便打包版與 CI 注入；config.ini 供本機開發使用。
        openai_api_key=(os.environ.get("OPENAI_API_KEY") or ai.get("api_key", "")).strip(),
        openai_model=(os.environ.get("OPENAI_MODEL") or ai.get("model", "gpt-5.6-terra")).strip()
        or "gpt-5.6-terra",
    )


# --------------------------------------------------------------------------
# 各券商費率
#
# [fees] 是未指定券商（或不在設定頁上的券商）的費率；[fees.cathay] 這類區塊是各券商的。
# 券商區塊沒寫的欄位用 `fees.BROKER_PRESETS` 的預設值。費率存小數（0.0008 = 0.08%），
# 折扣存乘數（0.28 = 2.8 折），`us_etf_fee` 留空 = ETF 也照費率。
# --------------------------------------------------------------------------

FEE_SECTION = "fees"
# config.ini 的欄位 ↔ profile 欄位
FEE_INI_KEYS: dict[str, str] = {
    "discount": "twDiscount",
    "min_fee": "twMinFee",
    "us_rate": "usRate",
    "us_etf_fee": "usEtfFee",
    "us_min_fee": "usMinFee",
    "uk_rate": "ukRate",
    "uk_min_fee": "ukMinFee",
    # 定期定額：留空 = 照一般費率
    "tw_dca_fee": "twDcaFee",
    "us_dca_rate": "usDcaRate",
    "us_dca_fee": "usDcaFee",
}


def fee_section(broker: str) -> str:
    return f"{FEE_SECTION}.{broker}" if broker else FEE_SECTION


def _fee_raw(cp: configparser.ConfigParser, section: str) -> dict[str, Any]:
    if section not in cp:
        return {}
    sec = cp[section]
    return {prof: sec.get(ini) for ini, prof in FEE_INI_KEYS.items() if ini in sec}


def _fee_table(cp: configparser.ConfigParser) -> dict[str, Any]:
    return fees.table(
        _fee_raw(cp, FEE_SECTION),
        {code: _fee_raw(cp, fee_section(code)) for code in fees.FEE_BROKERS},
    )


def _fee_ini(p: dict[str, Any]) -> dict[str, str]:
    return {ini: ("" if p[prof] is None else f"{p[prof]:g}") for ini, prof in FEE_INI_KEYS.items()}


def save_fees(payload: dict[str, Any]) -> dict[str, Any]:
    """存各券商費率。`payload` 跟 snapshot 的 `fees` 同形狀（`default` ＋ `brokers`）；
    沒送的券商維持原值。回傳整理（夾值）後的整張表。"""
    current = load().fee_table
    default = payload.get("default") if isinstance(payload.get("default"), dict) else None
    sent = payload.get("brokers") if isinstance(payload.get("brokers"), dict) else {}
    unknown = [code for code in sent if code not in fees.FEE_BROKERS]
    if unknown:
        raise ValueError(f"不支援的券商：{', '.join(map(str, unknown))}")
    table = fees.table(
        {**current["default"], **(default or {})},
        {code: {**current["brokers"][code], **(sent.get(code) or {})} for code in fees.FEE_BROKERS},
    )
    sections = {FEE_SECTION: _fee_ini(table["default"])}
    sections.update({fee_section(code): _fee_ini(p) for code, p in table["brokers"].items()})
    save_sections(sections)
    return table


def save_section(section: str, values: dict[str, Any]) -> None:
    """只更新指定區塊的指定欄位，其餘設定原樣保留。"""
    save_sections({section: values})


_INI_FORBIDDEN = ("\r", "\n", "\x00")


def _check_ini_text(label: str, text: str) -> str:
    """INI 的區段、鍵、值不得含換行或 NUL。

    `ConfigParser.write()` 只轉義 `\\n`，不處理 `\\r`；寫檔後再讀回時 `\\r` 會被當成換行，
    一個含 `\\r[cloud]\\renabled = true` 的密碼就能竄改別的區段（例如把持倉推到外部伺服器）。
    """
    if any(ch in text for ch in _INI_FORBIDDEN):
        raise ValueError(f"設定值含有不允許的控制字元（{label}）")
    return text


def save_sections(sections: dict[str, dict[str, Any]]) -> None:
    """一次更新好幾個區塊（寫一次檔）。只動指定的欄位，其餘設定原樣保留。"""
    # 先全部驗證完才動檔案：任何一個欄位不合法就整批拒絕。
    prepared: dict[str, dict[str, str]] = {}
    for section, values in sections.items():
        _check_ini_text("區段名稱", str(section))
        clean: dict[str, str] = {}
        for key, value in values.items():
            if value is None:
                continue
            _check_ini_text("欄位名稱", str(key))
            if isinstance(value, bool):
                value = "true" if value else "false"
            clean[str(key)] = _check_ini_text(str(key), str(value))
        prepared[str(section)] = clean

    with _lock:
        cp = _parser()
        for section, values in prepared.items():
            if section not in cp:
                cp.add_section(section)
            for key, value in values.items():
                cp[section][key] = value
        buffer = io.StringIO()
        cp.write(buffer)
        portfolio.private_write(CONFIG_PATH, buffer.getvalue())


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


def save_sinopac(api_key: str, secret_key: str) -> None:
    save_section("sinopac", {"api_key": api_key, "secret_key": secret_key})


def save_auto_login(provider: str, enabled: bool) -> None:
    """券商的「開啟 App 時自動登入」開關。只寫該券商區塊的 auto_login。"""
    if provider not in (PROVIDER_FUBON, PROVIDER_SINOPAC):
        raise ValueError(f"未知的券商：{provider}")
    save_section(provider, {"auto_login": bool(enabled)})


def save_binance(api_key: str, secret_key: str) -> None:
    save_section("binance", {"api_key": api_key, "secret_key": secret_key})


def save_provider(provider: str) -> str:
    provider = (provider or "").strip().lower()
    if provider not in VALID_PROVIDERS:
        provider = PROVIDER_AUTO
    save_section("app", {"provider": provider})
    return provider
