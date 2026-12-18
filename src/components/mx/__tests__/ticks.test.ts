import { describe, expect, it } from 'vitest';
import { allocateTicks, filledTicks } from '../ticks';

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

describe('allocateTicks：一格 1%', () => {
  it('合計一定剛好 100 格', () => {
    for (const v of [[1, 1, 1], [73.6, 26.4], [35.9, 16.7, 34.5, 12.9], [5, 0, 0.01]]) expect(sum(allocateTicks(v))).toBe(100);
  });
  it('格數跟四捨五入的百分比一致', () => {
    expect(allocateTicks([736, 264])).toEqual([74, 26]);
  });
  it('不到 1% 的部位留一格；0 不佔格', () => {
    expect(allocateTicks([9990, 10, 0])).toEqual([99, 1, 0]);
  });
  it('負數、NaN 當 0；全部是 0 就沒有格子', () => {
    expect(allocateTicks([-5, Number.NaN, 10])).toEqual([0, 0, 100]);
    expect(allocateTicks([0, 0])).toEqual([0, 0]);
  });
  it('小項很多時從最大的扣，合計仍是總格數', () => {
    const out = allocateTicks([1000, ...Array.from({ length: 20 }, () => 0.1)], 40);
    expect(sum(out)).toBe(40);
    expect(out.slice(1).every((n) => n === 1)).toBe(true);
  });
});

describe('filledTicks：進度', () => {
  it('有一點進度至少一格，沒滿不畫滿', () => {
    expect(filledTicks(1, 1000, 30)).toBe(1);
    expect(filledTicks(999, 1000, 30)).toBe(29);
    expect(filledTicks(1000, 1000, 30)).toBe(30);
  });
  it('沒有上限或沒有進度就是 0 格', () => {
    expect(filledTicks(3, 0, 30)).toBe(0);
    expect(filledTicks(0, 10, 30)).toBe(0);
  });
});
