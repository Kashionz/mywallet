import { describe, expect, it } from 'vitest';
import { designData } from '../../../e2e/fixtures/design-data';
import { sliceHistory } from '../../../e2e/fixtures/backend-logic';
import { groupShell, mobileHero, type ShellLedgers } from '../shell';
import { flowRows, monthFlow } from '../cashflow';
import { daysLabel, daysUntil, mmdd, shortDate } from '../dates';
import { trendSeries } from '../history';
import type { Liability, Snapshot, StockRow } from '../../types';

const NOW = new Date(2026, 8, 22, 12, 0, 0); // 2026-09-22 本地時間
const INFO = (code?: string) => ({ label: code === 'sinopac' ? '永豐金' : code || '未指定', hasApi: code === 'sinopac' });

const NO_LEDGERS: ShellLedgers = {
  trades: null,
  dividends: null,
  rewards: null,
  incomes: null,
  recurringExpenses: null,
};

const DESIGN_FLOW = flowRows(
  {
    expenses: designData.expenses,
    incomes: designData.incomes,
    recurringExpenses: designData.recurringExpenses,
    repayments: designData.repayments,
  },
  designData.snapshot.fx.rates,
);

const DESIGN_LEDGERS: ShellLedgers = {
  trades: designData.trades!,
  dividends: designData.dividends!,
  rewards: designData.dividendRewards!,
  incomes: designData.incomes!,
  recurringExpenses: designData.recurringExpenses!,
  flow: DESIGN_FLOW,
};

function stock(id: string, symbol: string, dayPl: number | null, changePercent: number | null): StockRow {
  return { id, symbol, name: `名稱${symbol}`, dayPl, changePercent, lots: [], price: 0 } as unknown as StockRow;
}

function snap(partial: Partial<Snapshot>): Snapshot {
  return {
    stocks: [],
    cash: [],
    liabilities: [],
    totals: {
      total: 1_895_600,
      stockMarketValue: 1_395_600,
      stockCostValue: 1_372_400,
      cashTwd: 500_000,
      liabilities: 38_957,
      netWorth: 1_856_643,
      unrealized: 23_200,
      unrealizedPct: 1.69,
      dayPl: 5_580,
      dayPlPct: 0.4,
    },
    ...partial,
  } as unknown as Snapshot;
}

describe('dates', () => {
  it('shortDate：同一年只寫月日，跨年寫出年份', () => {
    expect(shortDate('2026-09-25', NOW)).toBe('09/25');
    expect(shortDate('2026-09-25', new Date(2027, 0, 1))).toBe('2026-09-25');
    expect(shortDate('', NOW)).toBe('—');
  });

  it('mmdd', () => {
    expect(mmdd('2026-10-05')).toBe('10/05');
    expect(mmdd('bad')).toBe('bad');
  });

  it('daysUntil 用本地日期，不受時刻影響', () => {
    expect(daysUntil('2026-10-05', NOW)).toBe(13);
    expect(daysUntil('2026-09-22', NOW)).toBe(0);
    expect(daysUntil('2026-09-20', NOW)).toBe(-2);
    expect(daysUntil('nope', NOW)).toBeNull();
  });

  it('daysLabel', () => {
    expect(daysLabel(13)).toBe('13 天後');
    expect(daysLabel(0)).toBe('今天');
    expect(daysLabel(-2)).toBe('已過 2 天');
  });
});

describe('groupShell', () => {
  it('投資：今日變動最大 = 漲最多兩檔 ＋ 跌最多兩檔（README），依 |今日損益| 排序、跳過沒有報價的檔', () => {
    const s = snap({
      stocks: [
        stock('g', '0050', 960, 0.51),
        stock('a', '2882', -600, -0.44),
        stock('b', '2330', 4000, 0.68),
        stock('c', '1234', null, null),
        stock('d', '2454', -1300, -0.98),
        stock('e', '2603', 2500, 1.23),
        stock('f', '3008', -180, -0.08),
      ],
    });
    const shell = groupShell('invest', s, NO_LEDGERS, NOW, INFO);
    expect(shell.asides[0]!.items.map((a) => a.name.split(' ')[0])).toEqual(['2330', '2603', '2454', '2882']);
    expect(shell.asides[0]!.items[0]).toMatchObject({ amount: '+NT$4,000', tone: 'up', ratio: 1, sub: '+0.68%' });
    expect(shell.asides[0]!.items[2]).toMatchObject({ amount: '−NT$1,300', tone: 'down' });
    expect(shell.total).toBe(1_395_600);
    // 交易紀錄還沒載入時 meta 只講檔數
    expect(shell.meta).toBe('7 檔');
  });

  it('投資：只有漲的（或只有跌的）不到兩檔時由另一邊補滿四檔', () => {
    const s = snap({
      stocks: [
        stock('a', '2330', 4000, 0.68),
        stock('b', '2603', 2500, 1.23),
        stock('c', '0050', 960, 0.51),
        stock('d', '2412', 300, 0.2),
        stock('e', '2454', -100, -0.1),
        stock('f', '9999', 50, 0.1),
      ],
    });
    const items = groupShell('invest', s, NO_LEDGERS, NOW, INFO).asides[0]!.items;
    expect(items.map((a) => a.name.split(' ')[0])).toEqual(['2330', '2603', '0050', '2454']);
    const allUp = snap({ stocks: [stock('a', '2330', 4000, 0.6), stock('b', '2603', 2500, 1), stock('c', '0050', 960, 0.5), stock('d', '2412', 300, 0.2), stock('e', '9999', 50, 0.1)] });
    expect(groupShell('invest', allUp, NO_LEDGERS, NOW, INFO).asides[0]!.items.map((a) => a.name.split(' ')[0])).toEqual([
      '2330',
      '2603',
      '0050',
      '2412',
    ]);
  });

  it('投資：幣安批次顯示來源名稱，不標成手動', () => {
    const crypto = { ...stock('btc', 'BTC', 0, 0), price: 100, shares: 0.5, marketValue: 1_600, currency: 'USD',
      lots: [{ id: 'lot-btc', shares: 0.5, cost: 50, broker: 'binance' }] } as StockRow;
    const info = (code?: string) => ({ label: code === 'binance' ? '幣安' : code || '未指定', hasApi: false });
    const items = groupShell('invest', snap({ stocks: [crypto] }), NO_LEDGERS, NOW, info).asides[1]!.items;
    expect(items[0]!.name).toBe('幣安');
    expect(items[0]!.amount).toBe('NT$1,600');
    // 設定「持股只看 %」：券商分佈的金額就是市值，改成只寫佔比
    const pctOnly = groupShell('invest', snap({ stocks: [crypto] }), NO_LEDGERS, NOW, info, { hideHoldingAmounts: true })
      .asides[1]!.items[0]!;
    expect([pctOnly.amount, pctOnly.sub]).toEqual(['100.0%', '']);
  });

  it('投資：今日變動最大是空的時候說原因（沒有報價 ≠ 今天沒動）', () => {
    const noQuote = groupShell('invest', snap({ stocks: [stock('a', '2330', null, null)] }), NO_LEDGERS, NOW, INFO);
    expect(noQuote.asides[0]).toMatchObject({ items: [], empty: '沒有即時報價' });
    const still = groupShell('invest', snap({ stocks: [stock('a', '2330', 0, 0)] }), NO_LEDGERS, NOW, INFO);
    expect(still.asides[0]!.empty).toBe('今日沒有變動');
    expect(groupShell('invest', snap({ stocks: [] }), NO_LEDGERS, NOW, INFO).asides[0]!.empty).toBe('還沒有持股');
    expect(groupShell('invest', null, NO_LEDGERS, NOW, INFO).asides[0]!.empty).toBeUndefined();
  });

  it('snapshot 還沒回來或讀取失敗：投資／資金的 meta 是「—」，不是「0 檔」「0 帳戶 · 0 負債」（null ≠ 0）', () => {
    const invest = groupShell('invest', null, NO_LEDGERS, NOW, INFO);
    expect(invest.meta).toBe('—');
    expect(invest.counts.holdings).toBeUndefined();
    const funds = groupShell('funds', null, NO_LEDGERS, NOW, INFO);
    expect(funds.meta).toBe('—');
    expect(funds.counts.accounts).toBeUndefined();
    expect(funds.counts.liabilities).toBeUndefined();
    // 有 snapshot 但真的沒有持股／帳戶：0 是真的
    expect(groupShell('invest', snap({ stocks: [] }), NO_LEDGERS, NOW, INFO).meta).toBe('0 檔');
    expect(groupShell('funds', snap({}), NO_LEDGERS, NOW, INFO).meta).toBe('0 帳戶 · 0 負債');
  });

  it('資金：總額 = 現金 − 負債，每個帳戶一項', () => {
    const s = snap({
      cash: [
        { id: 'c1', institution: '台新銀行', currency: 'TWD', amount: 268_400, rate: 1, twdValue: 268_400, note: '活存 0021' },
        { id: 'c2', institution: '現金', currency: 'TWD', amount: 31_000, rate: 1, twdValue: 31_000, note: '' },
      ],
      liabilities: [{} as Liability, {} as Liability],
    });
    const shell = groupShell('funds', s, NO_LEDGERS, NOW, INFO);
    // 還款帳還沒讀：筆數不寫（不是 0 筆）；讀到就是總筆數
    expect(shell.counts.repayments).toBeUndefined();
    expect(
      groupShell('funds', s, { ...NO_LEDGERS, repayments: designData.repayments! }, NOW, INFO).counts.repayments,
    ).toBe(String(designData.repayments!.repayments.length));
    expect(shell.total).toBe(461_043);
    expect(shell.meta).toBe('2 帳戶 · 2 負債');
    expect(shell.asides[0]!.items.map((a) => [a.name, a.amount, a.sub, a.cashId, a.ratio])).toEqual([
      ['台新銀行', 'NT$268,400', '53.7%', 'c1', 268_400 / 500_000],
      ['現金', 'NT$31,000', '6.2%', 'c2', 31_000 / 500_000],
    ]);
  });

  it('資金：外幣帳戶按台幣價值計算占比，總現金為零時顯示 0%', () => {
    const usd = { id: 'usd', institution: '美元戶', currency: 'USD', amount: 1_000, rate: 30, twdValue: 30_000, note: '儲蓄' };
    const twd = { id: 'twd', institution: '台幣戶', currency: 'TWD', amount: 70_000, rate: 1, twdValue: 70_000, note: '' };
    const totals = { ...snap({}).totals, cashTwd: 100_000 };
    const s = snap({ cash: [usd, twd], totals });
    expect(groupShell('funds', s, NO_LEDGERS, NOW, INFO).asides[0]!.items[0]).toMatchObject({
      amount: 'USD 1,000.00', sub: '30.0%', ratio: 0.3,
    });
    const zero = snap({ cash: [{ ...usd, twdValue: 0 }], totals: { ...totals, cashTwd: 0 } });
    expect(groupShell('funds', zero, NO_LEDGERS, NOW, INFO).asides[0]!.items[0]).toMatchObject({
      sub: '0.0%', ratio: 0,
    });
  });

  it('總覽：待繳排在沒有日期的待領股利前面；固定收入還沒讀到 → 佔位「—」', () => {
    const card = {
      id: 'l1',
      kind: 'card',
      institution: '信用卡',
      currency: 'TWD',
      balance: 28_457,
      dueDay: 5,
      due: { tracked: true, pending: true, dueDate: '2026-10-05', suggested: 28_457 },
    } as unknown as Liability;
    const shell = groupShell('overview', snap({ liabilities: [card] }), {
      ...NO_LEDGERS,
      rewards: {
        rewards: [{ id: 'r1', ts: 0, stockId: 's', symbol: '2330', name: '台積電', amount: 3_500, note: '' }],
        summary: { count: 1, totalAmount: 3_500 },
      },
    }, NOW, INFO);
    expect(shell.meta).toBe('2026-09-22');
    expect(shell.asides[0]!.items.map((a) => [a.name, a.amount, a.sub, a.tone])).toEqual([
      ['信用卡', 'NT$28,457', '10/05 · 13 天後', 'warn'],
      ['2330 股利', 'NT$3,500', '待領', 'default'],
      ['固定收入', '—', '讀取中…', 'default'],
    ]);
  });

  it('總覽：帳讀取失敗 → 佔位說「讀取失敗」；什麼都沒有 → 「近期沒有待辦」', () => {
    const failed = groupShell('overview', snap({}), { ...NO_LEDGERS, failed: { rewards: true } }, NOW, INFO);
    expect(failed.asides[0]!.items.map((a) => [a.name, a.amount, a.sub])).toEqual([
      ['待領股息', '—', '讀取失敗'],
      ['固定收入', '—', '讀取中…'],
    ]);
    const none = groupShell(
      'overview',
      snap({}),
      {
        ...NO_LEDGERS,
        rewards: { rewards: [], summary: { count: 0, totalAmount: 0 } },
        incomes: { ...designData.incomes!, rules: [] },
      },
      NOW,
      INFO,
    );
    expect(none.asides[0]).toMatchObject({ items: [], empty: '近期沒有待辦' });
    // 還沒有 snapshot：不說「沒有待辦」
    expect(groupShell('overview', null, NO_LEDGERS, NOW, INFO).asides[0]!.empty).toBeUndefined();
  });

  it('投資：交易紀錄與股息的筆數是今年的（跟頁面一樣），股息兩本帳都讀到才數', () => {
    const shell = groupShell('invest', designData.snapshot, DESIGN_LEDGERS, NOW, INFO);
    expect(shell.meta).toBe('7 檔 · 7 筆');
    expect(shell.counts).toMatchObject({ trades: '7', dividends: '4' });
    // 股息那本讀不到：不拿待領的 2 筆冒充
    expect(groupShell('invest', designData.snapshot, { ...DESIGN_LEDGERS, dividends: null }, NOW, INFO).counts.dividends).toBeUndefined();
    // 跨年：去年的紀錄不算今年的
    const jan1 = new Date(2027, 0, 1, 0, 10, 0);
    const next = groupShell('invest', designData.snapshot, DESIGN_LEDGERS, jan1, INFO);
    expect(next.meta).toBe('7 檔 · 0 筆');
    expect(next.counts.trades).toBeUndefined();
    // 待領跟著今年，還是 2 筆
    expect(next.counts.dividends).toBe('2');
  });

  it('沒有 snapshot 時總額是 null', () => {
    expect(groupShell('overview', null, NO_LEDGERS, NOW, INFO).total).toBeNull();
  });

  it('總覽（設計稿資料）：即將發生四筆（信用卡 → 2330／2412 股利 → 薪資）', () => {
    const shell = groupShell('overview', designData.snapshot, DESIGN_LEDGERS, NOW, INFO);
    expect(shell.asides[0]!.items.map((a) => [a.name, a.amount, a.sub, a.tone])).toEqual([
      ['信用卡', 'NT$28,457', '10/05 · 13 天後', 'warn'],
      ['2330 股利', 'NT$3,500', '09/25 · 3 天後', 'default'],
      ['2412 股利', 'NT$4,000', '10/12 · 20 天後', 'default'],
      ['薪資', 'NT$68,000', '10/05 · 固定收入', 'default'],
    ]);
  });

  it('收支（設計稿資料）：本月淨流入、筆數、固定收支列數、本月分類前四', () => {
    const shell = groupShell('flow', designData.snapshot, DESIGN_LEDGERS, NOW, INFO);
    expect(shell.total).toBe(20_220);
    expect(shell.totalSigned).toBe(true);
    expect(shell.meta).toBe('9 月 · 24 筆');
    // 固定收支：薪資、房租、Netflix、健身房 ＋ 學貸（從負債推的還款列）
    expect(shell.counts).toEqual({ ledger: '24', recurring: '5' });
    expect(shell.asides[0]!.title).toBe('本月分類');
    expect(shell.asides[0]!.items.map((a) => [a.name, a.amount, a.sub, a.barColor, a.ratio.toFixed(2)])).toEqual([
      ['居住', 'NT$18,000', '43.6%', 'var(--chart-1)', '1.00'],
      ['生活', 'NT$9,400', '22.8%', 'var(--accent-2)', '0.52'],
      ['餐飲', 'NT$6,100', '14.8%', 'var(--chart-3)', '0.34'],
      ['交通', 'NT$3,280', '7.9%', 'var(--chart-4)', '0.18'],
    ]);
  });

  it('收支：四本帳還沒到齊 → 總額「—」、不講筆數', () => {
    const shell = groupShell('flow', designData.snapshot, { ...DESIGN_LEDGERS, flow: null }, NOW, INFO);
    expect(shell.total).toBeNull();
    expect(shell.meta).toBe('9 月');
    expect(shell.counts.ledger).toBeUndefined();
    expect(shell.asides[0]!.items).toEqual([]);
  });

  it('收支：固定收支的列數要兩種規則都讀到才講', () => {
    const shell = groupShell('flow', designData.snapshot, { ...DESIGN_LEDGERS, recurringExpenses: null }, NOW, INFO);
    expect(shell.counts.recurring).toBeUndefined();
  });
});

describe('mobileHero', () => {
  it('資金：可動用與兩個中性 KPI', () => {
    const hero = mobileHero('funds', snap({}), NOW);
    expect(hero.big).toBe(461_043);
    expect(hero.kpis.map((k) => [k.value, k.caption, k.tone])).toEqual([
      ['NT$500,000', '現金', undefined],
      ['−NT$38,957', '負債', undefined],
    ]);
  });

  it('收支的 eyebrow 帶年月', () => {
    expect(mobileHero('flow', snap({}), NOW).eyebrow).toBe('收支 · 2026 年 9 月');
  });

  it('總覽：第二個 KPI 是淨資產 90 天變化', () => {
    const trend90 = trendSeries(sliceHistory(designData.history.points, 90).points, '90D');
    const hero = mobileHero('overview', snap({}), NOW, { trend90 });
    expect(hero.kpis.map((k) => [k.value, k.caption, k.tone])).toEqual([
      ['+NT$5,580', '今日 +0.40%', 'up'],
      ['+NT$144,643', '90 天 +8.45%', 'up'],
    ]);
  });

  it('總覽：90 天還抓不到 → 那一格留著、寫「—」（hero 不會在資料回來時長高）；以總資產算時講出來', () => {
    expect(mobileHero('overview', snap({}), NOW).kpis.map((k) => [k.value, k.caption])).toEqual([
      ['+NT$5,580', '今日 +0.40%'],
      ['—', '90 天'],
    ]);
    expect(mobileHero('overview', null, NOW).kpis.map((k) => [k.value, k.caption])).toEqual([
      ['—', '今日'],
      ['—', '90 天'],
    ]);
    const hero = mobileHero('overview', snap({}), NOW, { trend90: { delta: -2_000, pct: -1.5, basis: 'total' } });
    expect(hero.kpis[1]).toMatchObject({ value: '−NT$2,000', caption: '90 天 總資產 −1.50%', tone: 'down' });
  });

  it('沒有任何一檔有報價：總覽與投資的「今日」都是「—」，不是後端加總的 0', () => {
    const noQuote = snap({ stocks: [stock('a', '2330', null, null)] });
    noQuote.totals.dayPl = 0;
    noQuote.totals.dayPlPct = 0;
    expect(mobileHero('overview', noQuote, NOW).kpis[0]).toMatchObject({ value: '—', caption: '今日', tone: 'flat' });
    expect(mobileHero('invest', noQuote, NOW).kpis[0]).toMatchObject({ value: '—', caption: '未實現損益', tone: 'flat' });
    // 有報價時照舊
    const quoted = snap({ stocks: [{ ...stock('a', '2330', 4000, 0.68), hasLivePrice: true, unrealized: 23_200, unrealizedPct: 1.69 }] });
    expect(mobileHero('invest', quoted, NOW).kpis[0]).toMatchObject({ value: '+NT$23,200', tone: 'up' });
    // 設定「持股只看 %」：大字放報酬率，任何地方都不帶金額
    const pctOnly = mobileHero('invest', quoted, NOW, { hideHoldingAmounts: true }).kpis[0]!;
    expect(pctOnly).toMatchObject({ value: '+1.69%', caption: '未實現損益', tone: 'up' });
    expect(JSON.stringify(pctOnly)).not.toContain('NT$');
  });

  it('收支：主數字是本月淨流入，KPI 收入／支出', () => {
    const hero = mobileHero('flow', snap({}), NOW, { flow: DESIGN_FLOW });
    expect(hero.big).toBe(20_220);
    expect(hero.bigSigned).toBe(true);
    expect(hero.kpis.map((k) => [k.value, k.caption])).toEqual([
      ['NT$68,000', '收入'],
      ['NT$41,280', '支出'],
    ]);
    // 帳還沒到齊：主數字「—」，兩個 KPI 的格子照樣在
    const pending = mobileHero('flow', snap({}), NOW, { flow: null });
    expect(pending.big).toBeNull();
    expect(pending.kpis.map((k) => [k.value, k.caption])).toEqual([
      ['—', '收入'],
      ['—', '支出'],
    ]);
  });

  it('收支：跟著流水翻到的月份（eyebrow 與合計都是那個月）', () => {
    const hero = mobileHero('flow', snap({}), NOW, { flow: DESIGN_FLOW, flowMonth: '2026-08' });
    const aug = monthFlow(DESIGN_FLOW, '2026-08');
    expect(hero.eyebrow).toBe('收支 · 2026 年 8 月');
    expect(hero.big).toBe(aug.net);
    expect(hero.kpis.map((k) => k.value)).toEqual(['NT$68,000', 'NT$44,420']);
    expect(aug.net).not.toBe(20_220);
  });

  it('投資、資金：還沒有 snapshot 時 KPI 的格子照樣在', () => {
    expect(mobileHero('invest', null, NOW).kpis.map((k) => [k.value, k.caption])).toEqual([
      ['—', '未實現損益'],
    ]);
    expect(mobileHero('funds', null, NOW).kpis.map((k) => [k.value, k.caption])).toEqual([
      ['—', '現金'],
      ['—', '負債'],
    ]);
  });
});
