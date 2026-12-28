import { describe, expect, it } from 'vitest';
import type { Snapshot, StockRow } from '../../types';
import { categoryTrend, rowsOf } from '../mobile';

const row = (over: Partial<StockRow>) => ({ symbol: 'A', shares: 10, fxRate: 1, ...over }) as StockRow;
const snap = (stocks: StockRow[], sparklines: Record<string, number[]>) => ({ stocks, sparklines }) as Pick<Snapshot, 'stocks' | 'sparklines'>;

describe('categoryTrend：類別 7 日走勢', () => {
  it('各檔收盤 × 現在股數 × 匯率 加總', () => {
    const us = row({ symbol: 'VT', category: 'usStock', shares: 2, fxRate: 30 });
    expect(categoryTrend(snap([us, row({ symbol: 'B' })], { VT: [100, 110], B: [1, 1] }), 'usStock')).toEqual([6000, 6600]);
  });
  it('任一檔缺收盤或長度不同就不畫；現金沒有走勢', () => {
    const two = [row({ symbol: 'A' }), row({ symbol: 'B' })];
    expect(categoryTrend(snap(two, { A: [1, 2] }), 'stock')).toBeNull();
    expect(categoryTrend(snap(two, { A: [1, 2], B: [1, 2, 3] }), 'stock')).toBeNull();
    expect(categoryTrend(snap(two, { A: [1, 2], B: [1, 2] }), 'cash')).toBeNull();
  });
  it('舊後端沒有 category：當台股', () => {
    expect(rowsOf([row({})], 'stock')).toHaveLength(1);
  });
});
