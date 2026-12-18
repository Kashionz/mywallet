/** 手機版專用的小計算。純函式；金額仍是後端算好的值，這裡只挑、加總、換算匯率。 */
import type { Snapshot, StockRow, TargetKey } from '../types';

/** 這一類的持股。舊後端沒有 `category` = 全部算台股 */
export const rowsOf = (stocks: readonly StockRow[], key: TargetKey): StockRow[] =>
  key === 'cash' ? [] : stocks.filter((s) => (s.category ?? 'stock') === key);

/**
 * 「照現在的股數，這一類過去 7 個收盤日值多少」的走勢（台幣）。
 * 只給縮圖看方向。任何一檔沒有 7 日收盤、或各檔長度不同 → null（少算一檔的線是錯的）。
 */
export function categoryTrend(snap: Pick<Snapshot, 'stocks' | 'sparklines'>, key: TargetKey): number[] | null {
  const rows = rowsOf(snap.stocks, key).filter((r) => r.shares > 0);
  if (rows.length === 0) return null;
  const series = rows.map((r) => snap.sparklines?.[r.symbol]);
  const n = series[0]?.length ?? 0;
  if (n < 2 || series.some((s) => !s || s.length !== n || !s.every(Number.isFinite))) return null;
  return Array.from({ length: n }, (_, i) =>
    rows.reduce((sum, r, k) => sum + series[k]![i]! * r.shares * (r.fxRate ?? 1), 0),
  );
}
