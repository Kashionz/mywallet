import { render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { api } from '../../api';
import CashSyncModal from '../CashSyncModal';
import BinanceSyncModal from '../BinanceSyncModal';

afterEach(() => vi.restoreAllMocks());

describe('遠端同步的憑證邊界', () => {
  it('玉山／國泰需要登入時只提示 Windows，不出現密碼／OTP 表單', async () => {
    const create = vi.spyOn(api, 'createJob').mockResolvedValue({ id: 'j', kind: 'cash.plan', payload: {},
      status: 'done', error: '', createdAt: null, startedAt: null, finishedAt: null,
      result: { ok: false, source: 'esun', errorCode: 'ESUN_NEEDS_QUERY', error: '請在 Windows 查詢',
        needsCredentials: true, items: [], recommended: [], counts: {}, actionable: [], candidates: {} } });
    const local = vi.spyOn(api, 'cashSyncPlan');
    render(<CashSyncModal remote version={1} target="liabilities" onClose={() => {}} onApplied={() => {}} />);
    await screen.findByText('請在 Windows 查詢');
    expect(create).toHaveBeenCalledWith('cash.plan', { source: 'esun' });
    expect(local).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('網銀密碼')).toBeNull();
    expect(screen.queryByRole('form', { name: '銀行登入' })).toBeNull();
  });

  it('遠端幣安查詢走指令佇列，未設定時引導 Windows 設定', async () => {
    const create = vi.spyOn(api, 'createJob').mockResolvedValue({ id: 'j', kind: 'binance.status', payload: {},
      status: 'done', error: '', createdAt: null, startedAt: null, finishedAt: null, result: { configured: false } });
    const local = vi.spyOn(api, 'binanceStatus');
    render(<BinanceSyncModal remote version={1} onClose={() => {}} onApplied={() => {}} />);
    await waitFor(() => expect(create).toHaveBeenCalledWith('binance.status', {}));
    expect(local).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '前往幣安設定' })).toBeNull();
    expect(screen.getByText(/Windows 已設定/)).toBeInTheDocument();
  });
});
