import { describe, expect, it } from 'vitest';
import { designData } from '../../../e2e/fixtures/design-data';
import { sliceHistory } from '../../../e2e/fixtures/backend-logic';
import {
  DEFAULT_RANGE,
  RANGES,
  rangeDef,
  seriesStats,
  trendSeries,
  trendTicks,
  type RangeId,
} from '../history';
import type { HistoryPoint } from '../../types';

const inRange = (id: RangeId) => sliceHistory(designData.history.points, rangeDef(id).days).points;

const point = (date: string, p: Partial<HistoryPoint> = {}): HistoryPoint => ({
  date,
  total: 100,
  stockCostValue: 60,
  cashTwd: 30,
  netWorth: 90,
  liabilities: 10,
  ...p,
});

describe('區間', () => {
  it('30D／90D／1Y／ALL，預設 90D', () => {
    expect(RANGES.map((r) => [r.id, r.days, r.name])).toEqual([
      ['30D', 30, '30 天'],
      ['90D', 90, '90 天'],
      ['1Y', 365, '1 年'],
      ['ALL', 0, '全部'],
    ]);
    expect(DEFAULT_RANGE).toBe('90D');
    expect(rangeDef('1Y').days).toBe(365);
  });
});

describe('設計稿資料集（README 畫面 1／2 與走勢區間）', () => {
  it('90 天 +144,643（+8.45%），以淨資產算', () => {
    const t = trendSeries(inRange('90D'), '90D');
    expect(t.basis).toBe('net');
    expect(t.delta).toBe(144_643);
    expect(t.pct!.toFixed(2)).toBe('8.45');
    expect(t.ticks).toEqual(['06-24', '07-16', '08-07', '08-31', '09-22']);
  });

  it('30 天 +44,643（+2.46%）', () => {
    const t = trendSeries(inRange('30D'), '30D');
    expect([t.delta, t.pct!.toFixed(2)]).toEqual([44_643, '2.46']);
    expect(t.ticks).toHaveLength(5);
    expect(t.ticks.at(-1)).toBe('09-22');
  });

  it('1 年 +296,643（+19.02%），刻度是年月', () => {
    const t = trendSeries(inRange('1Y'), '1Y');
    expect([t.delta, t.pct!.toFixed(2)]).toEqual([296_643, '19.02']);
    expect(t.ticks).toEqual(['2025-09', '2025-12', '2026-03', '2026-06', '2026-09']);
  });

  it('全部：第一天還沒有淨資產欄位 → 以總資產算 +676,643，刻度每年一個', () => {
    const t = trendSeries(inRange('ALL'), 'ALL');
    expect(t.basis).toBe('total');
    expect(t.delta).toBe(676_643);
    expect(t.ticks).toEqual(['2023', '2024', '2025', '2026']);
  });

  it('淨資產缺值保留 null（不是 0），欄位出現後才有值', () => {
    const t = trendSeries(inRange('ALL'), 'ALL');
    const firstNet = t.net.findIndex((v) => v !== null);
    expect(t.net[0]).toBeNull();
    expect(t.net.slice(0, firstNet).every((v) => v === null)).toBe(true);
    expect(t.net.includes(0)).toBe(false);
    expect(t.dates[firstNet]! >= '2025-06-01').toBe(true);
    expect(t.net.at(-1)).toBe(designData.snapshot.totals.netWorth);
  });

  it('成本基準 = 股票成本 ＋ 現金', () => {
    const t = trendSeries(inRange('30D'), '30D');
    const { stockCostValue, cashTwd } = designData.snapshot.totals;
    expect(t.cost.at(-1)).toBe(stockCostValue + cashTwd);
  });

  it('統計：天數是區間內的筆數，回撤 ≤ 0', () => {
    const t = trendSeries(inRange('90D'), '90D');
    expect(t.stats!.days).toBe(t.dates.length);
    expect(t.stats!.min).toBe(1_712_000);
    expect(t.stats!.maxDrawdownPct).toBeLessThanOrEqual(0);
  });
});

describe('trendSeries 邊界', () => {
  it('整段都沒有淨資產 → 以總資產算，net 全是 null', () => {
    const pts = [point('2026-01-01', { netWorth: null, total: 100 }), point('2026-01-02', { netWorth: undefined, total: 120 })];
    const t = trendSeries(pts, '30D');
    expect(t).toMatchObject({ basis: 'total', delta: 20, pct: 20, net: [null, null] });
  });

  it('第一天有淨資產：以淨資產算（負債變動也算進去）', () => {
    const pts = [point('2026-01-01', { netWorth: 80 }), point('2026-01-02', { netWorth: 100, total: 200 })];
    expect(trendSeries(pts, '30D')).toMatchObject({ basis: 'net', delta: 20, pct: 25 });
  });

  it('沒有總資產的點不進序列；成本缺一個欄位就是 null', () => {
    const pts = [
      point('2026-01-01', { total: null }),
      point('2026-01-02', { cashTwd: null }),
      point('2026-01-03'),
    ];
    const t = trendSeries(pts, '30D');
    expect(t.dates).toEqual(['2026-01-02', '2026-01-03']);
    expect(t.cost).toEqual([null, 90]);
  });

  it('少於兩點：沒有區間變化；沒有點：也沒有統計', () => {
    expect(trendSeries([point('2026-01-01')], '30D')).toMatchObject({ delta: null, pct: null, ticks: ['01-01'] });
    expect(trendSeries([], '90D')).toMatchObject({ dates: [], delta: null, stats: null, ticks: [] });
  });

  it('第一點 ≤ 0：金額照算，百分比 null', () => {
    const pts = [point('2026-01-01', { netWorth: -50 }), point('2026-01-02', { netWorth: 50 })];
    expect(trendSeries(pts, '30D')).toMatchObject({ delta: 100, pct: null });
  });
});

describe('trendTicks', () => {
  it('點數少於 5 時不重複', () => {
    expect(trendTicks(['2026-01-01', '2026-01-02', '2026-01-03'], '30D')).toEqual(['01-01', '01-02', '01-03']);
  });

  it('1Y 同一個月只留一次', () => {
    expect(trendTicks(['2026-01-01', '2026-01-02', '2026-01-05'], '1Y')).toEqual(['2026-01']);
  });

  it('ALL 還不滿兩個年份：退回年月；只有一個月就用月日', () => {
    const months = ['2026-03-02', '2026-04-15', '2026-06-01', '2026-08-03', '2026-09-22'];
    expect(trendTicks(months, 'ALL')).toEqual(['2026-03', '2026-04', '2026-06', '2026-08', '2026-09']);
    expect(trendTicks(['2026-09-01', '2026-09-10', '2026-09-22'], 'ALL')).toEqual(['09-01', '09-10', '09-22']);
    expect(trendTicks([], 'ALL')).toEqual([]);
  });
});

describe('seriesStats', () => {
  it('最大回撤由前高算起', () => {
    expect(seriesStats([100, 120, 90, 130])).toEqual({ max: 130, min: 90, maxDrawdownPct: -25, days: 4 });
  });

  it('空序列 → null', () => {
    expect(seriesStats([])).toBeNull();
  });
});
