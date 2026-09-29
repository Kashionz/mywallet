import { describe, expect, it } from 'vitest';
import {
  CASH_DIVIDEND,
  dividendFacts,
  dividendView,
  dividendYears,
  noteDate,
  parsePerShare,
  pendingRow,
  perShareText,
  receivedRow,
} from '../dividends';
import type { Dividend, DividendReward } from '../../types';

const div = (over: Partial<Dividend>): Dividend => ({
  id: 'd',
  ts: 0,
  date: '2026-08-05',
  stockId: 's',
  symbol: '2882',
  name: '國泰金',
  cashId: 'c',
  cashInstitution: '國泰世華',
  amount: 2_600,
  note: '',
  ...over,
});

const reward = (over: Partial<DividendReward>): DividendReward => ({
  id: 'r',
  ts: 0,
  stockId: 's',
  symbol: '2330',
  name: '台積電',
  amount: 3_500,
  note: '',
  ...over,
});

describe('備註', () => {
  it('每股 × 股數：寫法對、乘起來等於金額才算', () => {
    expect(parsePerShare('現金股利 每股 7.00 × 500 股，預計 2026-09-25 發放', 3_500)).toEqual({ perShare: 7, shares: 500 });
    expect(parsePerShare('每股1.3x2,000', 2_600)).toEqual({ perShare: 1.3, shares: 2000 });
    expect(parsePerShare('每股 3 元 * 800 股', 2_400)).toEqual({ perShare: 3, shares: 800 });
    // 金額對不上：不猜
    expect(parsePerShare('每股 7.00 × 500 股', 3_600)).toBeNull();
    expect(parsePerShare('除權息', 3_500)).toBeNull();
    expect(parsePerShare('', 3_500)).toBeNull();
  });

  it('備註裡的日期', () => {
    expect(noteDate('預計 2026-09-25 發放')).toBe('2026-09-25');
    expect(noteDate('2026/10/2 入帳')).toBe('2026-10-02');
    expect(noteDate('2026-13-01')).toBeNull();
    expect(noteDate('下個月')).toBeNull();
  });

  it('每股兩位小數；沒有「—」', () => {
    expect(perShareText(7)).toBe('NT$7.00');
    expect(perShareText(1.3)).toBe('NT$1.30');
    expect(perShareText(0.4523)).toBe('NT$0.4523');
    expect(perShareText(null)).toBe('—');
  });
});

describe('列', () => {
  it('已領：日期是入帳日、種類一律現金股利', () => {
    const r = receivedRow(div({ note: '現金股利 每股 1.30 × 2,000 股' }));
    expect(r).toMatchObject({ status: 'received', kind: CASH_DIVIDEND, perShare: 1.3, shares: 2000, date: '2026-08-05' });
  });

  it('待領：日期只從備註來，沒有就是 null（登記時間不是發放日）', () => {
    expect(pendingRow(reward({ note: '預計 2026-09-25 發放' })).date).toBe('2026-09-25');
    expect(pendingRow(reward({ ts: 1_790_000_000 })).date).toBeNull();
  });
});

describe('dividendView', () => {
  const dividends = [
    div({ id: 'd1', date: '2026-08-05', amount: 2_600 }),
    div({ id: 'd2', date: '2026-07-18', amount: 2_400, symbol: '0050' }),
    div({ id: 'd3', date: '2025-07-20', amount: 1_000, symbol: '0056' }),
  ];
  const rewards = [
    reward({ id: 'r0', ts: 30, amount: 100, note: '' }),
    reward({ id: 'r1', ts: 20, amount: 3_500, note: '預計 2026-09-25 發放' }),
    reward({ id: 'r2', ts: 10, amount: 4_000, note: '預計 2026-10-12 發放', symbol: '2412' }),
  ];

  it('今年：待領在上（發放日近到遠，沒寫日期的最後）、今年入帳在下（新到舊）', () => {
    const v = dividendView(dividends, rewards, '2026', '2026');
    expect(v.rows.map((r) => r.id)).toEqual(['r1', 'r2', 'r0', 'd1', 'd2']);
    expect(v).toMatchObject({ received: 5_000, receivedCount: 2, pending: 7_600, pendingCount: 3, total: 12_600 });
  });

  it('過去的年份：只有那一年入帳的，沒有待領', () => {
    const v = dividendView(dividends, rewards, '2025', '2026');
    expect(v.rows.map((r) => r.id)).toEqual(['d3']);
    expect(v).toMatchObject({ pending: 0, pendingCount: 0, total: 1_000 });
  });

  it('還沒讀到的那本帳是 null，不是 0：合計與缺的那邊都是 null，讀到的照列', () => {
    const noRewards = dividendView(dividends, null, '2026', '2026');
    expect(noRewards.rows.map((r) => r.id)).toEqual(['d1', 'd2']);
    expect(noRewards).toMatchObject({ received: 5_000, pending: null, pendingCount: null, total: null, complete: false });

    const noDividends = dividendView(null, rewards, '2026', '2026');
    expect(noDividends).toMatchObject({ received: null, receivedCount: null, pending: 7_600, total: null, complete: false });

    expect(dividendView(null, null, '2026', '2026')).toMatchObject({ rows: [], total: null, complete: false });
    // 過去的年份用不到待領：待領那本沒讀到也算完整
    expect(dividendView(dividends, null, '2025', '2026')).toMatchObject({ total: 1_000, complete: true });
    expect(dividendView(dividends, rewards, '2026', '2026').complete).toBe(true);
  });

  it('年份清單', () => {
    expect(dividendYears(dividends, '2026')).toEqual(['2026', '2025']);
  });
});

describe('dividendFacts', () => {
  it('已領：入帳日與帳戶；待領：預計發放與登記日', () => {
    expect(dividendFacts(receivedRow(div({ note: 'x' }))).map((f) => [f.label, f.value])).toEqual([
      ['入帳日', '2026-08-05'],
      ['入帳帳戶', '國泰世華'],
      ['備註', 'x'],
    ]);
    const p = dividendFacts(pendingRow(reward({ ts: 0 })));
    expect(p.map((f) => [f.label, f.value])).toEqual([
      ['預計發放', '備註未寫'],
      ['登記', '—'],
    ]);
  });
});
