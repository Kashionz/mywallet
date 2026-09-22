/**
 * 淨值走勢：區間定義與「一個區間要畫什麼」。純函式。
 *
 * **缺值不等於 0。** `netWorth` / `liabilities` 是後來才加進 `history.FIELDS` 的，
 * 在那之前的每一天都是 null。這裡原樣保留 null（畫圖時斷開、不補 0）——
 * 補 0 會畫出一段「淨資產從 0 爬上來」的假斜坡，而那段期間只是還沒有這個欄位。
 */

import type { HistoryPoint } from '../types';

export type RangeId = '30D' | '90D' | '1Y' | 'ALL';

export interface RangeDef {
  id: RangeId;
  /** `GET /api/history?days=`；0 = 全部 */
  days: number;
  /** 區間鈕上的字 */
  label: string;
  /** 句子裡用的名稱：「90 天變化」 */
  name: string;
}

export const RANGES: readonly RangeDef[] = [
  { id: '30D', days: 30, label: '30D', name: '30 天' },
  { id: '90D', days: 90, label: '90D', name: '90 天' },
  { id: '1Y', days: 365, label: '1Y', name: '1 年' },
  { id: 'ALL', days: 0, label: 'ALL', name: '全部' },
];

export const DEFAULT_RANGE: RangeId = '90D';

export const rangeDef = (id: RangeId): RangeDef => RANGES.find((r) => r.id === id) ?? RANGES[1]!;

export interface TrendStats {
  max: number;
  min: number;
  /** 最大回撤 %（≤ 0，例如 −5.2） */
  maxDrawdownPct: number;
  /** 區間內的記錄筆數 */
  days: number;
}

export interface TrendSeries {
  dates: string[];
  /** 淨資產（總資產 − 負債）。那天還沒有這個欄位 → null，**不是 0** */
  net: (number | null)[];
  /** 成本基準：股票以成本計 ＋ 現金（`stockCostValue + cashTwd`）。缺任一個 → null */
  cost: (number | null)[];
  /** 總資產（不含負債）。每一點都有 —— 沒有總資產的點不進序列 */
  total: number[];
  /**
   * 區間變化用哪一條算：
   * - `'net'`：區間第一天就有淨資產 → 淨資產的頭尾差；
   * - `'total'`：第一天還沒有淨資產欄位（或整段都沒有）→ 改用總資產的頭尾差。
   *   不拿「第一個有淨資產的那天」去比 —— 那樣「全部」算出來的其實是
   *   欄位出現之後那一段，標籤卻寫全部。
   */
  basis: 'net' | 'total';
  /** 最後 − 第一（依 basis）。少於兩點 → null */
  delta: number | null;
  /** delta ÷ 第一點 × 100。第一點 ≤ 0 → null */
  pct: number | null;
  /** X 軸刻度（兩端對齊、平均分佈） */
  ticks: string[];
  /** 依 basis 那條線的區間統計；沒有點 → null */
  stats: TrendStats | null;
}

const num = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** 最高、最低、最大回撤（跟 HistoryChart 的算法相同：由前高算起的最大跌幅） */
export function seriesStats(values: readonly number[]): TrendStats | null {
  if (values.length === 0) return null;
  let peak = -Infinity;
  let drawdown = 0;
  for (const v of values) {
    if (v > peak) peak = v;
    if (peak > 0) drawdown = Math.min(drawdown, ((v - peak) / peak) * 100);
  }
  return { max: Math.max(...values), min: Math.min(...values), maxDrawdownPct: drawdown, days: values.length };
}

/** 平均取 n 個索引（含頭尾），重複的去掉 */
function spread(length: number, n: number): number[] {
  if (length <= 0) return [];
  if (length === 1) return [0];
  const out: number[] = [];
  for (let k = 0; k < n; k++) {
    const i = Math.round((k * (length - 1)) / (n - 1));
    if (out.at(-1) !== i) out.push(i);
  }
  return out;
}

/** 依索引平均取 5 個點、用 `fmt` 排版，重複的去掉 */
function spreadLabels(dates: readonly string[], fmt: (d: string) => string): string[] {
  const labels = spread(dates.length, 5).map((i) => fmt(dates[i]!));
  return labels.filter((l, i) => labels.indexOf(l) === i);
}

const yearMonth = (d: string): string => d.slice(0, 7);
const monthDay = (d: string): string => d.slice(5, 10);

/**
 * X 軸刻度：
 * - 30D／90D：5 個 `MM-DD`；
 * - 1Y：5 個 `YYYY-MM`；
 * - ALL：每年一個 `YYYY`。紀錄還不滿兩個年份時（只有一個「2026」撐不起一條軸），
 *   退回 `YYYY-MM`，還是不到兩格就 `MM-DD`。
 * 前兩種是依索引平均取點 —— 走勢圖的 X 是依索引排的（交易日），刻度要對得上。
 */
export function trendTicks(dates: readonly string[], range: RangeId): string[] {
  if (range === 'ALL') {
    const years = [...new Set(dates.map((d) => d.slice(0, 4)))];
    if (years.length >= 2) return years;
    const months = spreadLabels(dates, yearMonth);
    return months.length >= 2 ? months : spreadLabels(dates, monthDay);
  }
  return spreadLabels(dates, range === '1Y' ? yearMonth : monthDay);
}

export function trendSeries(points: readonly HistoryPoint[], range: RangeId): TrendSeries {
  const rows = points.filter((p): p is HistoryPoint & { total: number } => num(p.total) !== null);
  const dates = rows.map((p) => p.date);
  const total = rows.map((p) => p.total);
  const net = rows.map((p) => num(p.netWorth));
  const cost = rows.map((p) => {
    const stock = num(p.stockCostValue);
    const cash = num(p.cashTwd);
    return stock === null || cash === null ? null : stock + cash;
  });

  const basis: 'net' | 'total' = net.length > 0 && net[0] !== null ? 'net' : 'total';
  const line: number[] = basis === 'net' ? net.filter((v): v is number => v !== null) : total;

  let delta: number | null = null;
  let pct: number | null = null;
  if (line.length >= 2) {
    const first = line[0]!;
    delta = line.at(-1)! - first;
    pct = first > 0 ? (delta / first) * 100 : null;
  }

  return { dates, net, cost, total, basis, delta, pct, ticks: trendTicks(dates, range), stats: seriesStats(line) };
}
