import { monthFlow, type FlowRow, type MonthFlow } from '../../../selectors/cashflow';
import { shiftMonth } from '../../../selectors/dates';

export interface MonthPoint extends MonthFlow {
  /** YYYY-MM */
  month: string;
}

/**
 * 現金流的「近幾個月」：以 `month` 為最後一個月往回 `n` 個月，但不早於
 * `min`（最早有紀錄的月）—— 還沒開始記的月份畫成 0 會像是「那幾個月沒收入」。
 * 舊到新排列。
 */
export function monthSeries(rows: readonly FlowRow[], month: string, min: string, n = 6): MonthPoint[] {
  const out: MonthPoint[] = [];
  for (let i = n - 1; i >= 0; i -= 1) {
    const m = shiftMonth(month, -i);
    if (m < min) continue;
    out.push({ month: m, ...monthFlow(rows, m) });
  }
  return out;
}

/**
 * 儲蓄率：淨流入 ÷ 收入。沒有收入的月份沒有意義（回 null，不是 −∞%）。
 * 收入與支出都是「記下來的」數字，不動現金 —— 這是記帳上的比例，不是現金餘額的變化。
 */
export function savingsRate(m: Pick<MonthFlow, 'income' | 'net'>): number | null {
  return m.income > 0 ? m.net / m.income : null;
}
