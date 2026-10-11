import { describe, expect, it } from 'vitest';
import { designData } from '../../../e2e/fixtures/design-data';
import {
  categoryColor,
  categoryShares,
  filterFlow,
  flowReady,
  flowRows,
  monthFlow,
  monthOverMonth,
  toTwd,
  type FlowLedgers,
} from '../cashflow';
import type { Expense, ExpenseOccurrence, IncomeOccurrence, Repayment } from '../../types';

const design: FlowLedgers = {
  expenses: designData.expenses,
  incomes: designData.incomes,
  recurringExpenses: designData.recurringExpenses,
  repayments: designData.repayments,
};
const RATES = designData.snapshot.fx.rates;

const expense = (p: Partial<Expense>): Expense => ({
  id: 'e',
  ts: 0,
  date: '2026-09-01',
  title: '午餐',
  category: '餐飲',
  merchant: '',
  currency: 'TWD',
  amount: 100,
  note: '',
  ...p,
});

const income = (p: Partial<IncomeOccurrence>): IncomeOccurrence => ({
  id: 'i',
  ts: 0,
  recurringIncomeId: 'rin',
  period: '2026-09',
  status: 'received',
  receivedDate: '2026-09-05',
  amount: 1000,
  sourceName: '薪資',
  category: '薪資',
  currency: 'TWD',
  note: '',
  ...p,
});

const occurrence = (p: Partial<ExpenseOccurrence>): ExpenseOccurrence => ({
  id: 'o',
  ts: 0,
  recurringExpenseId: 'rex',
  period: '2026-09',
  status: 'paid',
  paidDate: '2026-09-01',
  amount: 500,
  itemName: '房租',
  category: '居住',
  merchant: '房東',
  currency: 'TWD',
  note: '',
  ...p,
});

const repayment = (p: Partial<Repayment>): Repayment => ({
  id: 'r',
  ts: 0,
  date: '2026-09-10',
  liabilityId: 'lia',
  liabilityName: '學貸',
  cashId: 'c',
  cashInstitution: '台新銀行',
  currency: 'TWD',
  amount: 1500,
  interest: 15,
  principal: 1485,
  note: '',
  ...p,
});

const books = (p: {
  expenses?: Expense[];
  incomes?: IncomeOccurrence[];
  occurrences?: ExpenseOccurrence[];
  repayments?: Repayment[];
}): FlowLedgers =>
  ({
    expenses: { expenses: p.expenses ?? [] },
    incomes: { occurrences: p.incomes ?? [] },
    recurringExpenses: { occurrences: p.occurrences ?? [] },
    repayments: { repayments: p.repayments ?? [] },
  }) as unknown as FlowLedgers;

describe('設計稿資料集（README 畫面 5／12）', () => {
  const rows = flowRows(design, RATES);

  it('9 月：收入 68,000、支出 41,280、還款 6,500、淨流入 +20,220、24 筆', () => {
    expect(monthFlow(rows, '2026-09')).toEqual({
      income: 68_000,
      expense: 41_280,
      repayment: 6_500,
      net: 20_220,
      count: 24,
      skipped: 0,
    });
  });

  it('分類佔比：六個分類、大到小，佔比對得上設計稿', () => {
    const shares = categoryShares(rows, '2026-09');
    expect(shares.map((c) => [c.category, c.amount, (c.share * 100).toFixed(1)])).toEqual([
      ['居住', 18_000, '43.6'],
      ['生活', 9_400, '22.8'],
      ['餐飲', 6_100, '14.8'],
      ['交通', 3_280, '7.9'],
      ['其他', 2_600, '6.3'],
      ['訂閱', 1_900, '4.6'],
    ]);
    expect(shares.reduce((a, c) => a + c.share, 0)).toBeCloseTo(1, 10);
  });

  it('相較 8 月 −3,140', () => {
    expect(monthOverMonth(rows, '2026-09')).toBe(-3_140);
  });

  it('新的在上面，房租是固定支出那一筆（不是單筆消費）', () => {
    expect(rows[0]!.date).toBe('2026-09-21');
    const rent = rows.find((r) => r.title === '房租' && r.date.startsWith('2026-09'))!;
    expect(rent).toMatchObject({ kind: 'expense', status: 'paid', counterparty: '房東', amount: -18_000, twd: -18_000 });
    expect(rent.expenseOccurrence).toBeDefined();
    expect(rent.expense).toBeUndefined();
  });

  it('還款：分類「還款」、對象是負債名稱、帳戶是扣款帳戶', () => {
    const rep = rows.find((r) => r.kind === 'repayment' && r.date === '2026-09-10')!;
    expect(rep).toMatchObject({
      title: '學貸還款',
      category: '還款',
      counterparty: '學貸',
      account: '台新銀行',
      amount: -1_500,
      status: 'recorded',
    });
    expect(rep.repayment?.liabilityName).toBe('學貸');
  });

  it('篩選：收入只有薪資，支出含消費、固定支出與還款', () => {
    const sep = rows.filter((r) => r.date.startsWith('2026-09'));
    expect(filterFlow(sep, 'in').map((r) => r.title)).toEqual(['薪資']);
    expect(filterFlow(sep, 'out')).toHaveLength(23);
    expect(filterFlow(sep, 'all')).toHaveLength(24);
  });
});

describe('flowRows', () => {
  it('略過的那一期仍是一列：金額 null、台幣 0、日期用該期 1 號', () => {
    const rows = flowRows(
      books({
        incomes: [income({ id: 's', status: 'skipped', receivedDate: '', amount: 0, period: '2026-08' })],
        occurrences: [occurrence({ id: 'x', status: 'skipped', paidDate: '', amount: 0, period: '2026-08' })],
      }),
      {},
    );
    expect(rows.map((r) => [r.kind, r.date, r.amount, r.twd, r.status])).toEqual([
      ['income', '2026-08-01', null, 0, 'skipped'],
      ['expense', '2026-08-01', null, 0, 'skipped'],
    ]);
  });

  it('外幣：amount 留原幣，twd 用 snapshot 匯率；查不到匯率 1:1', () => {
    const rows = flowRows(
      books({
        expenses: [
          expense({ id: 'usd', currency: 'USD', amount: 10, ts: 2 }),
          expense({ id: 'xyz', currency: 'XYZ', amount: 7, ts: 1 }),
        ],
        incomes: [income({ currency: 'JPY', amount: 1000, receivedDate: '2026-08-31' })],
      }),
      { TWD: 1, USD: 30, JPY: 0.2 },
    );
    expect(rows.map((r) => [r.currency, r.amount, r.twd])).toEqual([
      ['USD', -10, -300],
      ['XYZ', -7, -7],
      ['JPY', 1000, 200],
    ]);
  });

  it('同一天依記錄時間新到舊', () => {
    const rows = flowRows(
      books({
        expenses: [expense({ id: 'a', ts: 1 }), expense({ id: 'b', ts: 3 })],
        repayments: [repayment({ id: 'c', date: '2026-09-01', ts: 2 })],
      }),
      {},
    );
    expect(rows.map((r) => r.key)).toEqual(['expense-b', 'repayment-c', 'expense-a']);
  });

  it('flowReady：四本帳都回來才算數', () => {
    expect(flowReady(design)).toBe(true);
    expect(flowReady({ ...design, repayments: null })).toBe(false);
  });
});

describe('monthFlow', () => {
  it('略過的期別算進筆數、不算進合計', () => {
    const rows = flowRows(
      books({
        incomes: [
          income({ id: 'a', amount: 1000 }),
          income({ id: 'b', status: 'skipped', receivedDate: '', amount: 0 }),
        ],
        expenses: [expense({ amount: 300 })],
        repayments: [repayment({ amount: 200 })],
      }),
      {},
    );
    expect(monthFlow(rows, '2026-09')).toEqual({
      income: 1000,
      expense: 300,
      repayment: 200,
      net: 500,
      count: 4,
      skipped: 1,
    });
  });

  it('月份比對的是 YYYY-MM- 前綴，不會把 2026-1 當成 2026-10', () => {
    const rows = flowRows(books({ expenses: [expense({ date: '2026-10-02' })] }), {});
    expect(monthFlow(rows, '2026-1').count).toBe(0);
    expect(monthFlow(rows, '2026-10').count).toBe(1);
  });
});

describe('categoryShares', () => {
  it('只算支出：還款與收入不進分類；空分類歸「未分類」', () => {
    const rows = flowRows(
      books({
        expenses: [expense({ category: '', amount: 100 }), expense({ id: 'b', category: '餐飲', amount: 300 })],
        occurrences: [occurrence({ amount: 600 }), occurrence({ id: 's', status: 'skipped', amount: 0 })],
        incomes: [income({})],
        repayments: [repayment({})],
      }),
      {},
    );
    expect(categoryShares(rows, '2026-09')).toEqual([
      { category: '居住', amount: 600, share: 0.6 },
      { category: '餐飲', amount: 300, share: 0.3 },
      { category: '未分類', amount: 100, share: 0.1 },
    ]);
  });

  it('沒有支出就是空陣列', () => {
    expect(categoryShares([], '2026-09')).toEqual([]);
  });

  it('單筆收入（賣掉東西）進收入合計，不進支出與分類佔比', () => {
    const rows = flowRows(
      books({
        expenses: [
          expense({ id: 'sale', title: '舊筆電', kind: 'income', amount: 8000, category: '物品出售' }),
          expense({ id: 'lunch', amount: 100 }),
        ],
      }),
      {},
    );
    expect(rows.find((r) => r.title === '舊筆電')).toMatchObject({
      kind: 'income',
      amount: 8000,
      twd: 8000,
      status: 'recorded',
      category: '物品出售',
    });
    expect(monthFlow(rows, '2026-09')).toMatchObject({ income: 8000, expense: 100, net: 7900 });
    expect(categoryShares(rows, '2026-09').map((c) => c.category)).toEqual(['餐飲']);
    expect(filterFlow(rows, 'in').map((r) => r.title)).toEqual(['舊筆電']);
    expect(filterFlow(rows, 'out').map((r) => r.title)).toEqual(['午餐']);
  });
});

describe('monthOverMonth', () => {
  it('上個月一筆都沒有 → null（不是拿 0 去比）', () => {
    const rows = flowRows(books({ expenses: [expense({ amount: 500 })] }), {});
    expect(monthOverMonth(rows, '2026-09')).toBeNull();
  });

  it('上個月只有收入也算有資料：支出差額照算', () => {
    const rows = flowRows(
      books({ expenses: [expense({ amount: 500 })], incomes: [income({ receivedDate: '2026-08-05' })] }),
      {},
    );
    expect(monthOverMonth(rows, '2026-09')).toBe(500);
  });

  it('跨年', () => {
    const rows = flowRows(
      books({
        expenses: [expense({ id: 'a', date: '2026-01-03', amount: 100 }), expense({ id: 'b', date: '2025-12-30', amount: 400 })],
      }),
      {},
    );
    expect(monthOverMonth(rows, '2026-01')).toBe(-300);
  });
});

describe('filterFlow', () => {
  it('依種類而不是正負號：略過的收入仍在「收入」', () => {
    const rows = flowRows(
      books({
        incomes: [income({ status: 'skipped', receivedDate: '', amount: 0 })],
        repayments: [repayment({})],
      }),
      {},
    );
    expect(filterFlow(rows, 'in').map((r) => r.status)).toEqual(['skipped']);
    expect(filterFlow(rows, 'out').map((r) => r.kind)).toEqual(['repayment']);
  });
});

describe('小工具', () => {
  it('toTwd', () => {
    expect(toTwd(100, 'TWD', {})).toBe(100);
    expect(toTwd(100, '', { USD: 30 })).toBe(100);
    expect(toTwd(-2, 'usd', { USD: 30 })).toBe(-60);
    expect(toTwd(5, 'USD', null)).toBe(5);
  });

  it('分類色：照設計稿 chart-1、次色、chart-3、chart-4、chart-7、chart-5', () => {
    expect([0, 1, 2, 3, 4, 5].map(categoryColor)).toEqual([
      'var(--chart-1)',
      'var(--accent-2)',
      'var(--chart-3)',
      'var(--chart-4)',
      'var(--chart-7)',
      'var(--chart-5)',
    ]);
    expect(categoryColor(8)).toBe('var(--chart-1)');
  });
});
