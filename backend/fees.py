"""台股交易成本試算。

賣出時要付：
- 手續費：成交金額 × 0.1425% × 券商折扣，且有最低收費（多數券商 20 元）
- 證券交易稅：一般股票 0.3%，ETF 0.1%

買進只收手續費，不收證交稅。
"""

from __future__ import annotations

BROKER_FEE_RATE = 0.001425
TAX_RATE_STOCK = 0.003
TAX_RATE_ETF = 0.001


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
