import { cleanup, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ledger } from '../../hooks/useLedger';
import type { ExpensesResponse, IncomesResponse } from '../../types';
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
    render(<IncomesPage {...props} incomes={ledger} expenses={expenseLedger} />);
    expect(screen.getByText('逾期')).toBeInTheDocument();
    expect(screen.getAllByText('每月薪資').length).toBeGreaterThan(0);
    expect(screen.getByText(/不會自動增加現金或淨資產/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '確認收到' })).toBeInTheDocument();
  });

  it('combines income and expenses in one ledger without income analytics', () => {
    render(<IncomesPage {...props} incomes={ledger} expenses={expenseLedger} />);
    expect(screen.getByRole('table', { name: '收支流水明細' })).toHaveClass('table');
    expect(screen.getByRole('heading', { name: '流水明細' })).toBeInTheDocument();
    expect(screen.getByText('九月房租')).toBeInTheDocument();
    expect(screen.getByText('－TWD 18,000.00')).toBeInTheDocument();
    expect(screen.queryByText('收入紀錄')).not.toBeInTheDocument();
    expect(screen.queryByText('年度比較')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '編輯 每月薪資' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '刪除 每月薪資' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '－ 新增支出' })).toBeInTheDocument();
  });

  it('does not render twelve empty comparison rows before an income source exists', () => {
    const emptyLedger: Ledger<IncomesResponse> = {
      ...ledger,
      data: { rules: [], occurrences: [], due: [], categories: [], summary: { receivedCount: 0, skippedCount: 0, byCurrency: [], byMonth: [] } },
    };
    const emptyExpenses: Ledger<ExpensesResponse> = { ...expenseLedger, data: { ...expenseResponse, expenses: [], summary: { ...expenseResponse.summary, count: 0 } } };
    render(<IncomesPage {...props} incomes={emptyLedger} expenses={emptyExpenses} />);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByText('尚未建立固定收入')).toBeInTheDocument();
    expect(screen.getByText('確認收入或新增一筆支出後，會顯示在這裡。')).toBeInTheDocument();
  });
});
