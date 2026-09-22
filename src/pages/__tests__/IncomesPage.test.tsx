import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ledger } from '../../hooks/useLedger';
import type { ExpensesResponse, IncomesResponse, RecurringExpensesResponse } from '../../types';
import IncomesPage from '../IncomesPage';

const response: IncomesResponse = {
  rules: [{ id: 'rin-1', ts: 1, name: '每月薪資', category: '薪資', currency: 'TWD', expectedAmount: 50000, dayOfMonth: 5, startMonth: '2026-09', endMonth: '', active: true, note: '' }],
  occurrences: [{ id: 'inc-1', ts: 2, recurringIncomeId: 'rin-1', period: '2026-08', status: 'received', receivedDate: '2026-08-05', amount: 51000, sourceName: '每月薪資', category: '薪資', currency: 'TWD', note: '' }],
  due: [{ recurringIncomeId: 'rin-1', period: '2026-09', dueDate: '2026-09-05', state: 'overdue' }],
  categories: ['薪資', '其他'],
  summary: { receivedCount: 1, skippedCount: 0, byCurrency: [{ currency: 'TWD', amount: 51000, count: 1 }], byMonth: [] },
};

const ledger: Ledger<IncomesResponse> = { data: response, error: '', notice: '', setNotice: vi.fn(), reload: vi.fn().mockResolvedValue(undefined) };
const expenseResponse: ExpensesResponse = {
  expenses: [{ id: 'exp-1', ts: 3, date: '2026-09-01', title: '九月房租', category: '房租居住', merchant: '房東', currency: 'TWD', amount: 18000, note: '' }],
  categories: ['房租居住', '其他'],
  summary: { count: 1, byCurrency: [], largestByCurrency: [], byCategory: [] },
};
const expenseLedger: Ledger<ExpensesResponse> = { data: expenseResponse, error: '', notice: '', setNotice: vi.fn(), reload: vi.fn().mockResolvedValue(undefined) };
const recurringExpenseResponse: RecurringExpensesResponse = {
  rules: [{ id: 'rex-1', ts: 4, name: '每月房租', category: '房租居住', merchant: '房東', currency: 'TWD', expectedAmount: 18000, dayOfMonth: 5, startMonth: '2026-09', endMonth: '', active: true, note: '' }],
  occurrences: [{ id: 'exo-1', ts: 5, recurringExpenseId: 'rex-1', period: '2026-08', status: 'paid', paidDate: '2026-08-05', amount: 18000, itemName: '每月房租', category: '房租居住', merchant: '房東', currency: 'TWD', note: '' }],
  due: [{ recurringExpenseId: 'rex-1', period: '2026-09', dueDate: '2026-09-05', state: 'overdue' }],
  categories: ['房租居住', '其他'],
};
const recurringExpenseLedger: Ledger<RecurringExpensesResponse> = { data: recurringExpenseResponse, error: '', notice: '', setNotice: vi.fn(), reload: vi.fn().mockResolvedValue(undefined) };

const props = {
  snap: null,
  canEdit: true,
  canBroker: false,
  canRemoteSync: false,
  apply: vi.fn(),
  open: vi.fn(),
  ask: vi.fn(),
  handleConflict: vi.fn().mockResolvedValue(false),
  goto: vi.fn(),
};

beforeEach(() => {
  cleanup();
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

describe('IncomesPage', () => {
  it('shows due income and explains that cash is unchanged', () => {
    render(<IncomesPage {...props} incomes={ledger} expenses={expenseLedger} recurringExpenses={recurringExpenseLedger} />);
    expect(screen.getByText('逾期')).toBeInTheDocument();
    expect(screen.getAllByText('每月薪資').length).toBeGreaterThan(0);
    expect(screen.getByText(/不會自動調整現金或淨資產/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '確認收到' })).toBeInTheDocument();
  });

  it('combines income and expenses in one ledger without income analytics', () => {
    render(<IncomesPage {...props} incomes={ledger} expenses={expenseLedger} recurringExpenses={recurringExpenseLedger} />);
    expect(screen.getByRole('table', { name: '收支流水明細' })).toHaveClass('table');
    expect(screen.getByRole('heading', { name: '流水明細' })).toBeInTheDocument();
    expect(screen.getByText('九月房租')).toBeInTheDocument();
    expect(screen.getAllByText('－18,000.00').length).toBeGreaterThan(0);
    expect(screen.queryByText('收入紀錄')).not.toBeInTheDocument();
    expect(screen.queryByText('年度比較')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '編輯 每月薪資' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: '刪除 每月薪資' }).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: '－ 新增支出' })).toBeInTheDocument();
  });

  it('does not render twelve empty comparison rows before an income source exists', () => {
    const emptyLedger: Ledger<IncomesResponse> = {
      ...ledger,
      data: { rules: [], occurrences: [], due: [], categories: [], summary: { receivedCount: 0, skippedCount: 0, byCurrency: [], byMonth: [] } },
    };
    const emptyExpenses: Ledger<ExpensesResponse> = { ...expenseLedger, data: { ...expenseResponse, expenses: [], summary: { ...expenseResponse.summary, count: 0 } } };
    const emptyRecurringExpenses: Ledger<RecurringExpensesResponse> = { ...recurringExpenseLedger, data: { rules: [], occurrences: [], due: [], categories: [] } };
    render(<IncomesPage {...props} incomes={emptyLedger} expenses={emptyExpenses} recurringExpenses={emptyRecurringExpenses} />);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByText('尚未建立固定收入')).toBeInTheDocument();
    expect(screen.getByText('確認收入或新增一筆支出後，會顯示在這裡。')).toBeInTheDocument();
  });

  it('switches to recurring expenses and offers rent payment confirmation', async () => {
    const user = userEvent.setup();
    render(<IncomesPage {...props} incomes={ledger} expenses={expenseLedger} recurringExpenses={recurringExpenseLedger} />);
    await user.click(screen.getByRole('tab', { name: /固定支出/ }));
    expect(screen.getAllByText('每月房租').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: '確認支付' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '＋ 新增固定支出' })).toBeInTheDocument();
  });

  it('keeps rule management collapsed until requested', async () => {
    const user = userEvent.setup();
    render(<IncomesPage {...props} incomes={ledger} expenses={expenseLedger} recurringExpenses={recurringExpenseLedger} />);

    const details = screen.getByRole('heading', { name: '收入來源' }).closest('details');
    expect(details).not.toHaveAttribute('open');
    expect(screen.getByText('1 個規則 · 修改只影響未來月份')).toBeInTheDocument();
    expect(details?.querySelector('.cashflow-rule-chevron')).toBeInTheDocument();
    expect(details).not.toHaveTextContent('⌄');

    await user.click(screen.getByText('管理規則'));
    expect(details).toHaveAttribute('open');
    expect(screen.getByRole('button', { name: '停用' })).toBeInTheDocument();
    const ruleRow = screen.getAllByText('每月薪資').find((node) => node.closest('.income-rule-row'))?.closest('.income-rule-row');
    expect(ruleRow).toHaveTextContent('啟用中 · 薪資 · 每月 5 日');
    expect(ruleRow?.querySelector('.income-rule-icon')).not.toBeInTheDocument();
  });
});
