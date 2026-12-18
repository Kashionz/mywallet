/** 手機 投資 › 持股：總資產的刻度條怎麼分段。純函式，市值與總資產都是後端算好的值。 */
import type { Snapshot, StockRow } from '../types';

type SpreadSnap = Pick<Snapshot, 'stocks' | 'totals'>;

export interface HoldingSegment {
  /** 持股的 id；併在一起的小部位是 'rest'、現金是 'cash' */
  key: string;
  kind: 'holding' | 'rest' | 'cash';
  label: string;
  /** 佔分母（`spreadBase`）多少（0..1） */
  weight: number;
  /** 這一段包含哪幾檔（現金是空的） */
  ids: string[];
  row?: StockRow;
}

/**
 * 一格是誰的 1%。通常是總資產（跟列上寫的佔比同一個分母）；現金合計是負的時候，總資產
 * 比持股市值還小，各段加起來會超過 100%，這時改用持股市值，格數才數得對。
 */
export function spreadBase({ stocks, totals }: SpreadSnap): { of: 'total' | 'holdings'; value: number } {
  if (totals.cashTwd < 0) return { of: 'holdings', value: stocks.reduce((a, r) => a + Math.max(0, r.marketValue), 0) };
  return { of: 'total', value: totals.total };
}

/** 一檔佔多少，分母跟刻度條同一個 */
export function shareOf(snap: SpreadSnap, row: Pick<StockRow, 'marketValue'>): number {
  const { value } = spreadBase(snap);
  return value > 0 ? Math.max(0, row.marketValue) / value : 0;
}

/**
 * 市值前 `top` 檔各一段，其他併成一段，最後是現金。剛好只多一檔時不併 —— 「其他 1 檔」
 * 佔的位置跟它自己一樣，直接寫名字。沒有持股或沒有總資產時回空陣列。
 */
export function holdingSegments(snap: SpreadSnap, top = 5): HoldingSegment[] {
  const { value: total } = spreadBase(snap);
  const rows = snap.stocks.filter((r) => r.marketValue > 0).sort((a, b) => b.marketValue - a.marketValue);
  if (!(total > 0) || rows.length === 0) return [];
  const cut = rows.length > top + 1 ? top : rows.length;
  const out: HoldingSegment[] = rows.slice(0, cut).map((r) => ({
    key: r.id, kind: 'holding', label: r.name || r.symbol, weight: r.marketValue / total, ids: [r.id], row: r,
  }));
  const rest = rows.slice(cut);
  if (rest.length > 0) {
    out.push({
      key: 'rest', kind: 'rest', label: `其他 ${rest.length} 檔`,
      weight: rest.reduce((a, r) => a + r.marketValue, 0) / total, ids: rest.map((r) => r.id),
    });
  }
  if (snap.totals.cashTwd > 0) {
    out.push({ key: 'cash', kind: 'cash', label: '現金', weight: snap.totals.cashTwd / total, ids: [] });
  }
  return out;
}

/** 前 `n` 大合計佔多少（分母同刻度條）；檔數不夠多（前 n 大就是全部）時沒有意義，回 null */
export function topShare(snap: SpreadSnap, n = 3): number | null {
  const { value: total } = spreadBase(snap);
  if (!(total > 0) || snap.stocks.length <= n) return null;
  const top = snap.stocks.map((r) => r.marketValue).sort((a, b) => b - a).slice(0, n);
  return top.reduce((a, v) => a + v, 0) / total;
}

/**
 * 金額字串在等寬數字下大約幾個 em。清單用最長的那一個撐出市值欄，走勢縮圖才會每一列都在
 * 同一條直線上。字寬是介面字型（Geist，已含 -0.01em 字距）量出來的：多估的每一點都是從
 * 名稱欄扣的，少估則那一列會自己凸出去，所以只往上進位到小數第二位。
 */
const GLYPH_EM: Record<string, number> = { N: 0.73, T: 0.59, $: 0.65, '−': 0.53, ',': 0.22, '.': 0.22 };
export const moneyEm = (text: string): number =>
  [...text].reduce((a, ch) => a + (GLYPH_EM[ch] ?? 0.615), 0);
