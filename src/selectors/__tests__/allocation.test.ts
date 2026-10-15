import { describe, expect, it } from 'vitest';
import type { CashRow, Snapshot, StockRow } from '../../types';
import { allocation, holdingKey } from '../allocation';

const stock = (p: Partial<StockRow> & Pick<StockRow, 'id' | 'symbol' | 'market' | 'marketValue'>): StockRow =>
  ({
    name: p.symbol,
    lots: [],
    shares: 100,
    avgCost: 10,
    unrealized: 0,
    unrealizedPct: 0,
    hasLivePrice: true,
    isEtf: false,
    ...p,
  }) as StockRow;

const cash = (p: Partial<CashRow> & Pick<CashRow, 'id' | 'currency' | 'twdValue'>): CashRow => ({
  institution: '銀行',
  amount: p.twdValue,
  rate: 1,
  note: '',
  ...p,
});

// 對齊匯出範例：009816／2345（台股）、VT（美股）、BTC（加密）＋ 台幣兩戶、日圓一戶
const snap = (): Pick<Snapshot, 'stocks' | 'cash' | 'totals'> => {
  const stocks = [
    stock({ id: 'a', symbol: '009816', market: 'TSE', category: 'stock', marketValue: 200_000 }),
    stock({ id: 'b', symbol: '2345', market: 'OTC', marketValue: 100_000 }),
    stock({ id: 'c', symbol: 'VT', market: 'US', category: 'usStock', currency: 'USD', marketValue: 250_000 }),
    stock({ id: 'd', symbol: 'BTC', market: 'CRYPTO', category: 'crypto', currency: 'USD', marketValue: 50_000 }),
  ];
  const rows = [
    cash({ id: 'x', institution: '永豐', currency: 'TWD', twdValue: 300_000 }),
    cash({ id: 'y', institution: '國泰', currency: 'TWD', twdValue: 50_000 }),
    cash({ id: 'z', institution: '永豐', currency: 'JPY', amount: 230_000, twdValue: 50_000 }),
  ];
  return {
    stocks,
    cash: rows,
    totals: { total: 1_000_000, stockMarketValue: 600_000 } as Snapshot['totals'],
  };
};

describe('holdingKey', () => {
  it('看 category；沒有時 US／CRYPTO 以外（OTC、ESB…）都是台股', () => {
    expect(holdingKey({ category: 'usStock', market: 'TSE' })).toBe('us_equity');
    expect(holdingKey({ market: 'OTC' })).toBe('tw_equity');
    expect(holdingKey({ market: 'US' })).toBe('us_equity');
    expect(holdingKey({ market: 'CRYPTO' })).toBe('crypto');
  });
});

describe('allocation', () => {
  it('總資產視角：五類、合計 100%、圓心是 totals.total', () => {
    const a = allocation(snap(), 'all');
    expect(a.groups.map((g) => [g.key, g.value])).toEqual([
      ['tw_equity', 300_000],
      ['us_equity', 250_000],
      ['crypto', 50_000],
      ['twd_cash', 350_000],
      ['fx_cash', 50_000],
    ]);
    expect(a.total).toBe(1_000_000);
    expect(a.groups.reduce((s, g) => s + g.share, 0)).toBeCloseTo(1);
    expect(a.groups.find((g) => g.key === 'twd_cash')!.share).toBeCloseTo(0.35);
  });

  it('已投資視角：排除現金，各標的佔風險資產 100%', () => {
    const a = allocation(snap(), 'invested');
    expect(a.groups.map((g) => g.key)).toEqual(['tw_equity', 'us_equity', 'crypto']);
    expect(a.base).toBe(600_000);
    expect(a.total).toBe(600_000);
    const vt = a.groups.find((g) => g.key === 'us_equity')!.items[0]!;
    expect(vt.share).toBeCloseTo(250 / 600);
  });

  it('子項目依金額由大到小；外幣現金保留原幣金額', () => {
    const a = allocation(snap(), 'all');
    expect(a.groups[0]!.items.map((i) => i.kind === 'holding' && i.symbol)).toEqual(['009816', '2345']);
    const jpy = a.groups.find((g) => g.key === 'fx_cash')!.items[0]!;
    expect(jpy).toMatchObject({ kind: 'cash', currency: 'JPY', amount: 230_000, value: 50_000 });
  });

  it('金額 ≤ 0 的類別不畫', () => {
    const s = snap();
    s.cash = [];
    s.stocks = s.stocks.filter((x) => x.symbol !== 'BTC');
    expect(allocation(s, 'all').groups.map((g) => g.key)).toEqual(['tw_equity', 'us_equity']);
  });
});
