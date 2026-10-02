import { describe, expect, it } from 'vitest';
import { designData, DESIGN_TODAY } from '../../../e2e/fixtures/design-data';
import {
  cycleLabel,
  dueRows,
  dueStateLabel,
  fixedCounts,
  fixedRows,
  type FixedLedgers,
} from '../recurring';
import type {
  IncomesResponse,
  RecurringExpense,
  RecurringExpensesResponse,
  RecurringIncome,
  Snapshot,
} from '../../types';

const incomes = designData.incomes!;
const recurring = designData.recurringExpenses!;
const snap = designData.snapshot;
const design: FixedLedgers = { incomes, recurringExpenses: recurring };

const income = (p: Partial<RecurringIncome>): RecurringIncome => ({
  id: 'rin-x',
  ts: 0,
  name: '租金收入',
  category: '租金',
  currency: 'TWD',
  expectedAmount: 12_000,
  dayOfMonth: 10,
  startMonth: '2026-01',
  endMonth: '',
  active: true,
  note: '',
  ...p,
});

const expense = (p: Partial<RecurringExpense>): RecurringExpense => ({
  id: 'rex-x',
  ts: 0,
  name: '保險',
  category: '其他',
  merchant: '',
  currency: 'TWD',
  expectedAmount: 2_000,
  dayOfMonth: 25,
  startMonth: '2026-01',
  endMonth: '',
  active: true,
  note: '',
  ...p,
});

describe('fixedRows：設計稿畫面 13', () => {
  const rows = fixedRows(design, snap, DESIGN_TODAY);

  it('順序：啟用中（收入先、再依每月幾號）→ 停用；學貸是從負債推出來的還款列', () => {
    expect(rows.map((r) => [r.name, r.kind, r.status])).toEqual([
      ['薪資', 'income', 'on'],
      ['房租', 'expense', 'on'],
      ['學貸', 'repayment', 'on'],
      ['Netflix', 'expense', 'on'],
      ['健身房', 'expense', 'off'],
    ]);
  });

  it('金額帶號、週期、下次（停用的沒有下次）', () => {
    expect(rows.map((r) => [r.amount, cycleLabel(r.dayOfMonth), r.next])).toEqual([
      [68_000, '每月 5 日', '2026-10-05'],
      [-18_000, '每月 1 日', '2026-10-01'],
      [-1_500, '每月 10 日', '2026-10-10'],
      [-390, '每月 20 日', '2026-10-20'],
      [-899, '每月 15 日', null],
    ]);
    expect(rows.every((r) => r.nextState === null || r.nextState === 'upcoming')).toBe(true);
  });

  it('來源物件：規則列帶規則、還款列帶負債', () => {
    expect(rows[0]!.income?.id).toBe(incomes.rules[0]!.id);
    expect(rows[1]!.expense?.name).toBe('房租');
    expect(rows[2]!.liability?.institution).toBe('學貸');
  });

  it('筆數：啟用中 4 條 · 停用 1 條', () => {
    expect(fixedCounts(rows)).toEqual({ on: 4, off: 1 });
  });
});

describe('fixedRows：狀態', () => {
  const books = (i: RecurringIncome[], e: RecurringExpense[]): FixedLedgers => ({
    incomes: { rules: i, occurrences: [] },
    recurringExpenses: { rules: e, occurrences: [] },
  });

  it('資料上啟用、但已過結束月份 → ended（不算啟用、沒有下次）', () => {
    const [r] = fixedRows(books([], [expense({ endMonth: '2026-08' })]), null, '2026-09-22');
    expect(r).toMatchObject({ status: 'ended', next: null });
    expect(fixedCounts([r!])).toEqual({ on: 0, off: 1 });
  });

  it('結束月份就是這個月：還是啟用中', () => {
    const [r] = fixedRows(books([], [expense({ endMonth: '2026-09', startMonth: '2026-09' })]), null, '2026-09-22');
    expect(r).toMatchObject({ status: 'on', next: '2026-09-25', nextState: 'upcoming' });
  });

  it('這一期過了還沒確認：下次是那一天、標逾期', () => {
    const [r] = fixedRows(books([income({ startMonth: '2026-09' })], []), null, '2026-09-22');
    expect(r).toMatchObject({ next: '2026-09-10', nextState: 'overdue' });
  });

  it('同一段裡收入排在支出前面，同一天依名稱', () => {
    const rows = fixedRows(
      books(
        [income({ id: 'a', name: '年金', dayOfMonth: 28 })],
        [expense({ id: 'b', name: 'Bus', dayOfMonth: 3 }), expense({ id: 'c', name: 'App', dayOfMonth: 3 })],
      ),
      null,
      '2026-09-01',
    );
    expect(rows.map((r) => r.name)).toEqual(['年金', 'App', 'Bus']);
  });

  it('外幣規則：金額留原幣', () => {
    const [r] = fixedRows(books([income({ currency: 'USD', expectedAmount: 500 })], []), null, '2026-09-01');
    expect(r).toMatchObject({ amount: 500, currency: 'USD' });
  });

  it('還沒載入：只剩負債推出來的還款列', () => {
    const rows = fixedRows({ incomes: null, recurringExpenses: undefined }, snap as Snapshot, DESIGN_TODAY);
    expect(rows.map((r) => r.kind)).toEqual(['repayment']);
  });
});

describe('dueRows', () => {
  it('待繳學貸沿用後端建議金額；已繳、未到期、不追蹤與已還清不提示', () => {
    const loan = snap.liabilities.find((l) => l.kind === 'loan')!;
    const pending = { ...loan, balance: 800, due: {
      tracked: true, pending: true, dueDate: '2026-09-10', nextDueDate: '2026-09-10', suggested: 800,
    } };
    const books = { incomes, recurringExpenses: recurring };
    expect(dueRows(books, { ...snap, liabilities: [pending] }, DESIGN_TODAY)).toEqual([
      expect.objectContaining({ kind: 'repayment', amount: -800, period: '2026-09', liability: pending }),
    ]);
    for (const liability of [
      { ...pending, due: { ...pending.due, pending: false } },
      { ...pending, due: { ...pending.due, nextDueDate: '2026-10-10' } },
      { ...pending, dueDay: 0 },
      { ...pending, balance: 0 },
    ]) {
      expect(dueRows(books, { ...snap, liabilities: [liability] }, DESIGN_TODAY)).toEqual([]);
    }
  });

  it('設計稿：9 月都處理完了 → 沒有待確認', () => {
    expect(dueRows({ incomes, recurringExpenses: recurring })).toEqual([]);
  });

  it('收入與支出合在一起依預定日排；同一天收入先；找不到規則的略過', () => {
    const inc: Pick<IncomesResponse, 'rules' | 'due'> = {
      rules: [income({ id: 'rin-1', name: '薪資', expectedAmount: 50_000 })],
      due: [
        { recurringIncomeId: 'rin-1', period: '2026-09', dueDate: '2026-09-05', state: 'overdue' },
        { recurringIncomeId: 'gone', period: '2026-09', dueDate: '2026-09-01', state: 'overdue' },
      ],
    };
    const rex: Pick<RecurringExpensesResponse, 'rules' | 'due'> = {
      rules: [expense({ id: 'rex-1', name: '房租', expectedAmount: 18_000 })],
      due: [
        { recurringExpenseId: 'rex-1', period: '2026-08', dueDate: '2026-08-01', state: 'overdue' },
        { recurringExpenseId: 'rex-1', period: '2026-09', dueDate: '2026-09-05', state: 'overdue' },
      ],
    };
    const rows = dueRows({ incomes: inc, recurringExpenses: rex });
    expect(rows.map((r) => [r.name, r.period, r.kind, r.amount])).toEqual([
      ['房租', '2026-08', 'expense', -18_000],
      ['薪資', '2026-09', 'income', 50_000],
      ['房租', '2026-09', 'expense', -18_000],
    ]);
    expect(rows[1]!.income?.id).toBe('rin-1');
    expect(rows[0]!.expense?.id).toBe('rex-1');
    expect(new Set(rows.map((r) => r.key)).size).toBe(3);
  });

  it('dueStateLabel 跟舊版流水頁同一套字', () => {
    expect(dueStateLabel('overdue')).toBe('逾期');
    expect(dueStateLabel('due')).toBe('今日到期');
    expect(dueStateLabel('upcoming')).toBe('本月待確認');
  });
});
