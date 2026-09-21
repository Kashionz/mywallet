import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ledger } from '../../hooks/useLedger';
import type { Expense, ExpensesResponse } from '../../types';
import ExpensesPage from '../ExpensesPage';

const expenses: Expense[] = Array.from({ length: 12 }, (_, index) => ({
  id: `expense-${index + 1}`,
  ts: 1_800_000_000 - index,
  date: index === 11 ? '2026-08-31' : `2026-09-${String(20 - index).padStart(2, '0')}`,
  title: `消費項目 ${String(index + 1).padStart(2, '0')}`,
  category: '日常',
  merchant: `商家 ${index + 1}`,
  currency: 'TWD',
  amount: (index + 1) * 100,
  note: '',
}));

const response: ExpensesResponse = {
  expenses,
  categories: ['日常'],
  summary: {
    count: expenses.length,
    byCurrency: [],
    largestByCurrency: [],
    byCategory: [],
  },
};

const makeLedger = (): Ledger<ExpensesResponse> => ({
  data: response,
  error: '',
  notice: '',
  setNotice: vi.fn(),
  reload: vi.fn().mockResolvedValue(undefined),
});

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

describe('ExpensesPage pagination', () => {
  it('shows ten records per page and resets to the first page when filtering', async () => {
    const user = userEvent.setup();

    render(
      <ExpensesPage
        snap={null}
        canEdit={false}
        canBroker={false}
        canRemoteSync={false}
        apply={vi.fn()}
        open={vi.fn()}
        ask={vi.fn()}
        handleConflict={vi.fn().mockResolvedValue(false)}
        goto={vi.fn()}
        expenses={makeLedger()}
      />,
    );

    expect(screen.getByText('顯示 1–10，共 12 筆')).toBeInTheDocument();
    expect(screen.getByText('消費項目 01')).toBeInTheDocument();
    expect(screen.queryByText('消費項目 11')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '下一頁' }));

    expect(screen.getByText('顯示 11–12，共 12 筆')).toBeInTheDocument();
    expect(screen.queryByText('消費項目 01')).not.toBeInTheDocument();
    expect(screen.getByText('消費項目 11')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '第 2 頁' })).toHaveAttribute('aria-current', 'page');

    await user.type(screen.getByRole('textbox', { name: '搜尋消費' }), '消費項目 01');

    expect(screen.getByText('顯示 1–1，共 1 筆')).toBeInTheDocument();
    expect(screen.getByText('消費項目 01')).toBeInTheDocument();

    await user.clear(screen.getByRole('textbox', { name: '搜尋消費' }));
    await user.selectOptions(screen.getByRole('combobox', { name: '年度' }), '2026');
    await user.selectOptions(screen.getByRole('combobox', { name: '月份' }), '2026-08');

    expect(screen.getByText('顯示 1–1，共 1 筆')).toBeInTheDocument();
    expect(screen.getByText('消費項目 12')).toBeInTheDocument();
    expect(screen.queryByText('消費項目 01')).not.toBeInTheDocument();

    const monthlyTable = screen.getByRole('table', { name: '每月支出狀況' });
    expect(within(monthlyTable).getByText('2026 年 9 月')).toBeInTheDocument();
    expect(within(monthlyTable).getByText('2026 年 8 月')).toBeInTheDocument();
    expect(within(monthlyTable).getByText('目前查看')).toBeInTheDocument();
    expect(within(monthlyTable).queryByText('平均每筆')).not.toBeInTheDocument();
  });
});
