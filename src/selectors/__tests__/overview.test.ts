import { describe, expect, it } from 'vitest';
import { designData } from '../../../e2e/fixtures/design-data';
import { sliceHistory } from '../../../e2e/fixtures/backend-logic';
import { flowRows, monthFlow, type MonthFlow } from '../cashflow';
import { rangeDef, trendSeries, type RangeId } from '../history';
import {
  cashflowBars,
  cashflowWaterfall,
  dayKpi,
  driftKpi,
  keyStats,
  rangeKpi,
  structureSplit,
  topMover,
  type HeroKpi,
} from '../overview';
import { ppText } from '../rebalance';
import type { Rebalance, Snapshot, StockRow } from '../../types';

/** hero KPI 的說明文字（畫面上是「今日 」＋ 等寬的「+0.40%」） */
const heroCaption = (k: Pick<HeroKpi, 'label' | 'pct'>): string => (k.pct ? `${k.label} ${k.pct}` : k.label);

const snap = designData.snapshot;
const FLOW = flowRows(
  {
    expenses: designData.expenses,
    incomes: designData.incomes,
    recurringExpenses: designData.recurringExpenses,
    repayments: designData.repayments,
  },
  snap.fx.rates,
);
const SEPT = monthFlow(FLOW, '2026-09');
const series = (id: RangeId) => trendSeries(sliceHistory(designData.history.points, rangeDef(id).days).points, id);

describe('structureSplit', () => {
  it('設計稿：台股 73.6%、現金 26.4%（佔總資產，不含負債）', () => {
    const s = structureSplit(snap.totals)!;
    expect(s.stock.toFixed(3)).toBe('0.736');
    expect(s.cash.toFixed(3)).toBe('0.264');
    expect(s.stock + s.cash).toBeCloseTo(1);
  });

  it('總資產 0 → null', () => {
    expect(structureSplit({ total: 0, stockMarketValue: 0, cashTwd: 0 })).toBeNull();
  });
});

describe('目標偏離', () => {
  it('ppText：帶號、一位小數、四捨五入到 0 時不帶號', () => {
    expect([ppText(3.62), ppText(-1.26), ppText(-0.04), ppText(0)]).toEqual(['+3.6pp', '−1.3pp', '0.0pp', '0.0pp']);
  });

  it('設計稿：+3.6pp，超出容許帶 → warn', () => {
    expect(driftKpi(snap.rebalance)).toMatchObject({ value: '+3.6pp', tone: 'warn' });
    expect(driftKpi(snap.rebalance).title).toContain('目標 70%');
  });

  it('已達標 → 不上色；沒設目標 → 「—」', () => {
    expect(driftKpi({ ...snap.rebalance, balanced: true }).tone).toBe('flat');
    expect(driftKpi({ ...snap.rebalance, enabled: false })).toMatchObject({ value: '—', tone: 'flat' });
    expect(driftKpi(null).value).toBe('—');
  });

  it('舊後端沒有 balanced：看每一列是不是都已達標', () => {
    const r: Rebalance = { ...snap.rebalance, balanced: undefined };
    expect(driftKpi(r).tone).toBe('warn');
    const hold: Rebalance = { ...r, rows: r.rows.map((row) => ({ ...row, action: 'hold' as const })) };
    expect(driftKpi(hold).tone).toBe('flat');
  });
});

describe('首頁的三個關鍵數字', () => {
  it('未實現損益（上漲跌色）、已領股息與本月淨流入（收支，不上色）', () => {
    expect(keyStats(snap, SEPT).map((k) => [k.label, k.value, k.tone, k.masked])).toEqual([
      ['未實現損益', '+NT$23,200', 'up', true],
      ['已領股息', 'NT$5,000', 'flat', true],
      ['本月淨流入', '+NT$20,220', 'flat', true],
    ]);
  });

  it('放不下的數字收進說明：扣費後未實現、含息報酬、收支三項', () => {
    const [unrealized, dividends, monthNet] = keyStats(snap, SEPT);
    expect(unrealized!.title).toContain(`扣除賣出手續費與證交稅後 +NT$${snap.totals.netUnrealized.toLocaleString('zh-TW', { maximumFractionDigits: 0 })}`);
    expect(dividends!.title).toContain('含息報酬 +NT$28,200');
    expect(monthNet!.title).toBe('收入 NT$68,000 − 支出 NT$41,280 − 還款 NT$6,500');
  });

  it('設定「持股只看 %」：損益改寫報酬率、股息遮起來，說明不帶金額', () => {
    const [unrealized, dividends, monthNet] = keyStats(snap, SEPT, true);
    expect([unrealized!.value, unrealized!.tone, unrealized!.masked]).toEqual([`+${snap.totals.unrealizedPct.toFixed(2)}%`, 'up', false]);
    expect(dividends!.value).toBe('—');
    expect(`${unrealized!.title} ${dividends!.title}`).not.toContain('NT$');
    expect(monthNet!.value).toBe('+NT$20,220');
  });

  it('收支帳還沒回來：本月淨流入「—」', () => {
    expect(keyStats(snap, null)[2]).toMatchObject({ value: '—', tone: 'flat', masked: false });
  });
});

describe('hero 的兩個 KPI', () => {
  it('今日 +5,580（+0.40%），說明主要來自哪一檔', () => {
    const k = dayKpi(snap);
    expect([k.value, heroCaption(k), k.tone]).toEqual(['+NT$5,580', '今日 +0.40%', 'up']);
    expect(k.title).toBe('主要來自 台積電 +NT$4,000');
  });

  it('topMover 跳過沒有即時報價（null）與 0 的', () => {
    const rows = [
      { name: 'a', dayPl: null },
      { name: 'b', dayPl: 0 },
      { name: 'c', dayPl: -300 },
      { name: 'd', dayPl: 200 },
    ] as unknown as StockRow[];
    expect(topMover(rows)?.name).toBe('c');
    expect(topMover([])).toBeNull();
  });

  it('都沒有漲跌（有報價、每檔今日都是 0）：說明改成昨收的總資產', () => {
    const still = { ...snap, stocks: snap.stocks.map((s) => ({ ...s, dayPl: 0 })) } as Snapshot;
    expect(dayKpi(still).title).toBe(`昨收總資產 NT$${(snap.totals.total - snap.totals.dayPl).toLocaleString('zh-TW', { maximumFractionDigits: 0 })}`);
  });

  it('沒有任何一檔有報價（dayPl 全是 null）：今日是「—」不是後端加總出來的 0（null ≠ 0）', () => {
    const noQuote = {
      ...snap,
      stocks: snap.stocks.map((s) => ({ ...s, dayPl: null, changePercent: null, hasLivePrice: false })),
      totals: { ...snap.totals, dayPl: 0, dayPlPct: 0 },
    } as Snapshot;
    expect(dayKpi(noQuote)).toMatchObject({ value: '—', pct: '', tone: 'flat', title: '沒有即時報價' });
  });

  it('區間變化跟著選的區間：90 天 +144,643（+8.45%）、1 年 +296,643（+19.02%）', () => {
    expect(heroCaption(rangeKpi(series('90D'), '90D'))).toBe('90 天 +8.45%');
    expect(rangeKpi(series('90D'), '90D')).toMatchObject({ value: '+NT$144,643', tone: 'up' });
    expect(rangeKpi(series('1Y'), '1Y')).toMatchObject({ value: '+NT$296,643', label: '1 年', pct: '+19.02%' });
  });

  it('全部：第一天還沒有淨資產 → 說明寫「總資產」', () => {
    const k = rangeKpi(series('ALL'), 'ALL');
    expect(k.value).toBe('+NT$676,643');
    expect(k.label).toBe('全部 總資產');
    expect(k.title).toContain('以總資產計算');
  });

  it('還沒抓到 → 「—」，說明只有區間名稱', () => {
    expect(rangeKpi(null, '30D')).toEqual({ value: '—', label: '30 天', pct: '', tone: 'flat' });
    expect(heroCaption({ label: '30 天', pct: '' })).toBe('30 天');
  });
});

describe('本月現金流', () => {
  it('設計稿：收入 100%、支出 60.7%、還款 9.6%', () => {
    expect(cashflowBars(SEPT).map((b) => [b.label, b.amount, (b.ratio * 100).toFixed(1)])).toEqual([
      ['收入', 68_000, '100.0'],
      ['支出', 41_280, '60.7'],
      ['還款', 6_500, '9.6'],
    ]);
  });

  it('支出比收入多時以支出為滿格；全部 0 時沒有條', () => {
    const m = { income: 100, expense: 200, repayment: 0, net: -100, count: 2, skipped: 0 };
    expect(cashflowBars(m).map((b) => b.ratio)).toEqual([0.5, 1, 0]);
    expect(cashflowBars({ ...m, income: 0, expense: 0 }).map((b) => b.ratio)).toEqual([0, 0, 0]);
  });
});

describe('本月現金流：橫向瀑布', () => {
  type Row = [string, number, number, number, 'left' | 'right'];
  const rows = (m: MonthFlow): Row[] =>
    cashflowWaterfall(m).bars.map((b) => [b.label, b.amount, b.start, b.end, b.grow]);
  const flow = (income: number, expense: number, repayment: number): MonthFlow => ({
    income,
    expense,
    repayment,
    net: income - expense - repayment,
    count: 1,
    skipped: 0,
  });

  it('淨流入為正（設計稿 9 月）：收入滿格、支出與還款往下掉、淨流入 0 → 29.74%；沒有零線', () => {
    expect(rows(SEPT)).toEqual([
      ['收入', 68_000, 0, 100, 'left'],
      ['支出', 41_280, 39.29, 100, 'right'],
      ['還款', 6_500, 29.74, 39.29, 'right'],
      ['淨流入', 20_220, 0, 29.74, 'left'],
    ]);
    const w = cashflowWaterfall(SEPT);
    expect(w.zero).toBe(0);
    expect(w.negative).toBe(false);
  });

  it('入不敷出：刻度含負的一側，零線在中間；支出跨過零、還款與淨流入在零線左邊', () => {
    const m = flow(100, 150, 50); // 收入 100 → 支出後 −50 → 還款後 −100
    expect(rows(m)).toEqual([
      ['收入', 100, 50, 100, 'left'],
      ['支出', 150, 25, 100, 'right'],
      ['還款', 50, 0, 25, 'right'],
      ['淨流入', -100, 0, 50, 'right'],
    ]);
    const w = cashflowWaterfall(m);
    expect(w.zero).toBe(50);
    expect(w.negative).toBe(true);
  });

  it('沒有收入：收入寬 0、貼在最右的零線；其餘全在零線左邊', () => {
    const m = flow(0, 300, 100);
    expect(rows(m)).toEqual([
      ['收入', 0, 100, 100, 'left'],
      ['支出', 300, 25, 100, 'right'],
      ['還款', 100, 0, 25, 'right'],
      ['淨流入', -400, 0, 100, 'right'],
    ]);
    expect(cashflowWaterfall(m).zero).toBe(100);
    expect(cashflowWaterfall(m).negative).toBe(true);
  });

  it('全部為 0：每段寬 0、零線在最左、不畫負的一側', () => {
    const w = cashflowWaterfall(flow(0, 0, 0));
    expect(w.bars.map((b) => [b.start, b.end])).toEqual([
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
    expect(w.zero).toBe(0);
    expect(w.negative).toBe(false);
  });

  it('剛好打平：淨流入寬 0，停在零線上', () => {
    const net = cashflowWaterfall(flow(100, 60, 40)).bars[3]!;
    expect([net.start, net.end]).toEqual([0, 0]);
  });
});
