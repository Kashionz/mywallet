import { describe, expect, it } from 'vitest';
import { designData, DESIGN_TODAY } from '../../../e2e/fixtures/design-data';
import { incomeDueItems, recurringExpenseDueItems } from '../../../e2e/fixtures/backend-logic';
import {
  liabilityNextDue,
  liabilityRows,
  monthlyFixed,
  nextDue,
  periodDueDate,
  type RecurringRule,
} from '../recurring';
import type { ExpenseOccurrence, IncomeOccurrence, Liability, RecurringIncome, Snapshot } from '../../types';

const incomes = designData.incomes!;
const recurring = designData.recurringExpenses!;
const snap = designData.snapshot;

const rule = (p: Partial<RecurringIncome>): RecurringIncome => ({
  id: 'rin-1',
  ts: 0,
  name: '薪資',
  category: '薪資',
  currency: 'TWD',
  expectedAmount: 1000,
  dayOfMonth: 5,
  startMonth: '2026-07',
  endMonth: '',
  active: true,
  note: '',
  ...p,
});

const occ = (period: string, status: IncomeOccurrence['status'] = 'received', id = 'rin-1') =>
  ({ recurringIncomeId: id, period, status }) as IncomeOccurrence;

const lia = (p: Partial<Liability>): Liability =>
  ({
    id: 'l1',
    kind: 'loan',
    institution: '學貸',
    currency: 'TWD',
    balance: 10_000,
    rate: 0,
    monthlyPayment: 1_500,
    termMonths: 0,
    dueDay: 10,
    cashId: '',
    dueAckDate: '',
    fxRate: 1,
    twdValue: 10_000,
    note: '',
    due: { tracked: true, dueDate: '2026-09-10', paid: true, pending: false, suggested: 1_500 },
    ...p,
  }) as Liability;

describe('periodDueDate', () => {
  it('超過月底夾到月底（含閏年）', () => {
    expect(periodDueDate('2026-02', 31)).toBe('2026-02-28');
    expect(periodDueDate('2028-02', 30)).toBe('2028-02-29');
    expect(periodDueDate('2026-04', 31)).toBe('2026-04-30');
    expect(periodDueDate('2026-09', 5)).toBe('2026-09-05');
    expect(periodDueDate('2026-09', 0)).toBe('2026-09-01');
  });
});

describe('nextDue', () => {
  it('設計稿：薪資 7–9 月都收到了，下一次是 10/05', () => {
    const salary = incomes.rules[0]!;
    expect(nextDue(salary, incomes.occurrences, DESIGN_TODAY)).toEqual({
      period: '2026-10',
      dueDate: '2026-10-05',
      state: 'upcoming',
    });
  });

  it('設計稿固定支出：房租 10/01、Netflix 10/20、停用的健身房沒有下一次', () => {
    const byName = Object.fromEntries(
      recurring.rules.map((r) => [r.name, nextDue(r, recurring.occurrences, DESIGN_TODAY)?.dueDate ?? null]),
    );
    expect(byName).toEqual({ 房租: '2026-10-01', Netflix: '2026-10-20', 健身房: null });
  });

  it('還沒處理的舊期別優先（逾期），略過也算處理過', () => {
    const r = rule({});
    expect(nextDue(r, [occ('2026-07', 'skipped'), occ('2026-09')], '2026-09-22')).toEqual({
      period: '2026-08',
      dueDate: '2026-08-05',
      state: 'overdue',
    });
  });

  it('今天就是預定日 → due', () => {
    expect(nextDue(rule({ startMonth: '2026-09', dayOfMonth: 22 }), [], '2026-09-22')?.state).toBe('due');
  });

  it('還沒開始的規則：第一期就是 startMonth', () => {
    expect(nextDue(rule({ startMonth: '2027-01', dayOfMonth: 31 }), [], '2026-09-22')).toEqual({
      period: '2027-01',
      dueDate: '2027-01-31',
      state: 'upcoming',
    });
  });

  it('endMonth 之後就沒有了', () => {
    const r = rule({ endMonth: '2026-08' });
    expect(nextDue(r, [occ('2026-07'), occ('2026-08')], '2026-09-22')).toBeNull();
  });

  it('停用而且沒有 endMonth 的舊資料：不再產生任何一期', () => {
    expect(nextDue(rule({ active: false }), [], '2026-09-22')).toBeNull();
  });

  it('停用但 endMonth 之前還沒處理的，仍然算', () => {
    expect(nextDue(rule({ active: false, endMonth: '2026-09' }), [occ('2026-07')], '2026-09-22')?.period).toBe(
      '2026-08',
    );
  });

  it('只看這條規則的紀錄；固定支出的紀錄用 recurringExpenseId', () => {
    const other = occ('2026-07', 'received', 'rin-other');
    expect(nextDue(rule({}), [other], '2026-09-22')?.period).toBe('2026-07');
    const expenseRule: RecurringRule = { id: 'rex-1', active: true, startMonth: '2026-09', endMonth: '', dayOfMonth: 1 };
    const paid = { recurringExpenseId: 'rex-1', period: '2026-09' } as ExpenseOccurrence;
    expect(nextDue(expenseRule, [paid], new Date(2026, 8, 22))?.dueDate).toBe('2026-10-01');
  });

  it('startMonth 格式不對 → null', () => {
    expect(nextDue(rule({ startMonth: '' }), [], '2026-09-22')).toBeNull();
  });

  it('跟後端 due_items 一致：有待確認時，下一次就是最早那一筆', () => {
    const today = '2026-12-02';
    const rules = [rule({ id: 'a', dayOfMonth: 31 }), rule({ id: 'b', startMonth: '2026-11', dayOfMonth: 1 })];
    const occurrences = [occ('2026-07', 'received', 'a'), occ('2026-09', 'received', 'a')];
    const backend = incomeDueItems(rules, occurrences, today);
    for (const r of rules) {
      const first = backend.find((d) => d.recurringIncomeId === r.id)!;
      expect(nextDue(r, occurrences, today)).toEqual({ period: first.period, dueDate: first.dueDate, state: first.state });
    }
    // 固定支出同一套規則
    const exp = recurringExpenseDueItems(recurring.rules, recurring.occurrences, today);
    const rent = recurring.rules.find((r) => r.name === '房租')!;
    expect(nextDue(rent, recurring.occurrences, today)?.dueDate).toBe(
      exp.find((d) => d.recurringExpenseId === rent.id)!.dueDate,
    );
  });
});

describe('monthlyFixed', () => {
  it('設計稿：固定收入 68,000、固定支出 18,390（不含停用的健身房、不含學貸）、淨額 +49,610', () => {
    expect(monthlyFixed({ incomes, recurringExpenses: recurring }, snap.fx.rates)).toEqual({
      income: 68_000,
      expense: 18_390,
      net: 49_610,
    });
  });

  it('外幣換台幣；給了月份時已結束的規則不算', () => {
    const rules = {
      incomes: { rules: [rule({ currency: 'USD', expectedAmount: 100 }), rule({ id: 'x', endMonth: '2026-08' })] },
      recurringExpenses: null,
    };
    expect(monthlyFixed(rules, { USD: 30 })).toEqual({ income: 4_000, expense: 0, net: 4_000 });
    expect(monthlyFixed(rules, { USD: 30 }, '2026-09')).toEqual({ income: 3_000, expense: 0, net: 3_000 });
  });

  it('給了月份時還沒開始的規則也不算', () => {
    const rules = {
      incomes: { rules: [rule({ expectedAmount: 500 }), rule({ id: 'later', startMonth: '2026-10', expectedAmount: 700 })] },
      recurringExpenses: null,
    };
    expect(monthlyFixed(rules, {}).income).toBe(1_200);
    expect(monthlyFixed(rules, {}, '2026-09').income).toBe(500);
    expect(monthlyFixed(rules, {}, '2026-10').income).toBe(1_200);
  });

  it('還沒載入就是 0', () => {
    expect(monthlyFixed({ incomes: null, recurringExpenses: undefined }, {})).toEqual({ income: 0, expense: 0, net: 0 });
  });
});

describe('liabilityNextDue', () => {
  it('本期已繳 → 下一期（設計稿信用卡 9/05 繳了 → 10/05）', () => {
    const card = snap.liabilities.find((l) => l.kind === 'card')!;
    expect(card.due.paid).toBe(true);
    expect(liabilityNextDue(card, DESIGN_TODAY)).toBe('2026-10-05');
  });

  it('本期未繳 → 本期繳款日（可能已經過了）', () => {
    const l = lia({ due: { tracked: true, dueDate: '2026-09-10', paid: false, pending: true, suggested: 1_500 } });
    expect(liabilityNextDue(l, '2026-09-22')).toBe('2026-09-10');
  });

  it('下一期夾月底：31 日繳款、本期 1/31 已繳 → 2/28', () => {
    const l = lia({ dueDay: 31, due: { tracked: true, dueDate: '2027-01-31', paid: true, pending: false } });
    expect(liabilityNextDue(l, '2027-02-03')).toBe('2027-02-28');
  });

  it('dueDay = 0 不追蹤', () => {
    expect(liabilityNextDue(lia({ dueDay: 0, due: { tracked: false } }), '2026-09-22')).toBeNull();
  });

  it('舊後端沒有 due：從今天推本期，再往下一期', () => {
    const l = lia({ due: undefined as unknown as Liability['due'] });
    expect(liabilityNextDue(l, '2026-09-22')).toBe('2026-10-10');
    expect(liabilityNextDue(l, '2026-09-05')).toBe('2026-09-10');
  });

  it('後端給了 nextDueDate 就用它：10/12 遲繳 10/10 那期 → 下一期是 11/10（不是 12/10）', () => {
    const due = { tracked: true, dueDate: '2026-10-10', paid: true, pending: false, lastRepaidDate: '2026-10-12' };
    expect(liabilityNextDue(lia({ due: { ...due, nextDueDate: '2026-11-10' } }), '2026-10-12')).toBe('2026-11-10');
    // 同一份資料少了 nextDueDate（舊雲端映像）：退回舊推算（遲繳那一筆會被多算一期）
    expect(liabilityNextDue(lia({ due }), '2026-10-12')).toBe('2026-12-10');
  });

  it('設計資料：學貸下一期跟後端算的一樣', () => {
    const loan = snap.liabilities.find((l) => l.kind === 'loan')!;
    expect(loan.due.nextDueDate).toBeTruthy();
    expect(liabilityNextDue(loan, DESIGN_TODAY)).toBe(loan.due.nextDueDate);
  });

  it('提前繳（舊後端沒有 nextDueDate 時的推算）：本期（9/10）之後才記的還款（10/07）算下一期的 → 再往下一期（11/10）', () => {
    const due = { tracked: true, dueDate: '2026-09-10', paid: true, pending: false };
    expect(liabilityNextDue(lia({ due: { ...due, lastRepaidDate: '2026-10-07' } }), '2026-10-08')).toBe('2026-11-10');
    // 對照：最後一筆就是本期那一天 → 下一期照常是 10/10
    expect(liabilityNextDue(lia({ due: { ...due, lastRepaidDate: '2026-09-10' } }), '2026-10-08')).toBe('2026-10-10');
    // 本期還沒繳（pending）時不看最後還款日
    expect(
      liabilityNextDue(lia({ due: { ...due, paid: false, pending: true, lastRepaidDate: '2026-08-01' } }), '2026-09-22'),
    ).toBe('2026-09-10');
  });
});

describe('liabilityRows', () => {
  it('設計稿：只有學貸（信用卡沒有月付金）', () => {
    expect(liabilityRows(snap, DESIGN_TODAY).map(({ liability: _l, ...row }) => row)).toEqual([
      {
        id: snap.liabilities.find((l) => l.institution === '學貸')!.id,
        name: '學貸',
        currency: 'TWD',
        amount: -1_500,
        twd: -1_500,
        dayOfMonth: 10,
        next: '2026-10-10',
      },
    ]);
  });

  it('沒有繳款日、沒有月付金、已還清的都不列；外幣用負債的匯率', () => {
    const s = {
      liabilities: [
        lia({ id: 'a', dueDay: 0 }),
        lia({ id: 'b', monthlyPayment: 0 }),
        lia({ id: 'c', balance: 0 }),
        lia({ id: 'd', currency: 'USD', fxRate: 30, monthlyPayment: 100 }),
      ],
    } as unknown as Snapshot;
    expect(liabilityRows(s, '2026-09-22').map((r) => [r.id, r.amount, r.twd])).toEqual([['d', -100, -3_000]]);
  });

  it('沒有 snapshot → 空', () => {
    expect(liabilityRows(null)).toEqual([]);
  });
});
