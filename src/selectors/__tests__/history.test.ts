import { describe, expect, it } from 'vitest';
import { designData } from '../../../e2e/fixtures/design-data';
import { sliceHistory } from '../../../e2e/fixtures/backend-logic';
import {
  DEFAULT_RANGE,
  RANGES,
  costBaseline,
  hoverIndex,
  rangeDef,
  seriesStats,
  trendGeometry,
  trendPointAt,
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

describe('trendGeometry（手畫走勢圖）', () => {
  const BOX = { width: 760, height: 116, pad: 10 };
  const s = (net: (number | null)[], total: number[], cost: (number | null)[] = total.map(() => null)) => ({
    net,
    total,
    cost,
  });

  it('線從左邊畫到右邊（第一點 x=0、最後一點 x=寬）：圖跟卡片一樣寬', () => {
    const g = trendGeometry(trendSeries(inRange('90D'), '90D'), BOX, { cost: true })!;
    expect(g.primary).toBe('net');
    expect(g.line.startsWith('M0.0,')).toBe(true);
    expect(g.line).toMatch(/L760\.0,[\d.]+$/);
    expect(g.cost.startsWith('M0.0,')).toBe(true);
    expect(g.context).toBe('');
  });

  it('值域：最小值貼底（高 − pad）、最大值貼頂（pad）', () => {
    const g = trendGeometry(s([100, 200, 150], [110, 210, 160]), BOX)!;
    expect(g.y(100)).toBe(106);
    expect(g.y(200)).toBe(10);
    expect(g.line).toBe('M0.0,106.0 L380.0,10.0 L760.0,58.0');
    // 面積封閉到 viewBox 底
    expect(g.area).toBe('M0.0,106.0 L380.0,10.0 L760.0,58.0 L760.0,116 L0.0,116 Z');
  });

  it('成本虛線跟主線比得起來：有淨資產的日子扣負債，還沒有的日子不扣；落差都是未實現', () => {
    // 第 0 天還沒有淨資產欄位（總資產 100、成本基準 90）；第 1 天總資產 120、負債 20、成本基準 105
    const series = s([null, 100], [100, 120], [90, 105]);
    expect(costBaseline(series, 0)).toBe(90);
    expect(costBaseline(series, 1)).toBe(85);
    expect(costBaseline(s([100], [100], [null]), 0)).toBeNull();
    const g = trendGeometry(series, { width: 100, height: 100, pad: 0 }, { cost: true })!;
    // 虛線畫的是 90 → 85（不是原始成本基準 90 → 105）
    expect(g.cost).toBe(`M0.0,${g.y(90).toFixed(1)} L100.0,${g.y(85).toFixed(1)}`);
    // 設計稿資料：淨資產線永遠在虛線上面（未實現為正），不會被負債誤畫成虧損
    const t = trendSeries(inRange('90D'), '90D');
    const last = t.dates.length - 1;
    expect(costBaseline(t, last)!).toBeLessThan(t.net[last]!);
  });

  it('要畫成本線時值域也容納它', () => {
    const g = trendGeometry(s([100, 200], [100, 200], [50, 60]), BOX, { cost: true })!;
    expect(g.y(50)).toBe(106);
    // 60 → 10 + 96 × (1 − 10/150) = 99.6
    expect(g.cost).toBe('M0.0,106.0 L760.0,99.6');
    expect(trendGeometry(s([100, 200], [100, 200], [50, 60]), BOX)!.cost).toBe('');
  });

  it('淨資產缺值：斷開重新起筆、不補 0；缺值那段另外畫總資產脈絡線（接到淨資產起點那天為止）', () => {
    const g = trendGeometry(s([null, null, 100, 120], [90, 95, 110, 130]), { width: 300, height: 100, pad: 0 })!;
    expect(g.primary).toBe('net');
    expect(g.line.startsWith('M200.0,')).toBe(true);
    expect(g.line).not.toContain('L0.0');
    expect(g.context.startsWith('M0.0,')).toBe(true);
    expect(g.context).toMatch(/L200\.0,[\d.]+$/);
    expect(g.context).not.toContain('300.0');
    expect(g.area.startsWith('M200.0,')).toBe(true);
    // 值域只算畫出來的：130（總資產最後一天）沒有畫，最高是淨資產 120
    expect(g.y(120)).toBe(0);
  });

  it('中間斷一段：兩段各自一塊面積', () => {
    const g = trendGeometry(s([1, 2, null, 3, 4], [1, 2, 2, 3, 4]), BOX)!;
    expect(g.line.match(/M/g)).toHaveLength(2);
    expect(g.area.match(/Z/g)).toHaveLength(2);
  });

  it('設計稿「全部」：前兩年沒有淨資產 → 主線從欄位出現那天開始，脈絡線畫滿', () => {
    const g = trendGeometry(trendSeries(inRange('ALL'), 'ALL'), BOX, { cost: true })!;
    expect(g.primary).toBe('net');
    expect(g.line.startsWith('M0.0')).toBe(false);
    expect(g.context.startsWith('M0.0,')).toBe(true);
  });

  it('整段都沒有淨資產（舊紀錄）→ 主線退回總資產', () => {
    const g = trendGeometry(s([null, null], [100, 120]), BOX)!;
    expect(g.primary).toBe('total');
    expect(g.line).toBe('M0.0,106.0 L760.0,10.0');
    expect(g.context).toBe('');
  });

  it('一個點：畫在正中間；全部同一個值：畫在高度中間', () => {
    const one = trendGeometry(s([100], [100]), BOX)!;
    expect(one.x(0)).toBe(380);
    expect(one.y(100)).toBe(58);
    expect(one.area).toBe('');
    const flat = trendGeometry(s([5, 5, 5], [5, 5, 5]), BOX)!;
    expect(flat.line).toBe('M0.0,58.0 L380.0,58.0 L760.0,58.0');
  });

  it('沒有點 → null', () => {
    expect(trendGeometry(s([], []), BOX)).toBeNull();
  });
});

describe('hoverIndex', () => {
  it('水平位置 → 最近的索引，超出範圍夾住', () => {
    expect([0, 0.5, 1, 0.24, -0.3, 1.7].map((r) => hoverIndex(r, 5))).toEqual([0, 2, 4, 1, 0, 4]);
  });

  it('只有一點 → 0；沒有點或 NaN → null', () => {
    expect(hoverIndex(0.8, 1)).toBe(0);
    expect(hoverIndex(0.5, 0)).toBeNull();
    expect(hoverIndex(Number.NaN, 5)).toBeNull();
  });
});

describe('trendPointAt（讀數）', () => {
  it('今天：淨資產、成本基準（扣負債，跟淨資產比）、未實現（兩線落差）、負債（總資產 − 淨資產）', () => {
    const t = trendSeries(inRange('30D'), '30D');
    const p = trendPointAt(t, t.dates.length - 1)!;
    const totals = designData.snapshot.totals;
    expect(p.date).toBe('2026-09-22');
    expect(p.net).toBe(totals.netWorth);
    // 1,372,400 ＋ 500,000 − 38,957 = 1,833,443：在淨資產 1,856,643 的下面
    expect(Math.round(p.cost!)).toBe(Math.round(totals.stockCostValue + totals.cashTwd - totals.liabilities));
    expect(p.cost!).toBeLessThan(p.net!);
    expect(Math.round(p.unrealized!)).toBe(Math.round(totals.unrealized));
    expect(Math.round(p.net! - p.cost!)).toBe(Math.round(totals.unrealized));
    expect(Math.round(p.liabilities!)).toBe(Math.round(totals.liabilities));
  });

  it('那天還沒有淨資產欄位：負債是 null（不是 0）；超出範圍 → null', () => {
    const t = trendSeries([point('2025-01-02', { netWorth: null, liabilities: null })], 'ALL');
    expect(trendPointAt(t, 0)).toMatchObject({ net: null, liabilities: null, unrealized: 10 });
    expect(trendPointAt(t, 3)).toBeNull();
  });
});
