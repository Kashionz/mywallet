import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TdccReconcileModal from '../TdccReconcileModal';
import { api } from '../../api';
import type { TdccReconcile } from '../../types';

const report: TdccReconcile = {
  ok: true,
  rows: [
    { brokerNo: '9A92', brokerName: '永豐金證券', broker: 'sinopac', symbol: '2330', name: '台積電', securityType: 'stock', tdccShares: 1000, localShares: 1000, untaggedShares: 0, recentTrade: false, status: 'match' },
    { brokerNo: '8880', brokerName: '國泰綜合證券', broker: '', symbol: '2603', name: '長榮', securityType: 'stock', tdccShares: 3000, localShares: null, untaggedShares: 0, recentTrade: false, status: 'unmapped-broker' },
  ],
  counts: { match: 1, 'unmapped-broker': 1 },
  brokers: [
    { brokerNo: '9A92', brokerName: '永豐金證券', broker: 'sinopac', brokerLabel: '永豐', suggested: '' },
    { brokerNo: '8880', brokerName: '國泰綜合證券', broker: '', brokerLabel: '', suggested: 'cathay' },
  ],
  brokerOptions: [
    { code: 'sinopac', label: '永豐' },
    { code: 'cathay', label: '國泰' },
  ],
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
});

describe('TdccReconcileModal', () => {
  it('pre-fills the suggested broker mapping and saves it without touching holdings', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'tdccReconcile').mockResolvedValue(report);
    const save = vi.spyOn(api, 'tdccBrokerMap').mockResolvedValue({ ok: true, map: { '9A92': 'sinopac', '8880': 'cathay' } });
    render(<TdccReconcileModal onClose={vi.fn()} onOpenTdccSettings={vi.fn()} />);

    const select = (await screen.findByLabelText('8880 對應的券商')) as HTMLSelectElement;
    expect(select.value).toBe('cathay'); // 後端用名稱猜的建議先帶入
    await user.click(screen.getByRole('button', { name: '儲存對應並重新比對' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ '9A92': 'sinopac', '8880': 'cathay' }));
    // 沒有任何套用鈕
    expect(screen.queryByRole('button', { name: /套用/ })).toBeNull();
  });

  it('offers the settings link when TDCC is not connected', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'tdccReconcile').mockRejectedValue(new Error('集保尚未連線，請到設定 › 集保 e 存摺 完成驗證'));
    const openSettings = vi.fn();
    render(<TdccReconcileModal onClose={vi.fn()} onOpenTdccSettings={openSettings} />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('集保尚未連線'));
    await user.click(screen.getByRole('button', { name: '前往設定' }));
    expect(openSettings).toHaveBeenCalled();
  });
});
