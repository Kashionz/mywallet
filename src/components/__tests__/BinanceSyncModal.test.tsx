import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BinanceSyncModal from '../BinanceSyncModal';
import { api } from '../../api';
import type { BinanceSyncPlan, Snapshot } from '../../types';

const plan: BinanceSyncPlan = {
  ok: true,
  items: [
    { symbol: 'BTC', name: 'BTC', action: 'update', localShares: 0.2, remoteShares: 0.3, otherShares: 0, untaggedShares: 0, avgCost: 30000, removesStock: false, stockDividends: 0 },
    { symbol: 'SOL', name: 'SOL', action: 'add', localShares: 0, remoteShares: 2, otherShares: 0, untaggedShares: 0, avgCost: null, removesStock: false, stockDividends: 0 },
    { symbol: 'ETH', name: 'ETH', action: 'local-only', localShares: 1, remoteShares: null, otherShares: 0, untaggedShares: 0, avgCost: 1000, removesStock: true, stockDividends: 0 },
    { symbol: 'XRP', name: 'XRP', action: 'untagged', localShares: 0, remoteShares: 3, otherShares: 0, untaggedShares: 1, avgCost: null, removesStock: false, stockDividends: 0 },
  ],
  actionable: ['BTC', 'SOL'],
  removable: ['ETH'],
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('BinanceSyncModal', () => {
  it('新幣種須填成本，移除預設不勾，未標記不准同步', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'binanceStatus').mockResolvedValue({ configured: true });
    vi.spyOn(api, 'binancePlan').mockResolvedValue(plan);
    const apply = vi.spyOn(api, 'binanceApply').mockResolvedValue({} as Snapshot);
    render(<BinanceSyncModal version={4} onClose={vi.fn()} onApplied={vi.fn()} />);

    expect(await screen.findByRole('checkbox', { name: '同步 BTC' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '同步 SOL' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '移除 ETH' })).not.toBeChecked();
    expect(screen.queryByRole('checkbox', { name: /XRP/ })).toBeNull();

    await user.click(screen.getByRole('button', { name: '套用 2 種' }));
    expect(await screen.findByText(/請填寫 SOL 的買入成本/)).toBeInTheDocument();
    expect(apply).not.toHaveBeenCalled();

    await user.type(screen.getByRole('spinbutton', { name: 'SOL 買入成本' }), '75');
    await user.click(screen.getByRole('button', { name: '套用 2 種' }));
    await waitFor(() => expect(apply).toHaveBeenCalledWith(['BTC', 'SOL'], { SOL: 75 }, [], 4));
  });

  it('未設定時只存本機金鑰，不把金鑰帶入持倉套用', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'binanceStatus').mockResolvedValue({ configured: false });
    const save = vi.spyOn(api, 'binanceCredentials').mockResolvedValue({ configured: true });
    vi.spyOn(api, 'binancePlan').mockResolvedValue({ ok: true, items: [], actionable: [], removable: [] });
    render(<BinanceSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);

    await user.type(await screen.findByLabelText('API Key'), 'EXAMPLE_KEY');
    await user.type(screen.getByLabelText('Secret Key'), 'EXAMPLE_SECRET');
    await user.click(screen.getByRole('button', { name: '儲存並讀取現貨' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith('EXAMPLE_KEY', 'EXAMPLE_SECRET'));
    expect(api.binancePlan).toHaveBeenCalledTimes(1);
  });
});
