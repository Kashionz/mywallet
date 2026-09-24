import type { AssetCategory, Rebalance, TargetKey } from '../../../types';
import { ppText, round1 } from '../../../selectors/rebalance';

/**
 * 再平衡試算（純函式）：每個股票類別（台股、美股、加密貨幣）各買賣一筆，現金補
 * 差額，配置會變成什麼樣。
 *
 * 總資產不變，只是搬家：各類的金額 ＋ 現金的變動加起來是 0。刻意不算手續費與稅 ——
 * 這裡回答的是「該搬多少」，實收多少在持股頁的賣出試算。金額：正數＝買進（現金
 * 減少）、負數＝賣出（現金增加）。
 *
 * 各類的現值、目標都拿後端 `rebalance.rows`（跟目標條同一份），總資產＝各列現值
 * 的和 —— 後端只要那一類有持股就會給一列，所以不會漏。
 */

export type Moves = Partial<Record<AssetCategory, number>>;

export interface SimRow {
  key: TargetKey;
  label: string;
  /** 調整前／後的台幣金額 */
  now: number;
  after: number;
  /** 調整前／後佔總資產 %（0..100） */
  pctNow: number;
  pctAfter: number;
  targetPct: number;
  /** 調整後離目標幾個百分點（正＝超配） */
  gap: number;
  /** 調整後落在容許範圍內（跟後端判定「已達標」同一條：|偏離| < band） */
  within: boolean;
}

export interface SimResult {
  rows: SimRow[];
  /** 有任何一類被調整 */
  moved: boolean;
  /** 全部落在容許範圍內 */
  allWithin: boolean;
  /** 調整後偏離最大的那一類 */
  worst: SimRow | null;
  /** 賣超過持有、或現金不夠付：是哪一類 */
  invalid: { key: TargetKey; label: string } | null;
}

/** 可以輸入金額的類別（現金是補差額的那一方，不輸入） */
export const movableKeys = (r: Pick<Rebalance, 'rows'>): AssetCategory[] =>
  r.rows.filter((row) => row.key !== 'cash').map((row) => row.key as AssetCategory);

/** 輸入框的字 → 金額：去掉千分位與空白，其他不合法的字當 0 */
export function parseAmount(raw: string): number {
  const cleaned = raw.replace(/[,\s]/g, '').replace(/^＋|^\+/, '').replace(/^−/, '-');
  if (cleaned === '' || cleaned === '-') return 0;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

/**
 * 建議的搬移金額（四捨五入到元）：要減碼 → 負數、加碼 → 正數、已在範圍內 → 0。
 * 照做的話每一類都回到目標（現金自然也是）。
 */
export function suggestedMoves(r: Pick<Rebalance, 'rows'>): Moves {
  const out: Moves = {};
  for (const row of r.rows) {
    if (row.key === 'cash' || row.action === 'hold') continue;
    const amt = Math.round(Math.abs(row.amount));
    out[row.key as AssetCategory] = row.action === 'add' ? amt : -amt;
  }
  return out;
}

export function simulate(r: Pick<Rebalance, 'rows' | 'band'>, moves: Moves): SimResult {
  const total = r.rows.reduce((a, row) => a + row.current, 0);
  const pctOf = (v: number) => (total > 0 ? (v / total) * 100 : 0);
  const spent = Object.values(moves).reduce((a, v) => a + (v ?? 0), 0);

  const rows = r.rows.map((row): SimRow => {
    const move = row.key === 'cash' ? -spent : (moves[row.key as AssetCategory] ?? 0);
    const after = row.current + move;
    const pctAfter = pctOf(after);
    const gap = pctAfter - row.targetPct;
    return {
      key: row.key,
      label: row.label,
      now: row.current,
      after,
      pctNow: pctOf(row.current),
      pctAfter,
      targetPct: row.targetPct,
      gap,
      within: Math.abs(round1(gap)) < r.band,
    };
  });

  // 比捨入後的值：只有台股／現金時兩者互為相反數，平手取前面的（台股），
  // 不讓浮點誤差決定講哪一類（跟 selectors/rebalance.headlineRow 同一條）
  let worst: SimRow | null = null;
  for (const row of rows) if (!worst || Math.abs(round1(row.gap)) > Math.abs(round1(worst.gap))) worst = row;
  // 差不到一塊錢的負數是四捨五入的零頭，不算不夠
  const bad = rows.find((row) => row.after < -0.5);

  return {
    rows,
    moved: Object.values(moves).some((v) => v),
    allWithin: rows.every((row) => row.within),
    worst,
    invalid: bad ? { key: bad.key, label: bad.label } : null,
  };
}

/** 試算結果的一句話 */
export function simMessage(r: Pick<Rebalance, 'band'>, sim: SimResult): string {
  if (sim.invalid) {
    return sim.invalid.key === 'cash' ? '現金不夠付這麼多買進。' : `${sim.invalid.label}持股不夠賣這麼多。`;
  }
  const worst = sim.worst;
  if (!sim.moved) {
    if (sim.allWithin || !worst) return `目前各類都在目標 ±${r.band}pp 以內。`;
    return `目前偏離最大的是${worst.label} ${ppText(worst.gap)}。`;
  }
  if (sim.allWithin || !worst) return `調整之後各類都落在目標 ±${r.band}pp 以內。`;
  return `調整之後${worst.label}還差目標 ${ppText(worst.gap)}。`;
}
