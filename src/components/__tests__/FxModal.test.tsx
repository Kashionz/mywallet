import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import FxModal from '../FxModal';
import { api } from '../../api';
import type { CashRow, FxPreview } from '../../types';

const cash: CashRow[] = [
  {
    id: 'cash-from',
    institution: '轉出帳戶',
    currency: 'TWD',
    amount: 100,
    rate: 1,
    twdValue: 100,
    note: '',
  },
  {
    id: 'cash-to',
    institution: '轉入帳戶',
    currency: 'USD',
    amount: 0,
    rate: 32,
    twdValue: 0,
    note: '',
  },
];

const preview: FxPreview = {
  date: '2026-08-07',
  fromCashId: 'cash-from',
  toCashId: 'cash-to',
  fromCurrency: 'TWD',
  toCurrency: 'USD',
  fromAmount: 200,
  toAmount: 6,
  rate: 0.03,
  isFx: true,
  fromBalance: 100,
  toBalance: 0,
  warning: '轉出帳戶餘額不足（100，需要 200）',
  note: '',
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
  vi.restoreAllMocks();
  vi.spyOn(api, 'previewFx').mockResolvedValue(preview);
});

describe('FxModal transfer flow', () => {
  it('blocks recording when the preview reports insufficient source cash', async () => {
    const user = userEvent.setup();
    render(<FxModal cash={cash} rates={{ TWD: 1, USD: 32 }} onClose={vi.fn()} onSave={vi.fn()} />);

    await user.selectOptions(screen.getByLabelText('轉出帳戶'), 'cash-from');
    await user.selectOptions(screen.getByLabelText('轉入帳戶'), 'cash-to');
    await user.type(screen.getByLabelText(/轉出金額/), '200');
    await user.type(screen.getByLabelText(/轉入金額/), '6');

    await waitFor(() => expect(screen.getByText(preview.warning)).toBeInTheDocument());
    expect(screen.getByRole('button', { name: '記錄' })).toBeDisabled();
  });
});
