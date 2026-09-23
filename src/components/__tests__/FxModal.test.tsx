import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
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

/** 帳戶少（≤ 6）時是 chips：radiogroup 用欄名命名，選項用帳戶名稱 ＋ 幣別（幣別混用時） */
const pickAccount = async (user: ReturnType<typeof userEvent.setup>, field: string, account: string) =>
  user.click(within(screen.getByRole('radiogroup', { name: field })).getByRole('radio', { name: account }));

describe('FxModal transfer flow', () => {
  it('blocks recording when the preview reports insufficient source cash', async () => {
    const user = userEvent.setup();
    render(<FxModal cash={cash} rates={{ TWD: 1, USD: 32 }} onClose={vi.fn()} onSave={vi.fn()} />);

    await pickAccount(user, '轉出帳戶', '轉出帳戶 TWD');
    await pickAccount(user, '轉入帳戶', '轉入帳戶 USD');
    await user.type(screen.getByLabelText(/轉出金額/), '200');
    await user.type(screen.getByLabelText(/轉入金額/), '6');

    await waitFor(() => expect(screen.getByText(preview.warning)).toBeInTheDocument());
    expect(screen.getByRole('button', { name: '記錄' })).toBeDisabled();
  });

  it('另一邊選了的帳戶不能再選；送出的內容跟舊版一樣（金額去掉千分位）', async () => {
    const user = userEvent.setup();
    vi.mocked(api.previewFx).mockResolvedValue({ ...preview, warning: '' });
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<FxModal cash={cash} rates={{ TWD: 1, USD: 32 }} onClose={vi.fn()} onSave={onSave} />);

    await pickAccount(user, '轉出帳戶', '轉出帳戶 TWD');
    expect(within(screen.getByRole('radiogroup', { name: '轉入帳戶' })).getByRole('radio', { name: '轉出帳戶 TWD' })).toBeDisabled();
    await pickAccount(user, '轉入帳戶', '轉入帳戶 USD');
    await user.type(screen.getByLabelText(/轉出金額/), '10000');
    await user.tab();
    expect(screen.getByLabelText(/轉出金額/)).toHaveValue('10,000');
    // 幣別不同才有「粗估」：10000 × 1 ÷ 32 = 312.5
    await user.click(screen.getByRole('button', { name: '用目前匯率粗估轉入' }));
    expect(screen.getByLabelText(/轉入金額/)).toHaveValue('312.5');
    await user.type(screen.getByLabelText('備註'), ' 旅費 ');
    await user.click(screen.getByRole('button', { name: '記錄' }));

    expect(onSave).toHaveBeenCalledWith({
      date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      fromCashId: 'cash-from',
      toCashId: 'cash-to',
      fromAmount: 10000,
      toAmount: 312.5,
      note: '旅費',
    });
  });

  it('帳戶多於 6 個時換成下拉，值一樣是帳戶 id', async () => {
    const user = userEvent.setup();
    const many: CashRow[] = Array.from({ length: 7 }, (_, i) => ({
      id: `c${i}`,
      institution: `帳戶${i}`,
      currency: 'TWD',
      amount: 1000 * i,
      rate: 1,
      twdValue: 1000 * i,
      note: '',
    }));
    render(<FxModal cash={many} rates={{ TWD: 1 }} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(screen.queryByRole('radiogroup', { name: '轉出帳戶' })).toBeNull();
    await user.selectOptions(screen.getByLabelText('轉出帳戶'), 'c3');
    expect(screen.getByLabelText('轉出帳戶')).toHaveValue('c3');
    expect(screen.getByText(/帳戶3 目前/)).toBeInTheDocument();
  });

  it('外幣帳戶的餘額留兩位小數（跟帳戶頁同一個寫法），不四捨五入成整數', async () => {
    const user = userEvent.setup();
    const usd: CashRow[] = [cash[0]!, { ...cash[1]!, amount: 1234.56 }];
    render(<FxModal cash={usd} rates={{ TWD: 1, USD: 32 }} onClose={vi.fn()} onSave={vi.fn()} />);
    const radio = within(screen.getByRole('radiogroup', { name: '轉出帳戶' })).getByRole('radio', { name: '轉入帳戶 USD' });
    expect(radio).toHaveAttribute('title', 'USD 1,234.56');
    await user.click(radio);
    expect(screen.getByText(/轉入帳戶 目前/)).toHaveTextContent('轉入帳戶 目前 1,234.56 USD');
  });
});
