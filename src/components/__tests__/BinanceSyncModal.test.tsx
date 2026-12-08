import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BinanceSyncModal from '../BinanceSyncModal';
import { api } from '../../api';
import type { BinanceSyncPlan, Snapshot } from '../../types';

/** 套用鈕的結果（✓ 已套用／! 未套用）停 1.5 秒才變回原本的字 */
const RESULT_WAIT = { timeout: 3_000 };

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
  it('套用成功後重新讀取完成，保留成功訊息而不是卡在讀取中', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'binanceStatus').mockResolvedValue({ configured: true });
    vi.spyOn(api, 'binancePlan')
      .mockResolvedValueOnce({ ...plan, items: [plan.items[0]!], actionable: ['BTC'], removable: [] })
      .mockResolvedValueOnce({ ok: true, items: [], actionable: [], removable: [] });
    vi.spyOn(api, 'binanceApply').mockResolvedValue({} as Snapshot);
    const applied = vi.fn();
    render(<BinanceSyncModal onClose={vi.fn()} onApplied={applied} />);
    const btc = await screen.findByRole('checkbox', { name: '同步 BTC' });
    expect(btc).not.toBeChecked();
    await user.click(btc);
    await user.click(screen.getByRole('button', { name: '套用 1 種' }));
    await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
    // 套用鈕先變成「✓ 已套用」（名稱也是），約 1.5 秒後變回來
    expect(await screen.findByRole('button', { name: '已套用' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: '套用 0 種' })).toBeDisabled(), RESULT_WAIT);
    expect(screen.getByRole('status')).toHaveTextContent('已同步 1 種，移除 0 種幣安批次。');
    expect(screen.queryByText('正在讀取幣安現貨餘額…')).toBeNull();
  });

  it('新幣種須填成本，移除預設不勾，未標記不准同步', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'binanceStatus').mockResolvedValue({ configured: true });
    vi.spyOn(api, 'binancePlan').mockResolvedValue(plan);
    const apply = vi.spyOn(api, 'binanceApply').mockResolvedValue({} as Snapshot);
    render(<BinanceSyncModal version={4} onClose={vi.fn()} onApplied={vi.fn()} />);

    expect(await screen.findByRole('checkbox', { name: '同步 BTC' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: '同步 SOL' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: '移除 ETH' })).not.toBeChecked();
    expect(screen.queryByRole('checkbox', { name: /XRP/ })).toBeNull();
    expect(screen.getByRole('button', { name: '套用 0 種' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '重新比對' })).toBeNull();
    expect(screen.queryByRole('button', { name: '更換 API Key' })).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: '同步 BTC' }));
    await user.click(screen.getByRole('checkbox', { name: '同步 SOL' }));

    await user.click(screen.getByRole('button', { name: '套用 2 種' }));
    expect(await screen.findByText(/請填寫 SOL 的買入成本/)).toBeInTheDocument();
    expect(apply).not.toHaveBeenCalled();
    // 套用鈕閃一下「! 未套用」（搖一下），然後變回原本的字
    expect(screen.getByRole('button', { name: '未套用' })).toHaveAttribute('data-status', 'error');

    await user.type(screen.getByRole('spinbutton', { name: 'SOL 買入成本' }), '75');
    await user.click(await screen.findByRole('button', { name: '套用 2 種' }, RESULT_WAIT));
    await waitFor(() => expect(apply).toHaveBeenCalledWith(['BTC', 'SOL'], { SOL: 75 }, [], 4));
  });

  it('未設定時導向設定頁，不在同步視窗輸入金鑰或查詢餘額', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'binanceStatus').mockResolvedValue({ configured: false });
    const read = vi.spyOn(api, 'binancePlan');
    const settings = vi.fn();
    render(<BinanceSyncModal onOpenSettings={settings} onClose={vi.fn()} onApplied={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: '前往幣安設定' }));
    expect(settings).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText('API Key')).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it('已套用但重讀差異失敗時，保留套用結果並指出重讀錯誤', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'binanceStatus').mockResolvedValue({ configured: true });
    const read = vi.spyOn(api, 'binancePlan').mockResolvedValueOnce(plan).mockRejectedValueOnce(new Error('讀取逾時'));
    const apply = vi.spyOn(api, 'binanceApply').mockResolvedValue({} as Snapshot);
    render(<BinanceSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);
    await user.click(await screen.findByRole('checkbox', { name: '同步 BTC' }));
    await user.click(screen.getByRole('button', { name: '套用 1 種' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('已同步 1 種，移除 0 種幣安批次。 重新讀取差異失敗：讀取逾時'));
    expect(read).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '取消' })).not.toBeDisabled();
    expect(await screen.findByRole('button', { name: '套用 0 種' }, RESULT_WAIT)).toBeDisabled();
  });

  it('移除完成後保留確認內容直到關閉，焦點回到仍可操作的取消按鈕', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'binanceStatus').mockResolvedValue({ configured: true });
    let finishRead!: (value: BinanceSyncPlan) => void;
    vi.spyOn(api, 'binancePlan').mockResolvedValueOnce(plan)
      .mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
    const apply = vi.spyOn(api, 'binanceApply').mockResolvedValue({} as Snapshot);
    render(<BinanceSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);
    await user.click(await screen.findByRole('checkbox', { name: '移除 ETH' }));
    await user.click(screen.getByRole('button', { name: '套用 1 種' }));
    const confirmation = screen.getByRole('alertdialog', { name: '移除 1 種幣安批次' });
    await user.click(within(confirmation).getByRole('button', { name: '確定移除' }));
    await waitFor(() => expect(finishRead).toBeTypeOf('function'));
    expect(confirmation).toHaveTextContent('ETH：移除幣安 1');
    await act(async () => finishRead({ ok: true, items: [], actionable: [], removable: [] }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    const dialog = screen.getByRole('dialog', { name: '同步庫存' });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '取消' })).toHaveFocus());
    expect(await within(dialog).findByRole('button', { name: '套用 0 種' }, RESULT_WAIT)).toBeDisabled();
    expect(apply).toHaveBeenCalledWith([], {}, ['ETH'], undefined);
  });
});
