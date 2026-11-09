"""台股、美股與英股的交易成本試算，費率依券商而不同。

台股賣出時要付：
- 手續費：成交金額 × 0.1425% × 券商折扣，且有最低收費
- 證券交易稅：一般股票 0.3%，ETF 0.1%（法定稅率，不分券商）

買進只收手續費，不收證交稅。

美股（複委託）以 USD 計：
- 手續費：成交金額 × 券商費率；ETF 若券商有均一價（例如國泰每筆 3 美元）就用均一價
- 賣出另收美國證管會徵費：賣出金額 × 0.00206%，無條件進位到 0.01 美元（法定，不分券商）

定期定額（只有買進）另有費率，見下面的 `twDcaFee` / `usDcaRate` / `usDcaFee`。

英股（倫敦）買進、賣出都只收手續費：成交金額 × 券商費率，不另收稅。

美股與英股買進的手續費算進持股成本（`portfolio.compute()`），`lot.cost` 仍存成交價；
持股只記批次，所以 ETF 的「每筆」當成每一批一筆，全部賣出時每家券商各算一筆。

## 費率表

每家券商一份「費率設定」（profile），沒標券商或不在表上的券商用 `default`：

    {"default": {...}, "brokers": {"cathay": {...}, "sinopac": {...}, "fubon": {...}}}

profile 的欄位（JSON 用 camelCase，因為整張表會原樣進 snapshot 與雲端 envelope）：

- `twDiscount` / `twMinFee`：台股手續費折扣（0.28 = 2.8 折）與每筆最低手續費（台幣）
- `usRate` / `usEtfFee` / `usMinFee`：美股費率、ETF 每筆均一價（None = ETF 也照費率）、
  每筆最低手續費（USD）
- `ukRate` / `ukMinFee`：英股費率與每筆最低手續費（跟著成交幣別）
- `twDcaFee`：台股定期定額每筆扣款的固定手續費（台幣）；None = 照一般台股費率
- `usDcaFee` / `usDcaRate`：美股定期定額每筆固定手續費（USD）或費率（無最低收費）；
  有固定費就用固定費（ETF 也是），兩個都 None = 照一般美股費率

持股只記批次，一批定期定額常是好幾次扣款合在一起，所以固定費當成「一批一筆」，
會低估；照費率算的不受影響。英股沒有定期定額。

`BROKER_PRESETS` 是 2026-11 查到的電子下單牌告／常見優惠，只是第一次使用時的預設值，
實際費率因人而異（新戶優惠、月退、交易量級距），使用者可以在設定頁改。

本模組在雲端容器裡跑（見 cloud/test_snapshot 的 import 白名單），所以不 import 任何東西；
券商代號由呼叫端先用 `brokers.normalize()` 收斂好。
"""

from __future__ import annotations

from typing import Any

BROKER_FEE_RATE = 0.001425
TAX_RATE_STOCK = 0.003
TAX_RATE_ETF = 0.001
US_SEC_FEE_RATE = 0.0000206

# 舊常數：未指定券商時的美股、英股費率（國泰複委託）。測試與舊呼叫端仍會引用
UK_FEE_RATE = 0.0015
US_STOCK_FEE_RATE = 0.0008
US_ETF_FEE = 3.0

PROFILE_KEYS = (
    "twDiscount",
    "twMinFee",
    "usRate",
    "usEtfFee",
    "usMinFee",
    "ukRate",
    "ukMinFee",
    "twDcaFee",
    "usDcaRate",
    "usDcaFee",
)

# 可以是 None 的欄位（None = 沒有均一價／照一般費率），其他欄位一定是數字
NULLABLE_KEYS = frozenset({"usEtfFee", "twDcaFee", "usDcaRate", "usDcaFee"})

# 未指定券商：台股無折扣、最低 20 元（設定檔沒寫時）；美股、英股照國泰複委託
DEFAULT_PROFILE: dict[str, Any] = {
    "twDiscount": 1.0,
    "twMinFee": 20.0,
    "usRate": US_STOCK_FEE_RATE,
    "usEtfFee": US_ETF_FEE,
    "usMinFee": 0.0,
    "ukRate": UK_FEE_RATE,
    "ukMinFee": 0.0,
    "twDcaFee": None,
    "usDcaRate": None,
    "usDcaFee": None,
}

# 設定頁上可以各自設定的券商（順序 = 畫面順序）。其他券商一律用 default
FEE_BROKERS = ("cathay", "sinopac", "fubon")

# 2026-11 查到的牌告／常見優惠（各來源說法不一，只當第一次的預設值）：
# - 國泰：台股電子 2.8 折、低收 1 元；美股個股 0.08%、ETF 每筆 3 美元，無低收
# - 永豐（大戶投）：台股電子 2 折、低收 1 元；美股 0.08%（ETF 也是 0.08%），無低收
# - 富邦：台股電子舊戶 2.8 折、低收 1 元；美股原費率 0.25%（新戶優惠 0.06% 有資格限制）
# 英股三家都查不到公開費率，先沿用 0.15%
# 定期定額（多半是到 2026-12-31 的優惠）：
# - 國泰：台股每筆 1 元；美股每筆 0.1 美元
# - 永豐（豐存股）：台股每筆 1 元；美股每筆 0.01 美元
# - 富邦：台股每筆 1 元（扣款 1 萬元以下，來源說法不一）；美股 0.1%、無低收
BROKER_PRESETS: dict[str, dict[str, Any]] = {
    "cathay": {
        "twDiscount": 0.28,
        "twMinFee": 1.0,
        "usRate": 0.0008,
        "usEtfFee": 3.0,
        "usMinFee": 0.0,
        "ukRate": 0.0015,
        "ukMinFee": 0.0,
        "twDcaFee": 1.0,
        "usDcaRate": None,
        "usDcaFee": 0.1,
    },
    "sinopac": {
        "twDiscount": 0.2,
        "twMinFee": 1.0,
        "usRate": 0.0008,
        "usEtfFee": None,
        "usMinFee": 0.0,
        "ukRate": 0.0015,
        "ukMinFee": 0.0,
        "twDcaFee": 1.0,
        "usDcaRate": None,
        "usDcaFee": 0.01,
    },
    "fubon": {
        "twDiscount": 0.28,
        "twMinFee": 1.0,
        "usRate": 0.0025,
        "usEtfFee": None,
        "usMinFee": 0.0,
        "ukRate": 0.0015,
        "ukMinFee": 0.0,
        "twDcaFee": 1.0,
        "usDcaRate": 0.001,
        "usDcaFee": None,
    },
}

# 欄位的合理範圍。超出就夾回來 —— 設定頁有擋，這裡是 config.ini 手改或舊資料的保險
_BOUNDS: dict[str, tuple[float, float]] = {
    "twDiscount": (0.01, 1.0),
    "twMinFee": (0.0, 1000.0),
    "usRate": (0.0, 0.05),
    "usEtfFee": (0.0, 1000.0),
    "usMinFee": (0.0, 1000.0),
    "ukRate": (0.0, 0.05),
    "ukMinFee": (0.0, 1000.0),
    "twDcaFee": (0.0, 1000.0),
    "usDcaRate": (0.0, 0.05),
    "usDcaFee": (0.0, 1000.0),
}


def _num(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(str(value).strip()) if isinstance(value, str) else float(value)
    except (TypeError, ValueError):
        return None
    return out if out == out else None  # NaN 當沒填


def profile(raw: dict[str, Any] | None = None, base: dict[str, Any] | None = None) -> dict[str, Any]:
    """整理成一份完整的 profile：缺的欄位用 `base`（預設 `DEFAULT_PROFILE`）補，
    數值夾在合理範圍內。`NULLABLE_KEYS` 的欄位明確給 None 或空字串 = 沒有這項
    （ETF 也照費率、定期定額照一般費率）。"""
    src = raw or {}
    fallback = base or DEFAULT_PROFILE
    out: dict[str, Any] = {}
    for key in PROFILE_KEYS:
        lo, hi = _BOUNDS[key]
        if key in NULLABLE_KEYS and key in src and src[key] in (None, ""):
            out[key] = None
            continue
        value = _num(src.get(key)) if key in src else None
        if value is None:
            value = fallback.get(key)
            if value is None:
                out[key] = None
                continue
            value = float(value)
        out[key] = round(max(lo, min(hi, value)), 6)
    return out


def table(
    default: dict[str, Any] | None = None,
    broker_profiles: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """組一張費率表。券商 profile 缺的欄位用該券商的預設值（`BROKER_PRESETS`）補，
    不在預設表上的券商用 default 補。沒給任何東西 = 全部用 `DEFAULT_PROFILE`。"""
    base = profile(default)
    out: dict[str, dict[str, Any]] = {}
    for code, raw in (broker_profiles or {}).items():
        code = str(code or "").strip()
        if not code:
            continue
        out[code] = profile(raw, BROKER_PRESETS.get(code, base))
    return {"default": base, "brokers": out}


def to_json(fee_table: dict[str, Any]) -> dict[str, Any]:
    """放進 snapshot／envelope 的形狀。`discount` / `minFee` 是舊欄位（未指定券商的台股
    費率），舊版前端與還沒更新的雲端仍讀它。"""
    default = fee_table["default"]
    return {
        "discount": default["twDiscount"],
        "minFee": default["twMinFee"],
        "default": dict(default),
        "brokers": {code: dict(p) for code, p in fee_table["brokers"].items()},
    }


def from_json(raw: dict[str, Any] | None) -> dict[str, Any]:
    """把 envelope 的 `fees` 讀回費率表。舊 agent 只推 `discount` / `minFee`：
    那就只有 default，所有券商都套它（跟舊行為一樣）。"""
    raw = raw or {}
    default = raw.get("default")
    if not isinstance(default, dict):
        default = {}
        if raw.get("discount") is not None:
            default["twDiscount"] = raw.get("discount")
        if raw.get("minFee") is not None:
            default["twMinFee"] = raw.get("minFee")
    brokers_raw = raw.get("brokers")
    return table(default, brokers_raw if isinstance(brokers_raw, dict) else None)


def profile_for(fee_table: dict[str, Any] | None, broker: str) -> dict[str, Any]:
    """某家券商的 profile（代號由呼叫端先 normalize）；沒有就用 default。"""
    if not fee_table:
        return DEFAULT_PROFILE
    return fee_table["brokers"].get(broker or "") or fee_table["default"]


# --------------------------------------------------------------------------
# 試算
# --------------------------------------------------------------------------


def is_etf(symbol: str) -> bool:
    """台股 ETF 代碼以 00 開頭（0050、006208、009816…）。"""
    return str(symbol).strip().startswith("00")


def buy_fee(amount: float, discount: float = 1.0, min_fee: float = 20.0) -> float:
    """台股買進手續費。金額為 0 時不收費。"""
    if amount <= 0:
        return 0.0
    return max(min_fee, amount * BROKER_FEE_RATE * discount)


def sell_costs(
    amount: float,
    symbol: str = "",
    discount: float = 1.0,
    min_fee: float = 20.0,
) -> dict[str, float]:
    """台股賣出的手續費、證交稅與實收淨額。"""
    if amount <= 0:
        return {"fee": 0.0, "tax": 0.0, "total": 0.0, "net": 0.0}

    fee = max(min_fee, amount * BROKER_FEE_RATE * discount)
    tax = amount * (TAX_RATE_ETF if is_etf(symbol) else TAX_RATE_STOCK)
    total = fee + tax
    return {
        "fee": round(fee, 2),
        "tax": round(tax, 2),
        "total": round(total, 2),
        "net": round(amount - total, 2),
    }


def uk_fee(amount: float, rate: float = UK_FEE_RATE, min_fee: float = 0.0) -> float:
    """英股一筆的手續費（買賣都一樣）。金額為 0 時不收費。"""
    if amount <= 0:
        return 0.0
    return max(min_fee, amount * rate)


def uk_sell_costs(amount: float, rate: float = UK_FEE_RATE, min_fee: float = 0.0) -> dict[str, float]:
    """英股賣出的手續費與實收淨額（金額的幣別照呼叫端，費用跟著同一個幣別）。"""
    if amount <= 0:
        return {"fee": 0.0, "tax": 0.0, "total": 0.0, "net": 0.0}
    fee = uk_fee(amount, rate, min_fee)
    return {"fee": round(fee, 2), "tax": 0.0, "total": round(fee, 2), "net": round(amount - fee, 2)}


def us_trade_fee(
    amount: float,
    etf: bool,
    rate: float = US_STOCK_FEE_RATE,
    etf_fee: float | None = US_ETF_FEE,
    min_fee: float = 0.0,
) -> float:
    """美股一筆的手續費（USD）：ETF 有均一價就用均一價，其他照費率、不低於最低收費。
    金額為 0 時不收費。"""
    if amount <= 0:
        return 0.0
    if etf and etf_fee is not None:
        return etf_fee
    return max(min_fee, amount * rate)


def us_sec_fee(amount: float) -> float:
    """美股賣出的證管會徵費（USD），無條件進位到 0.01 美元。"""
    if amount <= 0:
        return 0.0
    # 先去掉浮點誤差，免得剛好整分的金額被進位成多一分
    # 無條件進位：-(-x // 1)。共用模組只能 import 白名單（cloud/test_snapshot），不用 math
    cents = round(amount * US_SEC_FEE_RATE * 100, 6)
    return -(-cents // 1) / 100


def _pct(rate: float) -> str:
    return f"{round(rate * 100, 4):g}%"


def us_fee_note(p: dict[str, Any], etf: bool | None) -> str:
    """美股手續費的說明（畫面上接在「手續費 · 」後面）。"""
    rate = _pct(p["usRate"])
    if p.get("usEtfFee") is None:
        # ETF 跟個股同一個費率，是不是 ETF 都一樣
        return rate
    if etf:
        return f"ETF 每筆 US${p['usEtfFee']:g}"
    return rate if etf is not None else f"{rate}（未確認是否為 ETF）"


def uk_fee_note(p: dict[str, Any]) -> str:
    return _pct(p["ukRate"])


# --------------------------------------------------------------------------
# 定期定額
# --------------------------------------------------------------------------


def tw_dca_fee(amount: float, p: dict[str, Any]) -> float:
    """台股定期定額一次扣款的買進手續費：有固定費用固定費，沒有就照一般台股費率。"""
    if amount <= 0:
        return 0.0
    flat = p.get("twDcaFee")
    if flat is not None:
        return float(flat)
    return buy_fee(amount, p["twDiscount"], p["twMinFee"])


def us_dca_fee(amount: float, etf: bool, p: dict[str, Any]) -> float:
    """美股定期定額一次扣款的手續費（USD）：固定費 → 定期定額費率 → 一般費率。"""
    if amount <= 0:
        return 0.0
    if p.get("usDcaFee") is not None:
        return float(p["usDcaFee"])
    if p.get("usDcaRate") is not None:
        return amount * float(p["usDcaRate"])
    return us_trade_fee(amount, etf, p["usRate"], p["usEtfFee"], p["usMinFee"])


def us_dca_note(p: dict[str, Any], etf: bool | None) -> str:
    """美股定期定額的手續費說明。"""
    if p.get("usDcaFee") is not None:
        return f"定期定額每筆 US${p['usDcaFee']:g}"
    if p.get("usDcaRate") is not None:
        return f"定期定額 {_pct(p['usDcaRate'])}"
    return us_fee_note(p, etf)
