/**
 * 持股表：排序狀態機與每一列要顯示的值。純函式。
 *
 * 金額都是後端 `compute()` 算好的（市值、未實現、今日、已領息），這裡只做
 * 排序、佔總資產比例與走勢的漲跌判斷。
 */

import type { Snapshot, StockRow } from '../types';

export type HoldSortKey = 'code' | 'qty' | 'mv' | 'pl' | 'div';

export interface HoldSort {
  key: HoldSortKey;
  /** 1 = 升冪、-1 = 降冪 */
  dir: 1 | -1;
}

/** 預設：市值由大到小 */
export const DEFAULT_HOLD_SORT: HoldSort = { key: 'mv', dir: -1 };

/**
 * 點表頭：同一欄反轉方向；換欄以降冪開始。
 *
 * 例外是「股票」（代號）：文字欄的「降冪」是 9→0，第一次點就把 3008 排最上面
 * 很反直覺，所以代號從小到大開始（箭頭顯示 ↑，跟實際方向一致）。
 */
export function nextSort(current: HoldSort, key: HoldSortKey): HoldSort {
  if (current.key === key) return { key, dir: current.dir === 1 ? -1 : 1 };
  return { key, dir: key === 'code' ? 1 : -1 };
}

const numeric: Record<Exclude<HoldSortKey, 'code'>, (r: StockRow) => number | null> = {
  qty: (r) => r.shares,
  mv: (r) => r.marketValue,
  pl: (r) => holdingCostPl(r).amount,
  div: (r) => r.dividends,
};

/**
 * 穩定排序。沒有即時報價的未實現損益是 null —— 不管升降冪都排最後，
 * 不當成 0（那會讓它們夾在漲跌中間，看起來像「今天沒動」）。
 */
export function sortHoldings(rows: readonly StockRow[], sort: HoldSort): StockRow[] {
  // 熱更新可能保留已移除欄位的排序狀態，退回市值排序以免查到不存在的欄位。
  if (sort.key !== 'code' && !(sort.key in numeric)) sort = DEFAULT_HOLD_SORT;
  const indexed = rows.map((row, index) => ({ row, index }));
  indexed.sort((a, b) => {
    let diff: number;
    if (sort.key === 'code') {
      // 純字串比較：00878、006208、009816 這類 ETF 代號要排在 2330 前面，
      // 當數字比（numeric collation）會把它們排到最後
      const x = a.row.symbol;
      const y = b.row.symbol;
      diff = (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
    } else {
      const va = numeric[sort.key](a.row);
      const vb = numeric[sort.key](b.row);
      if (va === null || vb === null) {
        diff = va === vb ? 0 : va === null ? 1 : -1;
      } else {
        diff = (va - vb) * sort.dir;
      }
    }
    return diff !== 0 ? diff : a.index - b.index;
  });
  return indexed.map((x) => x.row);
}

/**
 * 今日損益算得出來嗎：有持股、但**沒有任何一檔**有數字的 dayPl（沒有行情來源、
 * 券商登入失敗）時是 false。那時後端的 `totals.dayPl` 仍是 0（只加總有值的），
 * 但那個 0 是「不知道」不是「沒動」—— hero 與 TOTAL 要顯示「—」（null ≠ 0）。
 * 沒有持股時是 true：沒持股的今日損益就是 0。
 */
export const dayPlKnown = (stocks: readonly Pick<StockRow, 'dayPl'>[]): boolean =>
  stocks.length === 0 || stocks.some((s) => typeof s.dayPl === 'number');

/** 今日現價相對買進成本的未實現損益；直接取後端，不含股息、費稅。 */
export function holdingCostPl(row: Pick<StockRow, 'hasLivePrice' | 'unrealized' | 'unrealizedPct'>): { amount: number | null; pct: number | null } {
  return row.hasLivePrice && Number.isFinite(row.unrealized) && Number.isFinite(row.unrealizedPct)
    ? { amount: row.unrealized, pct: row.unrealizedPct }
    : { amount: null, pct: null };
}

/** 任一檔缺少行情時，不能把成本價估算的零當成完整未實現損益。 */
export function holdingCostTotals(snap: Pick<Snapshot, 'stocks' | 'totals'>): { amount: number | null; pct: number | null } {
  return holdingCostPl({
    hasLivePrice: snap.stocks.every((row) => holdingCostPl(row).amount !== null),
    unrealized: snap.totals.unrealized,
    unrealizedPct: snap.totals.unrealizedPct,
  });
}

/** 今日損益 ÷ 起算基準（原有部位昨收市值 ＋ 今日買進成本），與後端合計同分母。 */
export function holdingDayPlPct(row: Pick<StockRow, 'dayPl' | 'marketValue'>): number | null {
  if (row.dayPl === null || !Number.isFinite(row.dayPl)) return null;
  const previousValue = row.marketValue - row.dayPl;
  return Number.isFinite(previousValue) && previousValue !== 0 ? row.dayPl / previousValue * 100 : 0;
}

export type Trend = 'up' | 'down' | 'flat';

/**
 * 漲跌色只給價格漲跌與損益：正 = up、負 = down、0／缺值 = flat（CSS class 同名）。
 * 全站就這一份 —— 持股、交易、總覽、殼層 hero、記一筆的已實現都用它。
 */
export const trendOf = (n: number | null | undefined): Trend =>
  n === null || n === undefined || Number.isNaN(n) || Math.abs(n) < 1e-9 ? 'flat' : n > 0 ? 'up' : 'down';

/**
 * tone → className 的尾巴（前面帶一個空白）：`' up'`、`' down'`、`' warn'`；
 * flat 或沒有 tone 不加。用法：`className={`v num${toneClass(tone)}`}`。
 */
export const toneClass = (tone: string | undefined): string => (tone && tone !== 'flat' ? ` ${tone}` : '');

export interface HoldingView {
  row: StockRow;
  /** 市值 ÷ 總資產（0..1） */
  weight: number;
  /** 7 日收盤；少於 2 點就是 null（不畫線） */
  spark: number[] | null;
  /** 走勢線的顏色看這 7 天的方向，不是看未實現損益 */
  sparkTrend: Trend;
}

export interface DailyCandle {
  open: number;
  high: number;
  low: number;
  close: number;
  /** 相對昨收的單日漲跌幅，已乘 100 */
  changePct: number | null;
  /** 與單日百分比一致，依相對昨收的漲跌著色 */
  trend: Trend;
}

/** 報價缺少開高低時用昨收和現價補足；沒有有效行情時不畫假 K 棒。 */
export function dailyCandle(row: StockRow): DailyCandle | null {
  if (!row.hasLivePrice || !Number.isFinite(row.price) || row.price <= 0) return null;
  const close = row.price;
  const previousClose = row.previousClose != null && Number.isFinite(row.previousClose) && row.previousClose > 0
    ? row.previousClose : null;
  const open = row.openPrice != null && Number.isFinite(row.openPrice) && row.openPrice > 0
    ? row.openPrice : previousClose;
  if (open === null) return null;
  const high = Math.max(open, close, row.highPrice != null && Number.isFinite(row.highPrice) ? row.highPrice : -Infinity);
  const low = Math.min(open, close, row.lowPrice != null && Number.isFinite(row.lowPrice) ? row.lowPrice : Infinity);
  const changePct = row.changePercent != null && Number.isFinite(row.changePercent)
    ? row.changePercent
    : previousClose === null ? null : ((close - previousClose) / previousClose) * 100;
  return { open, high, low, close, changePct, trend: trendOf(changePct) };
}

export function holdingViews(snap: Snapshot, rows: readonly StockRow[]): HoldingView[] {
  const total = snap.totals.total || 1;
  return rows.map((row) => {
    const series = snap.sparklines?.[row.symbol];
    const spark = series && series.length >= 2 ? series : null;
    const start = spark?.[0];
    const end = spark?.[spark.length - 1];
    const sparkChangePct = start !== undefined && end !== undefined && Number.isFinite(start) && Number.isFinite(end) && start > 0
      ? ((end - start) / start) * 100
      : null;
    return {
      row,
      weight: row.marketValue / total,
      spark,
      sparkTrend: trendOf(sparkChangePct),
    };
  });
}

/**
 * 全部賣出試算的合計。手續費、證交稅是後端 `compute()` 逐檔算好的（費率在
 * config.ini），這裡只把各檔加起來；實收淨額與實收損益直接用後端的總計。
 * 桌機 TOTAL 列展開的那一條與手機 ⋯ 的「全部賣出試算」共用這一份。
 */
export interface SellTotals {
  fee: number;
  tax: number;
  netProceeds: number;
  netUnrealized: number;
  netUnrealizedPct: number;
}

export function sellTotals(snap: Pick<Snapshot, 'stocks' | 'totals'>): SellTotals {
  return {
    fee: snap.stocks.reduce((a, r) => a + r.sellFee, 0),
    tax: snap.stocks.reduce((a, r) => a + r.sellTax, 0),
    netProceeds: snap.totals.netProceeds,
    netUnrealized: snap.totals.netUnrealized,
    netUnrealizedPct: snap.totals.netUnrealizedPct,
  };
}

/** 投資佔比（市值 ÷ 股票總市值），手機個股明細用 */
export const investWeight = (snap: Snapshot, row: StockRow): number =>
  snap.totals.stockMarketValue > 0 ? row.marketValue / snap.totals.stockMarketValue : 0;

/**
 * 把一段序列畫成 SVG path（`M x,y L x,y …`），上下各留 `pad`。
 * 全部同一個值時畫在正中間的一條水平線。
 */
export function sparkPath(values: readonly number[], width: number, height: number, pad: number): string {
  if (values.length < 2) return '';
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min;
  return values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * width;
      const y = range === 0 ? height / 2 : pad + (height - 2 * pad) * (1 - (v - min) / range);
      return `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}
