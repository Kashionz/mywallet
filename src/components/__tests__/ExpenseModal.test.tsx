import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ExpenseModal from '../ExpenseModal';

beforeEach(() => {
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

describe('ExpenseModal', () => {
  it('只送出純消費欄位，不出現付款來源', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <ExpenseModal
        categories={['旅遊']}
        onClose={() => undefined}
        onSave={onSave}
      />,
    );

    expect(screen.queryByText('付款方式')).not.toBeInTheDocument();
    expect(screen.queryByText('現金帳戶')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('項目'), '日本機票');
    await user.selectOptions(screen.getByLabelText('分類'), '旅遊');
    await user.type(screen.getByLabelText('金額'), '32000');
    await user.click(screen.getByRole('button', { name: '新增紀錄' }));

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '日本機票',
        category: '旅遊',
        currency: 'TWD',
        amount: 32000,
      }),
    );
  });
});
