"""台股、美股與英股的交易成本試算。

台股賣出時要付：
- 手續費：成交金額 × 0.1425% × 券商折扣，且有最低收費（多數券商 20 元）
- 證券交易稅：一般股票 0.3%，ETF 0.1%

買進只收手續費，不收證交稅。

英股（倫敦）買進、賣出都只收手續費：成交金額 × 0.15%，沒有最低收費、不另收稅。

美股（國泰複委託）以 USD 計：
- 手續費：個股、特別股成交金額 × 0.08%；ETF 每筆均一價 3 美元
- 賣出另收美國證管會徵費：賣出金額 × 0.00206%，無條件進位到 0.01 美元
- 定期定額的 0.1 美元均一價不支援（一批常是好幾次扣款合在一起）

美股與英股買進的手續費算進持股成本（`portfolio.compute()`），`lot.cost` 仍存成交價；
持股只記批次，所以 ETF 的「每筆」當成每一批一筆，全部賣出當成一筆。
"""

from __future__ import annotations

BROKER_FEE_RATE = 0.001425
TAX_RATE_STOCK = 0.003
TAX_RATE_ETF = 0.001
UK_FEE_RATE = 0.0015
US_STOCK_FEE_RATE = 0.0008
US_ETF_FEE = 3.0
US_SEC_FEE_RATE = 0.0000206


def is_etf(symbol: str) -> bool:
    """台股 ETF 代碼以 00 開頭（0050、006208、009816…）。"""
    return str(symbol).strip().startswith("00")


def buy_fee(amount: float, discount: float = 1.0, min_fee: float = 20.0) -> float:
    """買進手續費。金額為 0 時不收費。"""
    if amount <= 0:
        return 0.0
    return max(min_fee, amount * BROKER_FEE_RATE * discount)


def sell_costs(
    amount: float,
    symbol: str = "",
    discount: float = 1.0,
    min_fee: float = 20.0,
) -> dict[str, float]:
    """賣出的手續費、證交稅與實收淨額。"""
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


def uk_sell_costs(amount: float) -> dict[str, float]:
    """英股賣出的手續費與實收淨額（金額的幣別照呼叫端，費用跟著同一個幣別）。"""
    if amount <= 0:
        return {"fee": 0.0, "tax": 0.0, "total": 0.0, "net": 0.0}
    fee = amount * UK_FEE_RATE
    return {"fee": round(fee, 2), "tax": 0.0, "total": round(fee, 2), "net": round(amount - fee, 2)}


def us_trade_fee(amount: float, etf: bool) -> float:
    """美股一筆的手續費（USD）：ETF 均一價 3 美元，個股 0.08%。金額為 0 時不收費。"""
    if amount <= 0:
        return 0.0
    return US_ETF_FEE if etf else amount * US_STOCK_FEE_RATE


def us_sec_fee(amount: float) -> float:
    """美股賣出的證管會徵費（USD），無條件進位到 0.01 美元。"""
    if amount <= 0:
        return 0.0
    # 先去掉浮點誤差，免得剛好整分的金額被進位成多一分
    # 無條件進位：-(-x // 1)。共用模組只能 import 白名單（cloud/test_snapshot），不用 math
    cents = round(amount * US_SEC_FEE_RATE * 100, 6)
    return -(-cents // 1) / 100
