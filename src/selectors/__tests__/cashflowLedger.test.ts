import { describe, expect, it } from 'vitest';
import { designData } from '../../../e2e/fixtures/design-data';
import {
  ccySigned,
  filterCategory,
  filterFlow,
  flowAmountText,
  flowRows,
  monthBounds,
  monthLabel,
  monthRows,
  searchFlow,
  type FlowLedgers,
  type FlowRow,
} from '../cashflow';

const design: FlowLedgers = {
  expenses: designData.expenses,
  incomes: designData.incomes,
  recurringExpenses: designData.recurringExpenses,
  repayments: designData.repayments,
};
const rows = flowRows(design, designData.snapshot.fx.rates);

const row = (p: Partial<FlowRow>): FlowRow => ({
  key: 'k',
  kind: 'expense',
  date: '2026-09-01',
  ts: 0,
  title: '午餐',
  category: '餐飲',
  counterparty: '',
  account: '',
  note: '',
  currency: 'TWD',
  amount: -100,
  twd: -100,
  status: 'recorded',
  ...p,
});

describe('monthRows', () => {
  it('設計稿 9 月 24 筆、8 月另外算；月份比對的是 YYYY-MM- 前綴', () => {
    expect(monthRows(rows, '2026-09')).toHaveLength(24);
    expect(monthRows(rows, '2026-08').every((r) => r.date.startsWith('2026-08-'))).toBe(true);
    expect(monthRows([row({ date: '2026-10-01' })], '2026-1')).toEqual([]);
  });
});

describe('searchFlow', () => {
  const sep = monthRows(rows, '2026-09');

  it('比對項目、分類、對象、扣款帳戶、備註；不分大小寫；空白 = 全部', () => {
    expect(searchFlow(sep, '')).toHaveLength(24);
    expect(searchFlow(sep, '  ')).toHaveLength(24);
    expect(searchFlow(sep, 'netflix').map((r) => r.title)).toEqual(['Netflix']);
    // 對象（商家）
    expect(searchFlow(sep, '全聯福利').map((r) => r.title)).toEqual(['全聯']);
    // 分類
    expect(searchFlow(sep, '居住').map((r) => r.title)).toEqual(['房租']);
    // 還款的扣款帳戶
    expect(searchFlow(sep, '台新銀行').every((r) => r.kind === 'repayment')).toBe(true);
    // 備註（消費把付款帳戶記在備註）
    expect(searchFlow(sep, '悠遊卡').map((r) => r.title)).toEqual(['捷運']);
  });

  it('略過的那一期搜「略過」找得到（舊版流水頁可以）', () => {
    const skipped = row({ key: 's', title: '薪資', kind: 'income', amount: null, twd: 0, status: 'skipped' });
    expect(searchFlow([row({}), skipped], '略過')).toEqual([skipped]);
  });
});

describe('filterCategory', () => {
  it('只留支出；空分類算「未分類」；null 不篩', () => {
    const list = [
      row({ key: 'a', category: '其他' }),
      row({ key: 'b', kind: 'income', category: '其他', amount: 10, twd: 10 }),
      row({ key: 'c', category: '  ' }),
      row({ key: 'd', kind: 'repayment', category: '還款' }),
    ];
    expect(filterCategory(list, '其他').map((r) => r.key)).toEqual(['a']);
    expect(filterCategory(list, '未分類').map((r) => r.key)).toEqual(['c']);
    expect(filterCategory(list, '還款')).toEqual([]);
    expect(filterCategory(list, null)).toHaveLength(4);
  });

  it('設計稿：9 月餐飲 6 筆，合計對得上分類佔比的 6,100', () => {
    const food = filterCategory(monthRows(rows, '2026-09'), '餐飲');
    expect(food).toHaveLength(6);
    expect(food.reduce((a, r) => a - r.twd, 0)).toBe(6_100);
  });

  it('跟收支篩選疊加：選了分類又切到「收入」就是空的', () => {
    expect(filterCategory(filterFlow(monthRows(rows, '2026-09'), 'in'), '餐飲')).toEqual([]);
  });
});

describe('monthBounds', () => {
  it('最早有紀錄的月 ～ 本月', () => {
    expect(monthBounds(rows, '2026-09')).toEqual({ min: '2026-07', max: '2026-09' });
  });

  it('有記到未來的月份時，往後可以翻到那個月', () => {
    expect(monthBounds([row({ date: '2026-11-02' })], '2026-09')).toEqual({ min: '2026-09', max: '2026-11' });
  });

  it('沒有紀錄：兩端都是本月；日期格式不對的列不算', () => {
    expect(monthBounds([], '2026-09')).toEqual({ min: '2026-09', max: '2026-09' });
    expect(monthBounds([row({ date: 'bad' })], '2026-09')).toEqual({ min: '2026-09', max: '2026-09' });
  });
});

describe('金額與月份文字', () => {
  it('monthLabel', () => {
    expect(monthLabel('2026-09')).toBe('9 月');
    expect(monthLabel('2026-09', true)).toBe('2026 年 9 月');
    expect(monthLabel('2025-12', true)).toBe('2025 年 12 月');
    // 相對於「本月」：同一年不帶年、翻到去年才帶
    expect(monthLabel('2026-07', '2026-09')).toBe('7 月');
    expect(monthLabel('2025-12', '2026-09')).toBe('2025 年 12 月');
  });

  it('ccySigned：台幣整數帶 U+2212；外幣兩位小數加幣別', () => {
    expect(ccySigned(-18_000, 'TWD')).toBe('−NT$18,000');
    expect(ccySigned(68_000, 'TWD')).toBe('+NT$68,000');
    expect(ccySigned(-12.5, 'usd')).toBe('USD −12.50');
    expect(ccySigned(3000, 'JPY')).toBe('JPY +3,000.00');
    expect(ccySigned(0, 'USD')).toBe('USD 0.00');
    expect(ccySigned(-5, '')).toBe('−NT$5');
  });

  it('flowAmountText：略過的那一期寫「略過」，不是 0', () => {
    expect(flowAmountText(row({ amount: null, twd: 0, status: 'skipped' }))).toBe('略過');
    expect(flowAmountText(row({ amount: -1_240 }))).toBe('−NT$1,240');
    expect(flowAmountText(row({ kind: 'income', amount: 68_000, twd: 68_000 }))).toBe('+NT$68,000');
  });
});
