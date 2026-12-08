import { holdingQty } from '../format';
import type { Trade } from '../types';

/**
 * 走勢圖上的交易標註（UI Stacks annotated-line）：區間內記過交易的日子在線上點一個小點。
 *
 * - 走勢圖的 X 是索引（有紀錄的日子），交易日不一定剛好有一筆歷史 —— 落在兩筆紀錄之間的交易
 *   標在**下一個有紀錄的日子**（那筆交易第一次反映在淨值上的那天）；比區間第一天早、比最後
 *   一天晚的不標。
 * - 同一天多筆：一個標記 ＋ 筆數。
 * - 標記太多（一年、全部）會擠成一條：超過 `max` 個時把相鄰的日子併成一群，
 *   一群一個標記（`from`～`to`），讀數說「記錄 N 筆」。
 *
 * 用詞一律「記錄」：這裡是記帳，不是下單。
 */

export type MarkSide = 'buy' | 'sell' | 'mixed';

export interface TradeMark {
  /** 標在第幾個索引（走勢的 X） */
  index: number;
  /** 這個標記涵蓋的交易日（併群時是第一天～最後一天；單日兩者相同） */
  from: string;
  to: string;
  buys: number;
  sells: number;
  count: number;
  side: MarkSide;
  /** 這個標記的交易（依日期、記錄時間排序） */
  trades: Trade[];
}

/** 預設最多幾個標記：760 寬的圖上，再多就疊在一起看不出是幾個點 */
export const MAX_TRADE_MARKS = 48;

/** 第一個 ≥ `date` 的索引（`dates` 已依日期遞增）；都比它小 → `dates.length` */
function lowerBound(dates: readonly string[], date: string): number {
  let lo = 0;
  let hi = dates.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (dates[mid]! < date) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const sideOf = (buys: number, sells: number): MarkSide => (buys > 0 && sells > 0 ? 'mixed' : sells > 0 ? 'sell' : 'buy');

function makeMark(index: number, trades: Trade[]): TradeMark {
  const sorted = [...trades].sort((a, b) => (a.date === b.date ? a.ts - b.ts : a.date < b.date ? -1 : 1));
  const buys = sorted.filter((t) => t.side === 'buy').length;
  const sells = sorted.length - buys;
  return {
    index,
    from: sorted[0]!.date.slice(0, 10),
    to: sorted.at(-1)!.date.slice(0, 10),
    buys,
    sells,
    count: sorted.length,
    side: sideOf(buys, sells),
    trades: sorted,
  };
}

/**
 * 區間內每個有交易的索引一個標記。`trades` 是 null（交易紀錄還沒讀到或讀取失敗）→ 空陣列：
 * 標記只是脈絡，讀不到就不畫，不影響走勢本身。
 */
export function tradeMarks(
  dates: readonly string[],
  trades: readonly Trade[] | null | undefined,
  max = MAX_TRADE_MARKS,
): TradeMark[] {
  const n = dates.length;
  if (!trades || trades.length === 0 || n === 0) return [];
  const first = dates[0]!;
  const last = dates[n - 1]!;
  const byIndex = new Map<number, Trade[]>();
  for (const t of trades) {
    const day = t.date.slice(0, 10);
    if (day < first || day > last) continue;
    const i = lowerBound(dates, day);
    if (i >= n) continue;
    const list = byIndex.get(i);
    if (list) list.push(t);
    else byIndex.set(i, [t]);
  }
  const days = [...byIndex.keys()].sort((a, b) => a - b);
  if (days.length <= max) return days.map((i) => makeMark(i, byIndex.get(i)!));

  // 太多：依索引切成等寬的桶，一桶一個標記，標在桶裡最後一個有交易的索引
  const width = Math.ceil(n / max);
  const buckets = new Map<number, { index: number; trades: Trade[] }>();
  for (const i of days) {
    const key = Math.floor(i / width);
    const b = buckets.get(key);
    if (b) {
      b.index = i;
      b.trades.push(...byIndex.get(i)!);
    } else {
      buckets.set(key, { index: i, trades: [...byIndex.get(i)!] });
    }
  }
  return [...buckets.values()].map((b) => makeMark(b.index, b.trades));
}

/** 2026-09-12 →「9/12」 */
export function monthDayShort(iso: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${Number(m[1])}/${Number(m[2])}` : iso;
}

/** 「買進 2330 台積電 1,000 股」；`hideQty`（持股只看 %）時不寫股數 */
export function tradeLine(t: Trade, hideQty = false): string {
  const verb = t.side === 'buy' ? '買進' : '賣出';
  const who = [t.symbol, t.name].filter(Boolean).join(' ');
  return hideQty ? `${verb} ${who}` : `${verb} ${who} ${holdingQty(t.shares, { category: 'usStock' })} 股`;
}

/** 標記的日期：單日「9/12」、併群「9/02–9/12」 */
export function markDate(mark: TradeMark): string {
  return mark.from === mark.to ? monthDayShort(mark.from) : `${monthDayShort(mark.from)}–${monthDayShort(mark.to)}`;
}

/** 讀數最多列幾筆，其餘寫「另 N 筆」 */
export const MARK_DETAIL_ROWS = 3;

export interface MarkText {
  /** 標題：「9/12 記錄買進 2330 台積電 1,000 股」或「9/12 記錄 3 筆交易」 */
  title: string;
  /** 多筆時的明細（最多 {@link MARK_DETAIL_ROWS} 列）；單筆是空陣列 */
  rows: string[];
  /** 超過的筆數 */
  more: number;
  /** 一句話版本（螢幕閱讀器、title） */
  speech: string;
}

export function markText(mark: TradeMark, hideQty = false): MarkText {
  const date = markDate(mark);
  if (mark.count === 1) {
    const title = `${date} 記錄${tradeLine(mark.trades[0]!, hideQty)}`;
    return { title, rows: [], more: 0, speech: title };
  }
  const split = mark.buys > 0 && mark.sells > 0 ? `（買 ${mark.buys} · 賣 ${mark.sells}）` : '';
  const title = `${date} 記錄 ${mark.count} 筆交易${split}`;
  const rows = mark.trades.slice(0, MARK_DETAIL_ROWS).map((t) => {
    const line = tradeLine(t, hideQty);
    // 併群的標記每一列帶自己的日期
    return mark.from === mark.to ? line : `${monthDayShort(t.date)} ${line}`;
  });
  const more = Math.max(0, mark.count - rows.length);
  const speech = `${title}：${rows.join('、')}${more > 0 ? `，另 ${more} 筆` : ''}`;
  return { title, rows, more, speech };
}
