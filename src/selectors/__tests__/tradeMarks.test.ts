import { describe, expect, it } from 'vitest';
import type { Trade } from '../../types';
import { markDate, markText, monthDayShort, tradeLine, tradeMarks } from '../tradeMarks';

const t = (over: Partial<Trade>): Trade => ({
  id: over.id ?? `${over.date}-${over.side}-${over.symbol}`,
  ts: 0,
  date: '2026-09-12',
  side: 'buy',
  symbol: '2330',
  name: '台積電',
  shares: 1000,
  price: 1150,
  amount: 1_150_000,
  fee: 1639,
  tax: 0,
  net: 1_151_639,
  broker: '',
  note: '',
  stockId: 's',
  lotId: 'l',
  costBasis: null,
  realized: null,
  ...over,
});

const DATES = ['2026-09-08', '2026-09-09', '2026-09-10', '2026-09-11', '2026-09-12', '2026-09-15'];

describe('tradeMarks：區間內有交易的日子', () => {
  it('交易紀錄還沒讀到（null）或沒有交易 → 不標', () => {
    expect(tradeMarks(DATES, null)).toEqual([]);
    expect(tradeMarks(DATES, [])).toEqual([]);
    expect(tradeMarks([], [t({})])).toEqual([]);
  });

  it('同一天多筆併成一個標記，記筆數與買賣別', () => {
    const marks = tradeMarks(DATES, [
      t({ date: '2026-09-12', side: 'buy' }),
      t({ date: '2026-09-12', side: 'sell', symbol: '0050', name: '元大台灣50' }),
      t({ date: '2026-09-09', side: 'sell' }),
    ]);
    expect(marks.map((m) => [m.index, m.count, m.side])).toEqual([
      [1, 1, 'sell'],
      [4, 2, 'mixed'],
    ]);
    expect(marks[1]).toMatchObject({ buys: 1, sells: 1, from: '2026-09-12', to: '2026-09-12' });
  });

  it('區間外的交易不標；落在沒有紀錄的日子（週末）標在下一個有紀錄的日子', () => {
    const marks = tradeMarks(DATES, [
      t({ date: '2026-09-01' }),
      t({ date: '2026-09-13' }),
      t({ date: '2026-09-16' }),
    ]);
    expect(marks.map((m) => [m.index, m.from])).toEqual([[5, '2026-09-13']]);
  });

  it('同一天依記錄時間排序', () => {
    const [m] = tradeMarks(DATES, [t({ id: 'b', ts: 20 }), t({ id: 'a', ts: 10 })]);
    expect(m!.trades.map((x) => x.id)).toEqual(['a', 'b']);
  });

  it('標記太多：相鄰的日子併成一群，總筆數不變、標記數不超過上限', () => {
    const dates = Array.from({ length: 200 }, (_, i) => `2026-${String(1 + Math.floor(i / 28)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`);
    const trades = dates.map((date, i) => t({ id: String(i), date, side: i % 3 === 0 ? 'sell' : 'buy' }));
    const marks = tradeMarks(dates, trades, 40);
    expect(marks.length).toBeLessThanOrEqual(40);
    expect(marks.reduce((s, m) => s + m.count, 0)).toBe(200);
    // 每群的索引落在自己涵蓋的範圍內、而且遞增
    expect(marks.every((m, i) => i === 0 || m.index > marks[i - 1]!.index)).toBe(true);
    expect(marks[0]!.from).not.toBe(marks[0]!.to);
  });
});

describe('標記的文字（用詞是「記錄」，不是下單）', () => {
  it('9/12 這種短日期', () => {
    expect(monthDayShort('2026-09-12')).toBe('9/12');
    expect(monthDayShort('2026-12-07')).toBe('12/7');
    expect(monthDayShort('bad')).toBe('bad');
  });

  it('單筆：「9/12 記錄買進 2330 台積電 1,000 股」', () => {
    const [m] = tradeMarks(DATES, [t({})]);
    const text = markText(m!);
    expect(text.title).toBe('9/12 記錄買進 2330 台積電 1,000 股');
    expect(text.rows).toEqual([]);
    expect(text.speech).toBe(text.title);
  });

  it('持股只看 %：不寫股數', () => {
    expect(tradeLine(t({ side: 'sell' }), true)).toBe('賣出 2330 台積電');
  });

  it('零股、美股小數股照寫', () => {
    expect(tradeLine(t({ shares: 0.5, symbol: 'AAPL', name: 'Apple' }))).toBe('買進 AAPL Apple 0.5 股');
  });

  it('多筆：標題寫筆數（買賣都有時拆開），明細最多三列，其餘「另 N 筆」', () => {
    const trades = [1, 2, 3, 4].map((i) => t({ id: String(i), ts: i, side: i === 4 ? 'sell' : 'buy', shares: i * 100 }));
    const [m] = tradeMarks(DATES, trades);
    const text = markText(m!);
    expect(text.title).toBe('9/12 記錄 4 筆交易（買 3 · 賣 1）');
    expect(text.rows).toEqual(['買進 2330 台積電 100 股', '買進 2330 台積電 200 股', '買進 2330 台積電 300 股']);
    expect(text.more).toBe(1);
    expect(text.speech).toContain('，另 1 筆');
  });

  it('併群的標記：日期寫範圍，每列帶自己的日期', () => {
    const dates = Array.from({ length: 10 }, (_, i) => `2026-09-${String(i + 1).padStart(2, '0')}`);
    const marks = tradeMarks(dates, [t({ id: 'a', date: '2026-09-01' }), t({ id: 'b', date: '2026-09-02' })], 1);
    expect(marks).toHaveLength(1);
    expect(markDate(marks[0]!)).toBe('9/1–9/2');
    expect(markText(marks[0]!).rows).toEqual(['9/1 買進 2330 台積電 1,000 股', '9/2 買進 2330 台積電 1,000 股']);
  });
});
