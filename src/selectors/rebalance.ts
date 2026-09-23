/**
 * 目標配置的數字怎麼寫：偏離幾 pp、台股／現金各佔幾 %、要不要亮提醒色。純函式。
 *
 * **只有這一份。** 總覽的 KPI、投資 › 目標配置的 hero、目標條、建議句子、手機
 * 「今天」以前各自格式化同一個 `driftPct`，捨入方式不一樣（`Math.round`、
 * `toFixed`、`toLocaleString`），於是同一個畫面上方寫 +3.7pp、下方寫 +3.6pp；
 * 比重也是一邊 26.3%、一邊 26.4%，兩個加起來 100.1%。
 *
 * 規則：
 * - 一位小數，.5 一律遠離 0（`round1`；1e-9 吃掉浮點誤差，3.65 × 10 在浮點數裡
 *   是 36.499…）。
 * - 正負號看**捨入後**的值：−0.04 寫「0.0pp」，不會出現「−0.0pp」。
 * - 台股與現金的比重從同一組金額算，現金 = 100 − 台股，兩個加起來一定是 100.0%。
 */

import type { Rebalance, RebalanceRow } from '../types';

/** 四捨五入到一位小數（.5 遠離 0） */
export const round1 = (n: number): number => {
  const r = (Math.sign(n) * Math.round(Math.abs(n) * 10 + 1e-9)) / 10;
  return r === 0 ? 0 : r; // 不要 −0
};

/** 偏離的正負號與數字（hero 要把「pp」單位另外排版） */
export function ppParts(n: number): { sign: '+' | '−' | ''; value: string } {
  const r = round1(n);
  return { sign: r > 0 ? '+' : r < 0 ? '−' : '', value: Math.abs(r).toFixed(1) };
}

/** 「+3.7pp」「−1.2pp」「0.0pp」；`signed = false` → 「3.7pp」（建議句子裡的「超配 3.7pp」） */
export function ppText(n: number, signed = true): string {
  const { sign, value } = ppParts(n);
  return `${signed ? sign : ''}${value}pp`;
}

/** 目標比例：使用者輸入的，通常是整數（「70%」），有小數才寫一位 */
export const targetPctText = (n: number): string => `${targetNum(n)}%`;

/**
 * 目標比例的數字（不帶 %）：整數照寫，否則一位小數。後端存的目標是兩位小數
 * （2:1 會變成 66.67 / 33.33），畫面上一律跟目標條的「66.7%」同一個捨入。
 */
export const targetNum = (n: number): string => (Number.isInteger(n) ? String(n) : round1(n).toFixed(1));

/** 目標比例「70 / 30」（台股 / 現金），hero 與建議句子共用 */
export const goalText = (r: Pick<Rebalance, 'targets'>): string => `${targetNum(r.targets.stock)} / ${targetNum(r.targets.cash)}`;

/**
 * 台股／現金兩個比重的文字（0..1 的比例）。兩者都不是負的而且加起來是 1 時，
 * 現金寫成 100 − 台股，保證加總 100.0%；否則各自捨入。
 */
export function shareLabels(stock: number, cash: number): { stock: string; cash: string } {
  const s = round1(stock * 100);
  const complement = stock >= 0 && cash >= 0 && Math.abs(stock + cash - 1) < 1e-9;
  const c = complement ? round1(100 - s) : round1(cash * 100);
  return { stock: `${s.toFixed(1)}%`, cash: `${c.toFixed(1)}%` };
}

/**
 * 目標條的現值比重（「73.7%」）。從兩列的金額算（跟總覽 hero 的結構條同一個
 * 比例），不是拿後端已經捨入到兩位的 `currentPct` 再捨入一次。
 */
export function currentLabels(rows: readonly RebalanceRow[]): Record<RebalanceRow['key'], string> {
  const stock = rows.find((r) => r.key === 'stock');
  const cash = rows.find((r) => r.key === 'cash');
  const sum = (stock?.current ?? 0) + (cash?.current ?? 0);
  if (stock && cash && sum > 0) return shareLabels(stock.current / sum, cash.current / sum);
  return {
    stock: stock ? `${round1(stock.currentPct).toFixed(1)}%` : '—',
    cash: cash ? `${round1(cash.currentPct).toFixed(1)}%` : '—',
  };
}

/**
 * 要不要亮提醒色：超出容許帶（需要調整）。舊後端沒有 `balanced` → 看每一列
 * 是不是都「已達標」。
 */
export const driftWarn = (r: Pick<Rebalance, 'balanced' | 'rows'>): boolean =>
  !(r.balanced ?? r.rows.every((row) => row.action === 'hold'));
