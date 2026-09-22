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

/* ---------- 走勢圖的幾何（手畫 SVG，不用圖表套件） ---------- */

export interface ChartBox {
  /** viewBox 寬高（`preserveAspectRatio="none"`，實際大小由 CSS 決定） */
  width: number;
  height: number;
  /** 上下留白（viewBox 單位）。左右不留白：線從卡片的一邊畫到另一邊 */
  pad: number;
}

/**
 * 虛線（成本基準）在第 `i` 天的值。要跟那天畫出來的主線比得起來：
 *
 * - 那天有淨資產（主線是淨資產）→ 成本基準再扣掉那天的負債（總資產 − 淨資產），
 *   也就是「持股都照成本價算」的淨資產；
 * - 那天還沒有淨資產欄位（主線是總資產）→ 原本的成本基準（股票成本 ＋ 現金）。
 *
 * 兩種情況下兩條線的落差都剛好是那天的未實現損益。不扣負債的話，有負債時
 * 虛線會畫在淨資產**上面**，看起來像虧損 —— 其實只是負債。缺成本 → null。
 */
export function costBaseline(series: Pick<TrendSeries, 'net' | 'cost' | 'total'>, i: number): number | null {
  const cost = series.cost[i] ?? null;
  if (cost === null) return null;
  const net = series.net[i] ?? null;
  const total = series.total[i];
  return net === null || total === undefined ? cost : cost - (total - net);
}

export interface TrendGeometry {
  /**
   * 主線畫哪一條：
   * - `'net'`：淨資產（有值的地方）；
   * - `'total'`：整段都沒有淨資產欄位（舊紀錄）→ 退回總資產，不畫一條空線。
   */
  primary: 'net' | 'total';
  /** 主線。缺值的地方斷開（`M` 重新起筆），**不補 0** */
  line: string;
  /** 主線下方的面積，每一段各自封閉到底 */
  area: string;
  /** 成本基準（虛線，見 {@link costBaseline}）；沒要求或整段缺值時是空字串 */
  cost: string;
  /**
   * 淨資產缺值的那幾段（欄位出現之前的日子）另外畫一條細的總資產線當脈絡 ——
   * 不然「全部」區間的前兩年整段是空白。只畫缺值的地方（多接一點到淨資產
   * 開始的那天），有淨資產的地方不重複畫。淨資產完整時是空字串。
   */
  context: string;
  /** 索引 → x（第一點貼左邊、最後一點貼右邊） */
  x: (i: number) => number;
  /** 值 → y */
  y: (v: number) => number;
}

const fx1 = (n: number) => n.toFixed(1);

function brokenPath(values: readonly (number | null)[], x: (i: number) => number, y: (v: number) => number): string {
  let path = '';
  let drawing = false;
  values.forEach((v, i) => {
    if (v === null) {
      drawing = false;
      return;
    }
    path += `${drawing ? 'L' : 'M'}${fx1(x(i))},${fx1(y(v))} `;
    drawing = true;
  });
  return path.trim();
}

/** 每一段連續有值的區間各自一塊面積（只有一點的段落畫不出面積，略過） */
function segmentAreas(
  values: readonly (number | null)[],
  x: (i: number) => number,
  y: (v: number) => number,
  bottom: number,
): string {
  const parts: string[] = [];
  let start = -1;
  const close = (end: number) => {
    if (start < 0 || end - start < 1) return;
    let d = `M${fx1(x(start))},${fx1(y(values[start]!))}`;
    for (let i = start + 1; i <= end; i++) d += ` L${fx1(x(i))},${fx1(y(values[i]!))}`;
    d += ` L${fx1(x(end))},${bottom} L${fx1(x(start))},${bottom} Z`;
    parts.push(d);
  };
  values.forEach((v, i) => {
    if (v === null) {
      close(i - 1);
      start = -1;
    } else if (start < 0) {
      start = i;
    }
  });
  close(values.length - 1);
  return parts.join(' ');
}

/**
 * 把一段走勢換成 SVG path。Y 軸的值域同時容納所有畫出來的線（主線、
 * 成本基準、脈絡線），上下各留 `pad`；全部同一個值時畫在正中間。
 * 沒有任何點 → null。
 */
export function trendGeometry(
  series: Pick<TrendSeries, 'net' | 'cost' | 'total'>,
  box: ChartBox,
  opts: { cost?: boolean } = {},
): TrendGeometry | null {
  const n = series.total.length;
  if (n === 0) return null;
  const hasNet = series.net.some((v) => v !== null);
  const primary: TrendGeometry['primary'] = hasNet ? 'net' : 'total';
  const main: (number | null)[] = hasNet ? series.net : series.total;
  const showContext = hasNet && series.net.some((v) => v === null);
  // 缺值的日子，以及緊鄰缺值的那一天（讓脈絡線接到淨資產線的起點／終點）
  const context: (number | null)[] = showContext
    ? series.total.map((t, i) =>
        series.net[i] === null || series.net[i - 1] === null || series.net[i + 1] === null ? t : null,
      )
    : [];
  const costValues = opts.cost ? series.cost.map((_, i) => costBaseline(series, i)) : [];

  const values = [
    ...main.filter((v): v is number => v !== null),
    ...costValues.filter((v): v is number => v !== null),
    ...context.filter((v): v is number => v !== null),
  ];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const inner = box.height - 2 * box.pad;

  const x = (i: number) => (n === 1 ? box.width / 2 : (i / (n - 1)) * box.width);
  const y = (v: number) => (span === 0 ? box.pad + inner / 2 : box.pad + inner * (1 - (v - min) / span));

  return {
    primary,
    line: brokenPath(main, x, y),
    area: segmentAreas(main, x, y, box.height),
    cost: opts.cost ? brokenPath(costValues, x, y) : '',
    context: showContext ? brokenPath(context, x, y) : '',
    x,
    y,
  };
}

/** 滑鼠在圖上的水平位置（0..1）→ 最近的索引 */
export function hoverIndex(ratio: number, length: number): number | null {
  if (length <= 0 || !Number.isFinite(ratio)) return null;
  if (length === 1) return 0;
  return Math.max(0, Math.min(length - 1, Math.round(ratio * (length - 1))));
}

export interface TrendPoint {
  date: string;
  net: number | null;
  total: number;
  /** 虛線那天的值（{@link costBaseline}：有淨資產的日子已扣負債）。缺成本 → null */
  cost: number | null;
  /** 總資產 − 成本基準（股票成本 ＋ 現金）= 未實現損益，也就是主線與虛線的落差。缺成本 → null */
  unrealized: number | null;
  /** 總資產 − 淨資產。那天還沒有淨資產欄位 → null（**不是 0**） */
  liabilities: number | null;
}

/** 讀數：某一天的各項數字 */
export function trendPointAt(series: TrendSeries, i: number): TrendPoint | null {
  const date = series.dates[i];
  if (date === undefined) return null;
  const total = series.total[i]!;
  const net = series.net[i] ?? null;
  const raw = series.cost[i] ?? null;
  return {
    date,
    net,
    total,
    cost: costBaseline(series, i),
    unrealized: raw === null ? null : total - raw,
    liabilities: net === null ? null : total - net,
  };
}
