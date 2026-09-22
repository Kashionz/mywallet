import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RecurringIncomeModal from '../RecurringIncomeModal';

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

describe('RecurringIncomeModal', () => {
  it('uses styled year and month selects instead of native month inputs', () => {
    render(<RecurringIncomeModal categories={['薪資']} onClose={vi.fn()} onSave={vi.fn()} />);

    expect(screen.getByLabelText('開始月份年份')).toBeInTheDocument();
    expect(screen.getByLabelText('開始月份月份')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '無期限' })).toBeChecked();
    expect(document.querySelector('input[type="month"]')).not.toBeInTheDocument();
    expect(screen.getByText('持續執行，直到手動停用')).toBeInTheDocument();
  });

  it('reveals end month controls and submits the selected period', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<RecurringIncomeModal categories={['薪資']} onClose={vi.fn()} onSave={onSave} />);

    await user.type(screen.getByLabelText('名稱'), '每月薪資');
    await user.type(screen.getByLabelText('每月預期金額'), '68000');
    await user.click(screen.getByRole('checkbox', { name: '無期限' }));
    await user.selectOptions(screen.getByLabelText('結束月份年份'), '2027');
    await user.selectOptions(screen.getByLabelText('結束月份月份'), '12');
    await user.click(screen.getByRole('button', { name: '儲存' }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ endMonth: '2027-12' }));
  });
});
