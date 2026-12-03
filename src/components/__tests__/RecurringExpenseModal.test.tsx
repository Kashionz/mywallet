import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RecurringExpenseModal from '../RecurringExpenseModal';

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

describe('RecurringExpenseModal', () => {
  it('清楚說明只寫入流水，並以無期限作為預設值', () => {
    render(<RecurringExpenseModal categories={['居住']} onClose={vi.fn()} onSave={vi.fn()} />);

    expect(screen.getByText('建立每月待確認項目；確認支付後只寫入流水，不會扣除現金。')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '無期限' })).toBeChecked();
    expect(screen.getByText('持續執行，直到手動停用')).toBeInTheDocument();
    expect(document.querySelector('input[type="month"]')).not.toBeInTheDocument();
  });

  it('送出房租規則與使用者輸入的自訂分類', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<RecurringExpenseModal categories={['居住']} onClose={vi.fn()} onSave={onSave} />);

    await user.type(screen.getByLabelText('支出名稱'), '每月房租');
    await user.clear(screen.getByLabelText('分類'));
    await user.type(screen.getByLabelText('分類'), '租屋');
    // 收款對象是選填，收在「更多」
    await user.click(screen.getByRole('button', { name: /更多/ }));
    await user.type(screen.getByLabelText('收款對象'), '房東');
    await user.type(screen.getByLabelText('每月預期金額'), '18000');
    await user.clear(screen.getByLabelText('每月付款日'));
    await user.type(screen.getByLabelText('每月付款日'), '1');
    await user.click(screen.getByRole('button', { name: '儲存' }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      name: '每月房租',
      category: '租屋',
      merchant: '房東',
      expectedAmount: 18000,
      dayOfMonth: 1,
      endMonth: '',
    }));
  });
});
