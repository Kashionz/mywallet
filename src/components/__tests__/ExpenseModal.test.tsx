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
  it('只送出純支出欄位，不出現付款來源', async () => {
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
    await user.type(screen.getByLabelText('支出項目'), '九月房租');
    await user.clear(screen.getByLabelText('分類'));
    await user.type(screen.getByLabelText('分類'), '房租居住');
    await user.type(screen.getByLabelText('金額'), '18000');
    await user.click(screen.getByRole('button', { name: '新增支出' }));

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '九月房租',
        category: '房租居住',
        currency: 'TWD',
        amount: 18000,
      }),
    );
  });
});
