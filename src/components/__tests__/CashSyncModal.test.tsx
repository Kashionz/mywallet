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

    await waitFor(() => expect(screen.getByRole('button', { name: /套用 0 個項目/ })).toBeDisabled());
    await user.selectOptions(screen.getByLabelText('永豐證券交割戶 對應到'), 'cash-a');
    const button = screen.getByRole('button', { name: /套用 1 個項目/ });
    expect(button).toBeEnabled();
    await user.click(button);

    await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
    const [source, body] = applied.mock.calls[0];
    expect(source).toBe('sinopac');
    expect(body).toEqual({ keys: ['sinopac:settlement:TWD'], binds: { 'sinopac:settlement:TWD': 'cash-a' }, creates: {}, cardKeys: [], cardBinds: {}, cardCreates: {} });
    expect(JSON.stringify(body)).not.toContain('150000');
  });

  it('recommended rows are pre-checked; rows with recent ledger activity are not', async () => {
    vi.spyOn(api, 'cashSyncPlan').mockResolvedValue(updatePlan);
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);

    await waitFor(() => expect(screen.getByRole('checkbox', { name: '更新 永豐證券交割戶' })).toBeChecked());
    expect(screen.getByRole('checkbox', { name: '更新 另一個' })).not.toBeChecked();
    expect(screen.getByText('近期有記帳')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /套用 1 個項目/ })).toBeEnabled();
  });

  it('shows the source error instead of a plan when the query fails', async () => {
    vi.spyOn(api, 'cashSyncPlan').mockResolvedValue({ ...plan, ok: false, error: '永豐尚未登入', items: [] });
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('永豐尚未登入'));
    expect(screen.getByRole('button', { name: /套用 0 個項目/ })).toBeDisabled();
  });
});

describe('CashSyncModal · 中信（需要密碼的來源）', () => {
  const needQuery: CashSyncPlan = { ...plan, source: 'ctbc', ok: false, error: '請重新輸入密碼查詢', errorCode: 'CTBC_NEEDS_IDENTITY', needsCredentials: true, items: [], candidates: {} };
  const ctbcPlan: CashSyncPlan = {
    ...plan,
    source: 'ctbc',
    items: [{ ...plan.items[0], key: 'ctbc:9012:TWD:abcd', label: '中國信託 日常 …9012' }],
    candidates: { 'ctbc:9012:TWD:abcd': [{ id: 'cash-a', institution: '中信活存', amount: 100 }] },
    cards: {
      source: 'ctbc',
      items: [
        {
          key: 'ctbc:card:TWD',
          label: '中國信託信用卡',
          currency: 'TWD',
          sourceAmount: 8000,
          statementAmount: 10000,
          minimumPayment: 800,
          paymentDueDate: '2026-08-05',
          billingPeriod: '2026-07',
          liabilityId: 'lia-a',
          institution: '中信卡',
          localAmount: 5000,
          diff: 3000,
          action: 'update',
          hint: '',
        },
      ],
      counts: { update: 1 },
      actionable: ['ctbc:card:TWD'],
      recommended: ['ctbc:card:TWD'],
      candidates: {},
    },
  };

  it('asks for credentials, sends them once, then applies card keys alongside cash', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'cashSyncPlan').mockImplementation(async (src) => (src === 'ctbc' ? needQuery : plan));
    const query = vi.spyOn(api, 'cashSyncQuery').mockResolvedValue(ctbcPlan);
    const applied = vi.spyOn(api, 'cashSyncApply').mockResolvedValue({
      cashSyncResult: { source: 'ctbc', updated: [], created: [], count: 0 },
      cardSyncResult: { source: 'ctbc', updated: [{ liabilityId: 'lia-a', key: 'k', label: 'l', before: 5000, after: 8000 }], created: [], count: 1 },
    } as unknown as Snapshot);
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);

    await user.click(await screen.findByRole('radio', { name: '中國信託' }));
    await user.type(await screen.findByLabelText('身分證字號'), 'a123456789');
    await user.type(screen.getByLabelText('網銀使用者代號'), 'user01');
    const pw = screen.getByLabelText(/網銀密碼/);
    await user.type(pw, 'secret');
    await user.click(screen.getByRole('button', { name: '登入並查詢' }));

    await waitFor(() => expect(query).toHaveBeenCalledWith('ctbc', { password: 'secret', userId: 'A123456789', account: 'user01', confirm: false }));
    // 查詢成功後密碼欄消失（表單收起）
    await waitFor(() => expect(screen.queryByLabelText(/網銀密碼/)).toBeNull());
    // 卡片列預設勾選；現金列還沒對應
    expect(screen.getByRole('checkbox', { name: '更新 中國信託信用卡' })).toBeChecked();
    await user.click(screen.getByRole('button', { name: /套用 1 個項目/ }));
    await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
    const body = applied.mock.calls[0][1];
    expect(body.keys).toEqual([]);
    expect(body.cardKeys).toEqual(['ctbc:card:TWD']);
    expect(JSON.stringify(body)).not.toContain('secret');
  });

  it('confirm-required keeps the password and resends with confirm=true', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'cashSyncPlan').mockImplementation(async (src) => (src === 'ctbc' ? { ...needQuery, errorCode: 'CTBC_NEEDS_QUERY' } : plan));
    const query = vi
      .spyOn(api, 'cashSyncQuery')
      .mockResolvedValueOnce({ ...needQuery, errorCode: 'CTBC_CONFIRM_REQUIRED', error: '另一個裝置登入中，要繼續嗎？' })
      .mockResolvedValueOnce(ctbcPlan);
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);
    await user.click(await screen.findByRole('radio', { name: '中國信託' }));
    await user.type(await screen.findByLabelText(/網銀密碼/), 'secret');
    await user.click(screen.getByRole('button', { name: '登入並查詢' }));
    await user.click(await screen.findByRole('button', { name: '確認並繼續' }));
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    expect(query.mock.calls[1][1]).toMatchObject({ password: 'secret', confirm: true });
  });
});
