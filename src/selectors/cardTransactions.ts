/**
 * 刷卡明細視窗：依消費月份分組、篩選、小計。純函式。
 *
 * 金額是錢的流向，不是漲跌：**不套 `--up` / `--down`**。退款是負數，照原樣顯示。
 */

import type { CardTransaction } from '../types';

export type CardTxFilter = 'all' | 'unposted' | 'importable';

/** 還能匯入到收支：沒匯入過、也沒有不能匯入的原因（未入帳、退款） */
export const canImport = (t: CardTransaction): boolean => !t.imported && !t.blocked;

export interface CardTxMonth {
  /** YYYY-MM */
  key: string;
  label: string;
  /** 這個月台幣消費的合計（退款抵掉；外幣列不加，免得混幣別） */
  total: number;
  /** 這個月有外幣列（小計不含它們） */
  hasForeign: boolean;
  items: CardTransaction[];
}

export function filterCardTx(items: readonly CardTransaction[], filter: CardTxFilter, query: string): CardTransaction[] {
  const q = query.trim().toLowerCase();
  return items.filter(
    (t) =>
      (filter === 'all' || (filter === 'unposted' ? t.status === 'unposted' : canImport(t))) &&
      (!q || t.merchant.toLowerCase().includes(q)),
  );
}

/** 依消費月份分組，新到舊；組內保留後端給的順序（已經是新到舊） */
export function groupCardTx(items: readonly CardTransaction[]): CardTxMonth[] {
  const byMonth = new Map<string, CardTxMonth>();
  for (const t of items) {
    const key = t.date.slice(0, 7);
    let m = byMonth.get(key);
    if (!m) {
      const [y, mo] = key.split('-');
      m = { key, label: `${y} 年 ${Number(mo)} 月`, total: 0, hasForeign: false, items: [] };
      byMonth.set(key, m);
    }
    m.items.push(t);
    if (t.currency === 'TWD') m.total += t.amount;
    else m.hasForeign = true;
  }
  return [...byMonth.values()].sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
}

/** 未入帳的筆數與台幣合計（視窗上方那一行） */
export function unpostedSummary(items: readonly CardTransaction[]): { count: number; total: number } {
  const un = items.filter((t) => t.status === 'unposted');
  return { count: un.length, total: un.filter((t) => t.currency === 'TWD').reduce((s, t) => s + t.amount, 0) };
}
