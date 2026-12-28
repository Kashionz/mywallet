import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SyncModal from '../SyncModal';
import { api } from '../../api';
import type { Snapshot, SyncPlan } from '../../types';

const plan = {
  ok: true,
  provider: 'sinopac',
  providerLabel: '永豐',
  items: [
    { symbol: '2330', name: '台積電', action: 'update', local: { shares: 500, avgCost: 1150 }, broker: { shares: 600, avgCost: 1160 }, otherShares: 0, untaggedShares: 0, dividends: null },
  ],
  counts: {},
  actionable: ['2330'],
  recommended: ['2330'],
  removable: [],
  needsTagging: [],
  balance: null,
} as unknown as SyncPlan;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SyncModal（桌機）：套用成功、差異沒讀回來', () => {
  for (const [label, again] of [
    ['請求失敗', () => Promise.reject(new Error('連線中斷'))],
    ['後端回 ok: false', () => Promise.resolve({ ...plan, ok: false, error: '連線中斷', items: [], actionable: [] } as SyncPlan)],
  ] as const) {
    it(`${label}：留著「已同步」，舊差異與勾選清掉，不能再套一次`, async () => {
      const user = userEvent.setup();
      vi.spyOn(api, 'syncPlan').mockResolvedValueOnce(plan).mockImplementationOnce(again).mockResolvedValue(plan);
      const apply = vi.spyOn(api, 'syncApply').mockResolvedValue({ syncResult: { count: 1 } } as unknown as Snapshot);
      render(<SyncModal onClose={vi.fn()} onApplied={vi.fn()} />);
      await user.click(await screen.findByRole('checkbox', { name: /台積電/ }));
      await user.click(screen.getByRole('button', { name: /^套用/ }));

      expect(await screen.findByText('已同步 1 檔。重新讀取差異失敗：連線中斷')).toBeInTheDocument();
      expect(screen.queryByRole('checkbox', { name: /台積電/ })).toBeNull();
      for (const b of screen.queryAllByRole('button', { name: /^套用/ })) expect(b).toBeDisabled();
      expect(apply).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole('button', { name: '重新查詢' }));
      expect(await screen.findByRole('checkbox', { name: /台積電/ })).not.toBeChecked();
    });
  }
});
