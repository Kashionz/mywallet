/**
 * 本息平均攤還：年利率 ↔ 月付（前端表單即時互推）。
 * 後端只存欄位，不算這套公式。見
 * docs/superpowers/specs/2026-08-04-liability-amortization-design.md
 */

const RATE_HI = 1000; // 年利率 % 搜尋上界
const RATE_ITERS = 80;

/** 已知本金、年利率 %、期數 → 月付。條件不足或無解回 null。 */
export function monthlyPaymentFromRate(
  principal: number,
  annualRatePct: number,
  months: number,
): number | null {
  if (!(principal > 0) || !(months > 0) || !Number.isFinite(principal)) return null;
  if (!Number.isFinite(annualRatePct) || annualRatePct < 0) return null;
  const n = Math.trunc(months);
  if (n <= 0) return null;

  const r = annualRatePct / 100 / 12;
  if (Math.abs(r) < 1e-15) return principal / n;
  const factor = (1 + r) ** n;
  if (!Number.isFinite(factor) || factor <= 1) return null;
  return (principal * r * factor) / (factor - 1);
}

/**
 * 已知本金、月付、期數 → 年利率 %。
 * 月付連零利率都還不完本金時回 null。
 */
export function annualRateFromPayment(
  principal: number,
  payment: number,
  months: number,
): number | null {
  if (!(principal > 0) || !(payment > 0) || !(months > 0)) return null;
  if (!Number.isFinite(principal) || !Number.isFinite(payment)) return null;
  const n = Math.trunc(months);
  if (n <= 0) return null;

  // 零利率下限：月付 * n 必須至少還清本金
  if (payment * n < principal - 1e-6) return null;
  if (Math.abs(payment * n - principal) <= 1e-6) return 0;

  let lo = 0;
  let hi = RATE_HI;
  // 若上界仍付不足（極高利率也該更高月付）—— 理論上 payment 很大時 rate 高
  const pmtAtHi = monthlyPaymentFromRate(principal, hi, n);
  if (pmtAtHi != null && payment > pmtAtHi + 1e-6) {
    // 超過搜尋上界：仍回上界附近，避免無限
    hi = RATE_HI * 10;
  }

  for (let i = 0; i < RATE_ITERS; i++) {
    const mid = (lo + hi) / 2;
    const pmt = monthlyPaymentFromRate(principal, mid, n);
    if (pmt == null) return null;
    if (pmt > payment) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}

/** 表單顯示用：去掉多餘尾 0，最多 maxDecimals 位。 */
export function formatCalcNumber(value: number, maxDecimals: number): string {
  if (!Number.isFinite(value)) return '';
  const fixed = value.toFixed(maxDecimals);
  return fixed.replace(/\.?0+$/, '') || '0';
}
