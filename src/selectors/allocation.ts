import type { CashRow, Snapshot, StockRow } from '../types';

/**
 * 資產配置分析器（總覽 › 資產配置）的分組。
 *
 * 五個類別跟資料匯出（schema v4）的欄位對得起來：現金看 `cash[].currency`
 * 分台幣／外幣、加總 `twdValue`；持股看類別分台股／美股／加密貨幣、加總
 * `marketValue`。台股**不只 `TSE`**（還有 OTC／ESB／TIB／PSB），所以看
 * `StockRow.category`，舊後端沒有這個欄位時才退回 `market`。
 *
 * 純函式：只吃 snapshot，畫面上的甜甜圈、圖例、明細都從這一份來。
 */

export type AllocKey = 'twd_cash' | 'fx_cash' | 'tw_equity' | 'us_equity' | 'crypto';

/** `all` = 總資產（含現金）；`invested` = 只看已投資部位（排除現金） */
export type AllocMode = 'all' | 'invested';

export interface AllocHoldingItem {
  kind: 'holding';
  id: string;
  symbol: string;
  name: string;
  shares: number;
  /** 原幣（美股、加密貨幣是 USD） */
  avgCost: number;
  currency: string;
  /** 給數量／價格格式化（`holdingQty`、`holdingCurrencyPrice`）用 */
  category: 'stock' | 'usStock' | 'crypto';
  isEtf: boolean;
  /** 台幣 */
  value: number;
  unrealized: number;
  unrealizedPct: number;
  hasLivePrice: boolean;
  /** 佔目前視角分母的比例（0–1） */
  share: number;
}

export interface AllocCashItem {
  kind: 'cash';
  id: string;
  institution: string;
  currency: string;
  /** 原幣金額 */
  amount: number;
  /** 台幣 */
  value: number;
  share: number;
}

export type AllocItem = AllocHoldingItem | AllocCashItem;

export interface AllocGroup {
  key: AllocKey;
  label: string;
  color: string;
  value: number;
  share: number;
  items: AllocItem[];
}

export interface Allocation {
  mode: AllocMode;
  /** 甜甜圈的分母：正值類別的合計 */
  base: number;
  /** 圓心預設顯示的總額：`all` 是總資產（`totals.total`），`invested` 是持股總市值 */
  total: number;
  /** 只有金額 > 0 的類別，依 ALLOC_ORDER 排 */
  groups: AllocGroup[];
}

export const ALLOC_ORDER: readonly AllocKey[] = ['tw_equity', 'us_equity', 'crypto', 'twd_cash', 'fx_cash'];

export const ALLOC_LABELS: Record<AllocKey, string> = {
  tw_equity: '台股部位',
  us_equity: '海外股／全球部位',
  crypto: '加密貨幣',
  twd_cash: '台幣現金',
  fx_cash: '外幣現金',
};

/** 跟資產結構條、目標配置同一套色（台股主色、美股 chart-3、加密 chart-4、現金次色） */
export const ALLOC_COLORS: Record<AllocKey, string> = {
  tw_equity: 'var(--accent)',
  us_equity: 'var(--chart-3)',
  crypto: 'var(--chart-4)',
  twd_cash: 'var(--accent-2)',
  fx_cash: 'var(--chart-5)',
};

const CASH_KEYS: ReadonlySet<AllocKey> = new Set(['twd_cash', 'fx_cash']);
export const isCashKey = (key: AllocKey): boolean => CASH_KEYS.has(key);

/** 持股屬於哪一類。`category` 優先；舊後端沒有 → 看 `market`（US／CRYPTO 以外都是台股） */
export function holdingKey(row: Pick<StockRow, 'category' | 'market'>): AllocKey {
  const cat = row.category ?? (row.market === 'US' || row.market === 'UK' ? 'usStock' : row.market === 'CRYPTO' ? 'crypto' : 'stock');
  return cat === 'usStock' ? 'us_equity' : cat === 'crypto' ? 'crypto' : 'tw_equity';
}

export const cashKey = (row: Pick<CashRow, 'currency'>): AllocKey =>
  row.currency.toUpperCase() === 'TWD' ? 'twd_cash' : 'fx_cash';

export function allocation(snap: Pick<Snapshot, 'stocks' | 'cash' | 'totals'>, mode: AllocMode): Allocation {
  const buckets = new Map<AllocKey, AllocItem[]>(ALLOC_ORDER.map((k) => [k, []]));

  for (const s of snap.stocks) {
    const key = holdingKey(s);
    buckets.get(key)!.push({
      kind: 'holding',
      id: s.id,
      symbol: s.symbol,
      name: s.name,
      shares: s.shares,
      avgCost: s.avgCost,
      currency: s.currency ?? (key === 'tw_equity' ? 'TWD' : 'USD'),
      category: key === 'us_equity' ? 'usStock' : key === 'crypto' ? 'crypto' : 'stock',
      isEtf: s.isEtf,
      value: s.marketValue,
      unrealized: s.unrealized,
      unrealizedPct: s.unrealizedPct,
      hasLivePrice: s.hasLivePrice,
      share: 0,
    });
  }
  if (mode === 'all') {
    for (const c of snap.cash) {
      buckets.get(cashKey(c))!.push({
        kind: 'cash',
        id: c.id,
        institution: c.institution,
        currency: c.currency,
        amount: c.amount,
        value: c.twdValue,
        share: 0,
      });
    }
  }

  const raw = ALLOC_ORDER.map((key) => {
    const items = buckets.get(key)!;
    return { key, items, value: items.reduce((sum, i) => sum + i.value, 0) };
  }).filter((g) => g.value > 0);

  const base = raw.reduce((sum, g) => sum + g.value, 0);
  const ratio = (v: number) => (base > 0 ? v / base : 0);

  const groups: AllocGroup[] = raw.map((g) => ({
    key: g.key,
    label: ALLOC_LABELS[g.key],
    color: ALLOC_COLORS[g.key],
    value: g.value,
    share: ratio(g.value),
    items: g.items
      .map((i) => ({ ...i, share: ratio(i.value) }))
      .sort((a, b) => b.value - a.value),
  }));

  return {
    mode,
    base,
    total: mode === 'all' ? snap.totals.total : snap.totals.stockMarketValue,
    groups,
  };
}
