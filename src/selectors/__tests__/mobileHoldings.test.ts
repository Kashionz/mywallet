import { describe, expect, it } from 'vitest';
import type { Snapshot, StockRow } from '../../types';
import { holdingSegments, moneyEm, shareOf, spreadBase, topShare } from '../mobileHoldings';

const snap = (values: number[], cashTwd = 0) =>
  ({
    stocks: values.map((marketValue, i) => ({ id: `s${i}`, symbol: `${i}`, name: `股${i}`, marketValue }) as StockRow),
    totals: { total: values.reduce((a, v) => a + v, 0) + cashTwd, cashTwd },
  }) as unknown as Pick<Snapshot, 'stocks' | 'totals'>;

describe('holdingSegments：總資產的分段', () => {
  it('由大到小、前 5 檔各一段，其他併一段，現金在最後；合計 100%', () => {
    const segs = holdingSegments(snap([10, 30, 5, 5, 5, 5, 5, 5], 30));
    expect(segs.map((s) => s.label)).toEqual(['股1', '股0', '股2', '股3', '股4', '其他 3 檔', '現金']);
    expect(segs.find((s) => s.key === 'rest')).toMatchObject({ kind: 'rest', ids: ['s5', 's6', 's7'], weight: 0.15 });
    expect(segs.reduce((a, s) => a + s.weight, 0)).toBeCloseTo(1);
  });
  it('只多一檔時不併成「其他 1 檔」；沒有現金就沒有那一段', () => {
    expect(holdingSegments(snap([6, 5, 4, 3, 2, 1])).map((s) => s.kind)).toEqual(Array(6).fill('holding'));
  });
  it('沒有持股：不畫', () => {
    expect(holdingSegments(snap([], 100))).toEqual([]);
    expect(holdingSegments(snap([0], 0))).toEqual([]);
  });
});

describe('現金合計是負的', () => {
  const owed = snap([60, 40], -20);
  it('改用持股市值當分母：各段合計不超過 100%，也不畫現金', () => {
    expect(spreadBase(owed)).toEqual({ of: 'holdings', value: 100 });
    const segs = holdingSegments(owed);
    expect(segs.map((s) => s.weight)).toEqual([0.6, 0.4]);
    expect(topShare(snap([40, 30, 20, 10], -20))).toBeCloseTo(0.9);
  });
  it('列上的佔比（shareOf）跟著同一個分母', () => {
    expect(shareOf(owed, { marketValue: 60 })).toBeCloseTo(0.6);
    expect(shareOf(snap([60], 40), { marketValue: 60 })).toBeCloseTo(0.6);
    expect(shareOf(snap([], 0), { marketValue: 0 })).toBe(0);
  });
  it('一般情況是總資產', () => {
    expect(spreadBase(snap([60], 40))).toEqual({ of: 'total', value: 100 });
  });
});

describe('moneyEm', () => {
  it('位數多的估得比較寬', () => {
    expect(moneyEm('NT$1,339,488')).toBeGreaterThan(moneyEm('NT$647,078'));
  });
  it('比瀏覽器量到的寬（Geist 15.5px）只多一點點：多的都是從名稱欄扣的', () => {
    for (const [text, px] of [['NT$1,239,000', 103.1], ['NT$647,078', 90.3], ['NT$47,650', 80.8]] as const) {
      const spare = moneyEm(text) * 15.5 - px;
      expect(spare).toBeGreaterThanOrEqual(0);
      expect(spare).toBeLessThan(1.5);
    }
  });
});

describe('topShare：前三大佔多少', () => {
  it('佔總資產；檔數不超過三檔時沒有意義', () => {
    expect(topShare(snap([10, 40, 20, 10], 20))).toBeCloseTo(0.7);
    expect(topShare(snap([10, 40, 20], 30))).toBeNull();
  });
});
