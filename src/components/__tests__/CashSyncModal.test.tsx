import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CashSyncModal from '../CashSyncModal';
import { api } from '../../api';
import type { CashSyncPlan, Snapshot } from '../../types';

const plan: CashSyncPlan = {
  ok: true,
  source: 'sinopac',
  sourceLabel: '永豐證券交割戶',
  items: [
    {
      key: 'sinopac:settlement:TWD',
      label: '永豐證券交割戶',
      currency: 'TWD',
      sourceAmount: 150000,
      available: null,
      asOf: null,
      cashId: null,
      institution: null,
      localAmount: null,
      diff: null,
      localDrift: null,
      recentLedger: false,
      action: 'unbound',
      hint: '尚未對應到現金帳戶：可綁到既有帳戶或新增一列',
    },
  ],
  counts: { unbound: 1 },
  actionable: [],
  recommended: [],
  candidates: {
    'sinopac:settlement:TWD': [{ id: 'cash-a', institution: '永豐交割', amount: 100000 }],
  },
};

const updatePlan: CashSyncPlan = {
  ...plan,
  items: [
    {
      ...plan.items[0],
      cashId: 'cash-a',
      institution: '永豐交割',
      localAmount: 100000,
      diff: 50000,
      localDrift: 0,
      action: 'update',
      hint: '',
    },
    {
      ...plan.items[0],
      key: 'sinopac:other',
      label: '另一個',
      cashId: 'cash-b',
      institution: '近期有記帳的',
      localAmount: 1,
      diff: 2,
      localDrift: null,
      recentLedger: true,
      action: 'update',
      hint: '近兩個營業日有連動這個帳戶的記帳',
    },
  ],
  counts: { update: 2 },
  actionable: ['sinopac:settlement:TWD', 'sinopac:other'],
  recommended: ['sinopac:settlement:TWD'],
  candidates: {},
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

describe('CashSyncModal', () => {
  it('unbound account: apply is disabled until a target is chosen, then sends binds only (no amount)', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'cashSyncPlan').mockResolvedValue(plan);
    const applied = vi.spyOn(api, 'cashSyncApply').mockResolvedValue({
      cashSyncResult: { source: 'sinopac', updated: [{ cashId: 'cash-a', key: 'k', label: 'l', before: 1, after: 2 }], created: [], count: 1 },
    } as unknown as Snapshot);
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);

    await waitFor(() => expect(screen.getByRole('button', { name: /套用 0 個帳戶/ })).toBeDisabled());
    await user.selectOptions(screen.getByLabelText('永豐證券交割戶 對應到'), 'cash-a');
    const button = screen.getByRole('button', { name: /套用 1 個帳戶/ });
    expect(button).toBeEnabled();
    await user.click(button);

    await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
    const [source, body] = applied.mock.calls[0];
    expect(source).toBe('sinopac');
    expect(body).toEqual({ keys: ['sinopac:settlement:TWD'], binds: { 'sinopac:settlement:TWD': 'cash-a' }, creates: {} });
    expect(JSON.stringify(body)).not.toContain('150000');
  });

  it('recommended rows are pre-checked; rows with recent ledger activity are not', async () => {
    vi.spyOn(api, 'cashSyncPlan').mockResolvedValue(updatePlan);
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);

    await waitFor(() => expect(screen.getByRole('checkbox', { name: '更新 永豐證券交割戶' })).toBeChecked());
    expect(screen.getByRole('checkbox', { name: '更新 另一個' })).not.toBeChecked();
    expect(screen.getByText('近期有記帳')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /套用 1 個帳戶/ })).toBeEnabled();
  });

  it('shows the source error instead of a plan when the query fails', async () => {
    vi.spyOn(api, 'cashSyncPlan').mockResolvedValue({ ...plan, ok: false, error: '永豐尚未登入', items: [] });
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('永豐尚未登入'));
    expect(screen.getByRole('button', { name: /套用 0 個帳戶/ })).toBeDisabled();
  });
});
