import { describe, expect, it } from 'vitest';
import type { CardTransaction } from '../../types';
import { canImport, filterCardTx, groupCardTx, unpostedSummary } from '../cardTransactions';

const tx = (over: Partial<CardTransaction>): CardTransaction => ({
  id: over.id ?? Math.random().toString(36),
  date: '2026-01-05',
  time: null,
  postingDate: null,
  merchant: '全聯',
  amount: 100,
  currency: 'TWD',
  foreignAmount: null,
  foreignCurrency: null,
  card: '1204',
  status: 'posted',
  ...over,
});

const items = [
  tx({ id: 'a', date: '2026-01-20', merchant: 'LINEPAY*咖啡', amount: 85, status: 'unposted' }),
  tx({ id: 'b', date: '2026-01-06', merchant: '退貨', amount: -500 }),
  tx({ id: 'c', date: '2026-01-05', merchant: '全聯福利中心', amount: 1280 }),
  tx({ id: 'd', date: '2025-12-30', merchant: 'AMAZON', amount: 99.5, currency: 'USD' }),
];

describe('card transactions', () => {
  it('groups by month newest first; refunds net out, foreign rows are flagged not summed', () => {
    const months = groupCardTx(items);
    expect(months.map((m) => [m.key, m.label, m.total, m.hasForeign, m.items.map((t) => t.id)])).toEqual([
      ['2026-01', '2026 年 1 月', 865, false, ['a', 'b', 'c']],
      ['2025-12', '2025 年 12 月', 0, true, ['d']],
    ]);
  });

  it('filters by status and merchant text', () => {
    expect(filterCardTx(items, 'unposted', '').map((t) => t.id)).toEqual(['a']);
    expect(filterCardTx(items, 'all', 'amazon').map((t) => t.id)).toEqual(['d']);
    expect(filterCardTx(items, 'all', '  ').length).toBe(4);
  });

  it('importable = not imported and not blocked', () => {
    const rows = [
      tx({ id: 'p' }),
      tx({ id: 'i', imported: true }),
      tx({ id: 'u', status: 'unposted', blocked: '未入帳，入帳後再匯入' }),
    ];
    expect(rows.filter(canImport).map((t) => t.id)).toEqual(['p']);
    expect(filterCardTx(rows, 'importable', '').map((t) => t.id)).toEqual(['p']);
  });

  it('summarises unposted rows', () => {
    expect(unpostedSummary(items)).toEqual({ count: 1, total: 85 });
  });
});
