import { describe, expect, it } from 'vitest';
import { designData } from '../../../e2e/fixtures/design-data';
import { sliceHistory } from '../../../e2e/fixtures/backend-logic';
import { flowRows, monthFlow } from '../cashflow';
import { rangeDef, trendSeries, type RangeId } from '../history';
import {
  accountBars,
  cashflowBars,
  dayKpi,
  driftKpi,
  overviewKpis,
  rangeKpi,
  structureSplit,
  todayRows,
  topMover,
  type HeroKpi,
} from '../overview';
import { ppText } from '../rebalance';
import { upcomingItems } from '../upcoming';
import type { CashRow, Rebalance, Snapshot, StockRow } from '../../types';

/** hero KPI 的說明文字（畫面上是「今日 」＋ 等寬的「+0.40%」） */
const heroCaption = (k: Pick<HeroKpi, 'label' | 'pct'>): string => (k.pct ? `${k.label} ${k.pct}` : k.label);

const NOW = new Date(2026, 8, 22, 12, 0, 0); // 2026-09-22 本地時間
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

describe('KPI 卡（設計稿畫面 1 右側）', () => {
  it('五列的名稱、值、顏色', () => {
    expect(overviewKpis(snap, SEPT).map((k) => [k.label, k.value, k.tone])).toEqual([
      ['未實現損益', '+NT$23,200', 'up'],
      ['含息報酬', '+NT$28,200', 'up'],
      ['投入成本', 'NT$1,372,400', 'flat'],
      ['本月淨流入', '+NT$20,220', 'flat'],
      ['目標偏離', '+3.6pp', 'warn'],
    ]);
  });

  it('舊摘要卡的數字收進說明：扣費後未實現、已領股利', () => {
    const [unrealized, totalPl, , monthNet] = overviewKpis(snap, SEPT);
    expect(unrealized!.title).toContain(`扣除賣出手續費與證交稅後 +NT$${snap.totals.netUnrealized.toLocaleString('zh-TW', { maximumFractionDigits: 0 })}`);
    expect(totalPl!.title).toContain('已領股利 NT$5,000');
    expect(monthNet!.title).toBe('收入 NT$68,000 − 支出 NT$41,280 − 還款 NT$6,500');
  });

  it('設定「持股只看 %」：損益兩列改顯示 %，說明也不帶金額；其他列照舊', () => {
    const [unrealized, totalPl, cost] = overviewKpis(snap, SEPT, true);
    expect([unrealized!.value, unrealized!.tone]).toEqual([`+${snap.totals.unrealizedPct.toFixed(2)}%`, 'up']);
    expect(totalPl!.value).toBe(`+${snap.totals.totalPlPct.toFixed(2)}%`);
    expect(`${unrealized!.title} ${totalPl!.title}`).not.toContain('NT$');
    expect(cost!.value).toBe('NT$1,372,400');
  });

  it('收支帳還沒回來：本月淨流入「—」', () => {
    expect(overviewKpis(snap, null)[3]).toMatchObject({ value: '—', tone: 'flat' });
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

describe('手機「今天」', () => {
  const due = upcomingItems(snap, { rewards: designData.dividendRewards, incomes: designData.incomes }, NOW, 99);

  it('設計稿：待繳信用卡、待領 2 筆、本月淨流入、目標偏離', () => {
    expect(todayRows(snap, due, designData.dividendRewards, SEPT).map((r) => [r.kind, r.label, r.value, r.tone])).toEqual([
      ['due', '待繳 · 信用卡 10/05', 'NT$28,457', 'flat'],
      ['rewards', '待領股息 · 2 筆', 'NT$7,500', 'flat'],
      ['monthNet', '本月淨流入', '+NT$20,220', 'flat'],
      ['drift', '目標偏離', '+3.6pp', 'warn'],
    ]);
  });

  it('待繳那一列帶著負債與建議金額（開「記一筆還款」用）', () => {
    const [row] = todayRows(snap, due, designData.dividendRewards, SEPT);
    expect(row!.liability?.id).toBe(snap.liabilities[0]!.id);
    expect(row!.amount).toBe(28_457);
  });

  it('沒有待繳、沒有待領就不列；待領帳本還在載入顯示「—」', () => {
    const none = todayRows(snap, [], { rewards: [], summary: { count: 0, totalAmount: 0 } }, null);
    expect(none.map((r) => [r.kind, r.value])).toEqual([
      ['monthNet', '—'],
      ['drift', '+3.6pp'],
    ]);
    expect(todayRows(snap, [], null, null)[0]).toMatchObject({ kind: 'rewards', label: '待領股息', value: '—' });
  });
});

describe('手機「結構」：帳戶分佈', () => {
  it('設計稿：四個帳戶，條長相對最大的那一個', () => {
    expect(accountBars(snap).map((a) => [a.name, a.amount, a.ratio.toFixed(3)])).toEqual([
      ['台新銀行', 'NT$268,400', '1.000'],
      ['國泰世華', 'NT$142,000', '0.529'],
      ['永豐證券', 'NT$58,600', '0.218'],
      ['現金', 'NT$31,000', '0.115'],
    ]);
  });

  it('外幣帳戶帶幣別與兩位小數，滑過去看台幣', () => {
    const usd = { id: 'u', institution: '美元戶', currency: 'USD', amount: 1000, rate: 30, twdValue: 30_000, note: '' } as CashRow;
    const s = { ...snap, cash: [usd] } as Snapshot;
    expect(accountBars(s)[0]).toMatchObject({ amount: 'USD 1,000.00', ratio: 1, title: '約台幣 NT$30,000' });
    expect(accountBars({ ...snap, cash: [] } as Snapshot)).toEqual([]);
  });
});
