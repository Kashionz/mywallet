import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DataExportPanel from '../DataExportPanel';
import { api } from '../../api';
import { setHoldingAmountsHidden } from '../../privacy';
import { mockViewport } from '../../test/viewport';
import type { Snapshot } from '../../types';

const snapshot = {
  totals: { total: 1000000, liabilities: 0, netWorth: 1000000 },
  stocks: [{
    symbol: '2330', name: '台積電', market: 'TSE', lots: [], marketValue: 590000, unrealizedPct: 9.26, totalPlPct: 9.26,
    shares: 500, avgCost: 1080, price: 1180, costValue: 540000, dividends: 0, unrealized: 50000, totalPl: 50000,
  }],
  cash: [],
  liabilities: [],
} as unknown as Snapshot;

beforeEach(() => {
  mockViewport('mobile');
  localStorage.clear();
  vi.spyOn(api, 'expenses').mockResolvedValue({ expenses: [] } as never);
  vi.spyOn(api, 'incomes').mockResolvedValue({ rules: [], occurrences: [] } as never);
  vi.spyOn(api, 'recurringExpenses').mockResolvedValue({ rules: [], occurrences: [] } as never);
  vi.spyOn(api, 'trades').mockResolvedValue({ trades: [] } as never);
  vi.spyOn(api, 'liabilities').mockResolvedValue({ repayments: [] } as never);
  vi.spyOn(api, 'fxTransfers').mockResolvedValue({ transfers: [] } as never);
});

afterEach(() => {
  cleanup();
  act(() => setHoldingAmountsHidden(false));
  mockViewport('desktop');
  vi.restoreAllMocks();
});

const peek = () => screen.getByRole('table', { name: /holdings\.csv/ });

describe('資料匯出（手機）', () => {
  it('有一本帳讀不到：講哪一本、擋住匯出；重試只重讀那一本', async () => {
    const user = userEvent.setup();
    vi.mocked(api.trades).mockRejectedValue(new Error('500'));
    render(<DataExportPanel snapshot={snapshot} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('交易紀錄讀不到，還不能匯出');
    expect(screen.getByRole('button', { name: '匯出 CSV' })).toHaveAttribute('aria-disabled', 'true');
    vi.mocked(api.trades).mockResolvedValue({ trades: [] } as never);
    await user.click(screen.getByRole('button', { name: '重試' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '匯出 CSV' })).not.toHaveAttribute('aria-disabled'));
    expect(api.trades).toHaveBeenCalledTimes(2);
    expect(api.liabilities).toHaveBeenCalledTimes(1);
  });

  it('資產資料還沒讀到：不叫人去勾已經勾好的東西', () => {
    render(<DataExportPanel snapshot={null} />);
    expect(screen.getByText('資產資料還沒讀到，還不能匯出')).toBeInTheDocument();
    expect(screen.queryByText(/請至少選擇/)).toBeNull();
  });

  it('全站遮住持股金額時預覽也遮；按「顯示金額」才看得到。報酬率照常', async () => {
    const user = userEvent.setup();
    act(() => setHoldingAmountsHidden(true));
    render(<DataExportPanel snapshot={snapshot} />);
    await user.click(await screen.findByRole('button', { name: /顯示全部 \d+ 個欄位/ }));
    expect(within(peek()).queryByText('590000')).toBeNull();
    expect(within(peek()).getAllByText('9.26')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: '顯示金額' }));
    expect(within(peek()).getByText('590000')).toBeInTheDocument();
  });
});
