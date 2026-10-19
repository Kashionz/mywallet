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
 * - 各類的比重從同一組金額算，最後一類 = 100 − 前面各類，加起來一定是 100.0%。
 *
 * 類別：台股（`stock`，沿用舊鍵名）、美股、加密貨幣、現金。後端的 `rows` 一定有
 * 台股與現金；美股、加密貨幣只有設了目標或有持股時才出現 —— 只有兩列時，每一個
 * 字都跟以前一樣。
 */

import type { Rebalance, RebalanceRow, TargetKey } from '../types';

export const TARGET_KEYS: readonly TargetKey[] = ['stock', 'usStock', 'crypto', 'cash'];

export const TARGET_LABELS: Record<TargetKey, string> = {
  stock: '台股',
  usStock: '海外股',
  crypto: '加密貨幣',
  cash: '現金',
};

/** 各類在結構條、目標條、圖例上的顏色。台股／現金沿用主色／次色，隨主題換 */
export const TARGET_COLORS: Record<TargetKey, string> = {
  stock: 'var(--accent)',
  usStock: 'var(--chart-3)',
  crypto: 'var(--chart-4)',
  cash: 'var(--accent-2)',
};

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

/** 目標裡有哪幾類（照 rows 的順序）。沒有 rows（沒設目標、測試只給 targets）→ 台股／現金 */
const goalKeys = (r: Pick<Rebalance, 'targets'> & { rows?: readonly RebalanceRow[] }): TargetKey[] =>
  r.rows && r.rows.length > 0 ? r.rows.map((x) => x.key) : ['stock', 'cash'];

/** 目標比例「70 / 30」（台股 / 現金）、「50 / 20 / 10 / 20」，hero 與建議句子共用 */
export const goalText = (r: Pick<Rebalance, 'targets'> & { rows?: readonly RebalanceRow[] }): string =>
  goalKeys(r)
    .map((k) => targetNum(r.targets[k] ?? 0))
    .join(' / ');

/** 上面那串數字是哪幾類：「台股 / 現金 目標」 */
export const goalCaption = (r: Pick<Rebalance, 'targets'> & { rows?: readonly RebalanceRow[] }): string =>
  `${goalKeys(r)
    .map((k) => TARGET_LABELS[k])
    .join(' / ')} 目標`;

/**
 * 一組比重（0..1 的比例）的文字。都不是負的而且加起來是 1 時，最後一個寫成
 * 100 − 前面的和，保證加總 100.0%；否則各自捨入。
 */
export function shareLabelList(ratios: readonly number[]): string[] {
  const rounded = ratios.map((x) => round1(x * 100));
  const complement =
    ratios.length > 1 && ratios.every((x) => x >= 0) && Math.abs(ratios.reduce((a, x) => a + x, 0) - 1) < 1e-9;
  if (complement) {
    const head = rounded.slice(0, -1).reduce((a, x) => a + x, 0);
    rounded[rounded.length - 1] = round1(100 - head);
  }
  return rounded.map((x) => `${x.toFixed(1)}%`);
}

/**
 * 台股／現金兩個比重的文字（0..1 的比例）。兩者都不是負的而且加起來是 1 時，
 * 現金寫成 100 − 台股，保證加總 100.0%；否則各自捨入。
 */
export function shareLabels(stock: number, cash: number): { stock: string; cash: string } {
  const [s, c] = shareLabelList([stock, cash]) as [string, string];
  return { stock: s, cash: c };
}

/**
 * 目標條的現值比重（「73.7%」）。從各列的金額算（跟總覽 hero 的結構條同一個
 * 比例），不是拿後端已經捨入到兩位的 `currentPct` 再捨入一次。
 */
export function currentLabels(rows: readonly RebalanceRow[]): Record<TargetKey, string> {
  const out: Record<TargetKey, string> = { stock: '—', usStock: '—', crypto: '—', cash: '—' };
  const sum = rows.reduce((a, r) => a + r.current, 0);
  const hasBoth = rows.some((r) => r.key === 'stock') && rows.some((r) => r.key === 'cash');
  if (hasBoth && sum > 0) {
    const labels = shareLabelList(rows.map((r) => r.current / sum));
    rows.forEach((r, i) => (out[r.key] = labels[i]!));
  } else {
    for (const r of rows) out[r.key] = `${round1(r.currentPct).toFixed(1)}%`;
  }
  return out;
}

/**
 * 最需要處理的那一類：|偏離| 最大的一列（同樣大時取前面的 —— 只有台股／現金
 * 兩列時兩者互為相反數，所以永遠是台股，跟以前一樣）。hero 與總覽 KPI 的主數字。
 */
export function headlineRow(r: Pick<Rebalance, 'rows'>): RebalanceRow | null {
  let best: RebalanceRow | null = null;
  for (const row of r.rows) {
    if (!best || Math.abs(round1(row.driftPct)) > Math.abs(round1(best.driftPct))) best = row;
  }
  return best;
}

/**
 * 現金超配時要「投入」到哪裡：低配的那幾類（「投入台股」「投入美股、加密貨幣」）。
 * 都沒有低配（理論上不會）→「投入投資」。
 */
export function cashDestination(rows: readonly RebalanceRow[]): string {
  const under = rows.filter((r) => r.key !== 'cash' && r.action === 'add').map((r) => r.label);
  return `投入${under.length ? under.join('、') : '投資'}`;
}

/**
 * 要不要亮提醒色：超出容許帶（需要調整）。舊後端沒有 `balanced` → 看每一列
 * 是不是都「已達標」。
 */
export const driftWarn = (r: Pick<Rebalance, 'balanced' | 'rows'>): boolean =>
  !(r.balanced ?? r.rows.every((row) => row.action === 'hold'));

/**
 * 目標還沒存時的預覽：照新的目標比例重算每一列的目標金額、偏離與動作。算法跟後端
 * `portfolio.compute` 的 rebalance 同一條（總資產＝各列現值的和；|偏離| < band 算
 * 達標），所以存檔後回來的數字跟預覽一樣。`keys` 裡後端還沒給列的類別（剛加進來的
 * 美股、加密貨幣）現值當 0。
 *
 * 只算類別層級 —— 每一檔該買賣幾股是後端分攤的，這裡不做。
 */
export function previewRows(
  r: Pick<Rebalance, 'rows' | 'band'>,
  targets: Readonly<Record<TargetKey, number>>,
  keys: readonly TargetKey[],
): RebalanceRow[] {
  const total = r.rows.reduce((a, row) => a + row.current, 0);
  return keys.map((key) => {
    const base = r.rows.find((row) => row.key === key);
    const current = base?.current ?? 0;
    const targetPct = targets[key] ?? 0;
    const targetValue = (total * targetPct) / 100;
    const drift = current - targetValue;
    const driftPct = total > 0 ? (drift / total) * 100 : 0;
    return {
      key,
      label: base?.label ?? TARGET_LABELS[key],
      current,
      currentPct: total > 0 ? (current / total) * 100 : 0,
      targetPct,
      targetValue,
      drift,
      driftPct,
      action: Math.abs(driftPct) < r.band ? 'hold' : drift > 0 ? 'reduce' : 'add',
      amount: Math.abs(drift),
    };
  });
}
