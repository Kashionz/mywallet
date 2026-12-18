import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CashSyncModal from '../CashSyncModal';
import { api } from '../../api';
import * as remoteSync from '../../remoteSync';
import type { CashSyncPlan, Snapshot, TdccStatus } from '../../types';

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
  it('遠端套用固定使用比對版本，不跟著背景 snapshot 升版', async () => {
    const user = userEvent.setup();
    vi.spyOn(remoteSync, 'remoteJob').mockResolvedValue({ ...updatePlan, version: 4 });
    const apply = vi.spyOn(remoteSync, 'remoteApply').mockResolvedValue({} as Snapshot);
    const props = { remote: true, version: 4, onClose: vi.fn(), onApplied: vi.fn() };
    const view = render(<CashSyncModal {...props} />);
    await screen.findByRole('button', { name: '套用 1 個項目' });
    view.rerender(<CashSyncModal {...props} version={99} />);
    await user.click(screen.getByRole('button', { name: '套用 1 個項目' }));
    await waitFor(() => expect(apply).toHaveBeenCalledWith('cash.apply', {
      source: 'sinopac', keys: ['sinopac:settlement:TWD'], cardKeys: [], version: 4,
    }, expect.any(Function)));
  });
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

  it('桌機：套用成功但差異沒讀回來，留著結果、清掉舊差異，不能拿舊勾選再套一次', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'cashSyncPlan').mockResolvedValueOnce(updatePlan).mockRejectedValueOnce(new Error('連線中斷')).mockResolvedValue(updatePlan);
    const apply = vi.spyOn(api, 'cashSyncApply').mockResolvedValue({
      cashSyncResult: { source: 'sinopac', updated: [{ cashId: 'cash-a', key: 'k', label: 'l', before: 1, after: 2 }], created: [], count: 1 },
    } as unknown as Snapshot);
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: '套用 1 個項目' }));

    expect(await screen.findByText(/重新讀取差異失敗：連線中斷/)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /^更新/ })).toBeNull();
    for (const b of screen.queryAllByRole('button', { name: /^套用/ })) expect(b).toBeDisabled();
    expect(apply).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '重新查詢' }));
    expect(await screen.findByRole('checkbox', { name: '更新 永豐證券交割戶' })).toBeInTheDocument();
  });

  it('桌機：忽略一個帳戶之後，其他已經勾好的還在', async () => {
    const user = userEvent.setup();
    const both = { ...updatePlan, items: [...updatePlan.items, { ...plan.items[0], key: 'sinopac:new', label: '新帳戶' }], counts: { update: 2, unbound: 1 }, recommended: [] };
    vi.spyOn(api, 'cashSyncPlan').mockResolvedValueOnce(both).mockResolvedValue({ ...both, items: updatePlan.items, counts: { update: 2 } });
    vi.spyOn(api, 'cashSyncIgnore').mockResolvedValue({ ok: true } as never);
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);
    await user.click(await screen.findByRole('checkbox', { name: '更新 另一個' }));
    await user.click(screen.getByRole('button', { name: /忽略/ }));

    await waitFor(() => expect(screen.queryByText('新帳戶')).toBeNull());
    expect(screen.getByRole('checkbox', { name: '更新 另一個' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '更新 永豐證券交割戶' })).not.toBeChecked();
    expect(screen.getByRole('button', { name: '套用 1 個項目' })).toBeEnabled();
  });

  it('富邦證券交割戶是一個來源：切過去就查 fubon', async () => {
    const user = userEvent.setup();
    const planFor = vi.spyOn(api, 'cashSyncPlan').mockResolvedValue(plan);
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);
    await user.click(await screen.findByRole('radio', { name: '富邦證券交割戶' }));
    await waitFor(() => expect(planFor).toHaveBeenCalledWith('fubon'));
  });

  it('集保登入失效：就地輸入密碼重新登入，登入後直接重查', async () => {
    const user = userEvent.setup();
    const needLogin: CashSyncPlan = { ...plan, source: 'tdcc', ok: false, error: '集保的登入已失效：請輸入集保密碼重新登入', errorCode: 'TDCC_NEEDS_VERIFICATION', items: [], candidates: {} };
    const planFor = vi.spyOn(api, 'cashSyncPlan').mockImplementation(async (src) => (src === 'tdcc' && planFor.mock.calls.filter(([s]) => s === 'tdcc').length === 1 ? needLogin : plan));
    const status: TdccStatus = {
      status: 'needs_action', configured: true, hasSession: false, secretStoreAvailable: true, cryptoAvailable: true,
      awaitingOtp: false, otpChannel: null, otpExpiresAt: null, otpResendAvailableAt: null,
      lastSyncAt: null, lastErrorCode: null, lastError: null, lastErrorAt: null,
    };
    vi.spyOn(api, 'tdccStatus').mockResolvedValue(status);
    const connect = vi.spyOn(api, 'tdccConnect').mockResolvedValue({ ...status, status: 'healthy', hasSession: true });
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);
    await user.click(await screen.findByRole('radio', { name: '集保 e 存摺' }));

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('登入已失效'));
    await user.type(await screen.findByLabelText(/集保 e 存摺密碼/), 'secret');
    await user.click(screen.getByRole('button', { name: '登入集保' }));
    await waitFor(() => expect(connect).toHaveBeenCalledWith('', 'secret'));
    await waitFor(() => expect(planFor.mock.calls.filter(([s]) => s === 'tdcc')).toHaveLength(2));
    expect(screen.queryByLabelText(/集保 e 存摺密碼/)).toBeNull();
  });

  it('套用時集保登入才失效（428）：重查一次，出現集保登入區、底部套用列收起來', async () => {
    const user = userEvent.setup();
    const tdccPlan: CashSyncPlan = { ...updatePlan, source: 'tdcc', recommended: ['sinopac:settlement:TWD'] };
    const needLogin: CashSyncPlan = { ...plan, source: 'tdcc', ok: false, error: '集保的登入已失效，請重新登入', errorCode: 'TDCC_NEEDS_VERIFICATION', items: [], candidates: {} };
    let tdccCalls = 0;
    vi.spyOn(api, 'cashSyncPlan').mockImplementation(async (src) => (src === 'tdcc' ? (++tdccCalls === 1 ? tdccPlan : needLogin) : plan));
    vi.spyOn(api, 'tdccStatus').mockResolvedValue({
      status: 'needs_action', configured: true, hasSession: false, secretStoreAvailable: true, cryptoAvailable: true,
      awaitingOtp: false, otpChannel: null, otpExpiresAt: null, otpResendAvailableAt: null,
      lastSyncAt: null, lastErrorCode: null, lastError: null, lastErrorAt: null,
    });
    const { ApiError } = await import('../../api');
    vi.spyOn(api, 'cashSyncApply').mockRejectedValue(new ApiError('集保的登入已失效，請重新登入', 428));
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);
    await user.click(await screen.findByRole('radio', { name: '集保 e 存摺' }));
    await user.click(await screen.findByRole('button', { name: /套用 1 個項目/ }));

    expect(await screen.findByRole('button', { name: '登入集保' })).toBeInTheDocument();
    expect(screen.getByLabelText(/集保 e 存摺密碼/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /套用 \d+ 個項目/ })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the source error instead of a plan when the query fails', async () => {
    vi.spyOn(api, 'cashSyncPlan').mockResolvedValue({ ...plan, ok: false, error: '永豐尚未登入', items: [] });
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('永豐尚未登入'));
    expect(screen.getByRole('button', { name: /套用 0 個項目/ })).toBeDisabled();
  });
});

describe('CashSyncModal · 玉山（需要密碼的來源）', () => {
  const needQuery: CashSyncPlan = { ...plan, source: 'esun', ok: false, error: '請重新輸入密碼查詢', errorCode: 'ESUN_NEEDS_IDENTITY', needsCredentials: true, items: [], candidates: {} };
  const esunPlan: CashSyncPlan = {
    ...plan,
    source: 'esun',
    items: [{ ...plan.items[0], key: 'esun:9012:TWD:abcd', label: '玉山銀行 薪轉 …9012' }],
    candidates: { 'esun:9012:TWD:abcd': [{ id: 'cash-a', institution: '玉山活存', amount: 100 }] },
    cards: {
      source: 'esun',
      items: [
        {
          key: 'esun:card:TWD',
          label: '玉山銀行信用卡',
          currency: 'TWD',
          sourceAmount: 8000,
          statementAmount: 10000,
          minimumPayment: 800,
          paymentDueDate: '2026-08-05',
          billingPeriod: '2026-07',
          liabilityId: 'lia-a',
          institution: '玉山卡',
          localAmount: 5000,
          diff: 3000,
          action: 'update',
          hint: '',
        },
      ],
      counts: { update: 1 },
      actionable: ['esun:card:TWD'],
      recommended: ['esun:card:TWD'],
      candidates: {},
    },
  };

  it('card bills unavailable: deposits still listed, the card section explains why', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'cashSyncPlan').mockImplementation(async (src) => (src === 'esun' ? needQuery : plan));
    vi.spyOn(api, 'cashSyncQuery').mockResolvedValue({
      ...esunPlan,
      cards: undefined,
      cardsError: '這次查不到玉山信用卡帳單（TIMEOUT），存款照常更新',
    });
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);
    await user.click(await screen.findByRole('radio', { name: '玉山銀行' }));
    await user.type(await screen.findByLabelText('身分證字號'), 'a123456789');
    await user.type(screen.getByLabelText('網銀使用者名稱'), 'user01');
    await user.type(screen.getByLabelText(/網銀密碼/), 'secret');
    await user.click(screen.getByRole('button', { name: '登入並查詢' }));
    expect((await screen.findAllByText(/玉山銀行 薪轉/)).length).toBeGreaterThan(0);
    expect(screen.getByText(/查不到玉山信用卡帳單/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('lists notes from the source with the other notes', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'cashSyncPlan').mockImplementation(async (src) => (src === 'esun' ? needQuery : plan));
    vi.spyOn(api, 'cashSyncQuery').mockResolvedValue({ ...esunPlan, notes: ['本期剩餘應繳是估計值'] });
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);
    await user.click(await screen.findByRole('radio', { name: '玉山銀行' }));
    await user.type(await screen.findByLabelText('身分證字號'), 'a123456789');
    await user.type(screen.getByLabelText('網銀使用者名稱'), 'user01');
    await user.type(screen.getByLabelText(/網銀密碼/), 'secret');
    await user.click(screen.getByRole('button', { name: '登入並查詢' }));
    const notes = await screen.findByRole('list', { name: '套用前須知' });
    expect(notes).toHaveTextContent('本期剩餘應繳是估計值');
  });

  it('asks for credentials, sends them once, then applies card keys alongside cash', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'cashSyncPlan').mockImplementation(async (src) => (src === 'esun' ? needQuery : plan));
    const query = vi.spyOn(api, 'cashSyncQuery').mockResolvedValue(esunPlan);
    const applied = vi.spyOn(api, 'cashSyncApply').mockResolvedValue({
      cashSyncResult: { source: 'esun', updated: [], created: [], count: 0 },
      cardSyncResult: { source: 'esun', updated: [{ liabilityId: 'lia-a', key: 'k', label: 'l', before: 5000, after: 8000 }], created: [], count: 1 },
    } as unknown as Snapshot);
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);

    await user.click(await screen.findByRole('radio', { name: '玉山銀行' }));
    // 第一次使用：身分欄位直接列出來；「請輸入」是提示（status），不是紅字錯誤（alert）
    expect(await screen.findByRole('status')).toHaveTextContent('請重新輸入密碼查詢');
    expect(screen.queryByRole('alert')).toBeNull();
    // 還沒登入：沒有東西可套用，底部的說明與取消／套用都不出現
    expect(screen.queryByRole('button', { name: /套用/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '取消' })).toBeNull();
    expect(screen.queryByText(/信用卡只更新本期應繳/)).toBeNull();
    await user.type(await screen.findByLabelText('身分證字號'), 'a123456789');
    await user.type(screen.getByLabelText('網銀使用者名稱'), 'user01');
    const pw = screen.getByLabelText(/網銀密碼/);
    await user.type(pw, 'secret');
    await user.click(screen.getByRole('button', { name: '登入並查詢' }));

    await waitFor(() => expect(query).toHaveBeenCalledWith('esun', { password: 'secret', userId: 'A123456789', account: 'user01', confirm: false }));
    // 查詢成功後密碼欄消失（表單收起）
    await waitFor(() => expect(screen.queryByLabelText(/網銀密碼/)).toBeNull());
    expect(screen.getByText(/信用卡只更新本期應繳/)).toBeInTheDocument();
    // 卡片列預設勾選；現金列還沒對應
    expect(screen.getByRole('checkbox', { name: '更新 玉山銀行信用卡' })).toBeChecked();
    await user.click(screen.getByRole('button', { name: /套用 1 個項目/ }));
    await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
    const body = applied.mock.calls[0][1];
    expect(body.keys).toEqual([]);
    expect(body.cardKeys).toEqual(['esun:card:TWD']);
    expect(JSON.stringify(body)).not.toContain('secret');
  });

  it('同步負債：只列有信用卡的銀行、停在綁過卡的那家；只顯示與套用卡片', async () => {
    const user = userEvent.setup();
    const planFor = vi.spyOn(api, 'cashSyncPlan').mockResolvedValue(esunPlan);
    const applied = vi.spyOn(api, 'cashSyncApply').mockResolvedValue({} as Snapshot);
    render(
      <CashSyncModal
        target="liabilities"
        liabilityLinks={{ 'lia-a': { source: 'esun', key: 'esun:card:TWD', label: '玉山銀行信用卡', state: 'active', lastSyncedAt: null, lastAppliedAmount: null } }}
        onClose={vi.fn()}
        onApplied={vi.fn()}
      />,
    );
    expect(screen.getByRole('dialog', { name: '同步負債' })).toBeInTheDocument();
    expect(screen.getAllByRole('radio').map((r) => r.textContent)).toEqual(['玉山銀行', '國泰世華']);
    expect(screen.getByRole('radio', { name: '玉山銀行' })).toBeChecked();
    await waitFor(() => expect(planFor).toHaveBeenCalledWith('esun'));
    // 現金那張表不出現，卡片照常
    expect(await screen.findByRole('checkbox', { name: '更新 玉山銀行信用卡' })).toBeChecked();
    expect(screen.queryByText(/玉山銀行 薪轉/)).toBeNull();
    await user.click(screen.getByRole('button', { name: /套用 1 個項目/ }));
    await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
    expect(applied.mock.calls[0][1].keys).toEqual([]);
    expect(applied.mock.calls[0][1].cardKeys).toEqual(['esun:card:TWD']);
  });

  it('切換銀行：查詢回來之前不會閃出固定高度與底部列', async () => {
    const user = userEvent.setup();
    let resolveCathay: (p: CashSyncPlan) => void = () => {};
    vi.spyOn(api, 'cashSyncPlan').mockImplementation((src) =>
      src === 'cathay' ? new Promise<CashSyncPlan>((r) => (resolveCathay = r)) : Promise.resolve(needQuery),
    );
    render(<CashSyncModal target="liabilities" onClose={vi.fn()} onApplied={vi.fn()} />);
    const dialog = await screen.findByRole('dialog', { name: '同步負債' });
    const card = () => dialog.closest('[style]') as HTMLElement | null ?? dialog;
    await screen.findByLabelText(/網銀密碼/);
    const settled = () => {
      expect(screen.queryByRole('button', { name: /套用/ })).toBeNull();
      // 同步負債登入前只剩信用卡那條，不講 → 整塊須知都不畫
      expect(screen.queryByRole('list', { name: '套用前須知' })).toBeNull();
      expect(card().style.height).toBe('');
    };
    settled();
    await user.click(screen.getByRole('radio', { name: '國泰世華' }));
    // 國泰的查詢還在路上
    settled();
    resolveCathay({ ...needQuery, source: 'cathay', errorCode: 'CATHAY_NEEDS_QUERY' });
    await screen.findByLabelText(/網銀密碼/);
    settled();
  });

  it('confirm-required keeps the password and resends with confirm=true', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'cashSyncPlan').mockImplementation(async (src) => (src === 'esun' ? { ...needQuery, errorCode: 'ESUN_NEEDS_QUERY' } : plan));
    const query = vi
      .spyOn(api, 'cashSyncQuery')
      .mockResolvedValueOnce({ ...needQuery, errorCode: 'ESUN_CONFIRM_REQUIRED', error: '另一個裝置登入中，要繼續嗎？' })
      .mockResolvedValueOnce(esunPlan);
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);
    await user.click(await screen.findByRole('radio', { name: '玉山銀行' }));
    await user.type(await screen.findByLabelText(/網銀密碼/), 'secret');
    await user.click(screen.getByRole('button', { name: '登入並查詢' }));
    await user.click(await screen.findByRole('button', { name: '確認並繼續' }));
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    expect(query.mock.calls[1][1]).toMatchObject({ password: 'secret', confirm: true });
  });
});

describe('CashSyncModal · 國泰（驗證碼）', () => {
  const needIdentity: CashSyncPlan = { ...plan, source: 'cathay', ok: false, error: '第一次使用請輸入身分證字號、網銀用戶代號與密碼', errorCode: 'CATHAY_NEEDS_IDENTITY', needsCredentials: true, items: [], candidates: {} };
  const step = (errorCode: string, error: string, extra: CashSyncPlan['errorExtra'] = {}): CashSyncPlan => ({ ...needIdentity, errorCode, error, errorExtra: extra });
  const done: CashSyncPlan = {
    ...plan,
    source: 'cathay',
    items: [{ ...plan.items[0], key: 'cathay:9012:TWD:abcd', label: '國泰世華 活期儲蓄存款 …9012' }],
    candidates: {},
  };

  it('國泰畫面讀不到前四碼：只要輸入 6 位數字，不出現英文欄位', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'cashSyncPlan').mockImplementation(async (src) => (src === 'cathay' ? step('CATHAY_OTP_REQUIRED', '國泰Email驗證碼已寄出，請輸入驗證碼的 6 位數字', { otpChannel: 'email', otpPrefix: null }) : plan));
    const query = vi.spyOn(api, 'cashSyncQuery').mockResolvedValue(done);
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);
    await user.click(await screen.findByRole('radio', { name: '國泰世華' }));
    const digits = await screen.findByRole('textbox', { name: '驗證碼後六碼數字' });
    expect(screen.queryByRole('textbox', { name: '國泰畫面上的前四碼' })).toBeNull();
    expect(screen.getByText(/前面的英文不用輸入/)).toBeInTheDocument();
    await user.type(digits, '123456');
    await user.click(screen.getByRole('button', { name: '送出驗證碼' }));
    expect(query.mock.calls[0][1]).toEqual({ otp: '123456', trustDevice: false });
  });

  it('password → pick SMS → wrong code → right code with trust; no password resent', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'cashSyncPlan').mockImplementation(async (src) => (src === 'cathay' ? needIdentity : plan));
    const query = vi
      .spyOn(api, 'cashSyncQuery')
      .mockResolvedValueOnce(step('CATHAY_OTP_CHANNEL', '國泰要求驗證這台電腦：選擇要把驗證碼寄到 Email 還是手機簡訊'))
      .mockResolvedValueOnce(step('CATHAY_OTP_REQUIRED', '國泰簡訊驗證碼已寄出：核對開頭是 ABCD，輸入後面 6 位數字', { otpChannel: 'sms', otpPrefix: 'ABCD' }))
      .mockResolvedValueOnce(step('CATHAY_OTP_INVALID', '驗證碼錯誤；可以再輸入一次', { otpChannel: 'sms', otpPrefix: 'ABCD' }))
      .mockResolvedValueOnce(done);
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);

    await user.click(await screen.findByRole('radio', { name: '國泰世華' }));
    await user.type(await screen.findByLabelText('身分證字號'), 'a123456789');
    await user.type(screen.getByLabelText('網銀用戶代號'), 'user01');
    await user.type(screen.getByLabelText(/網銀密碼/), 'secret');
    await user.click(screen.getByRole('button', { name: '登入並查詢' }));

    // 選寄送方式：密碼表單收起來，是提示不是錯誤
    const channels = await screen.findByRole('group', { name: '驗證碼寄送方式' });
    expect(screen.queryByLabelText(/網銀密碼/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    // 驗證到一半也還沒登入：底部操作列不出現
    expect(screen.queryByRole('button', { name: /套用/ })).toBeNull();
    await user.click(within(channels).getByRole('button', { name: '寄到手機簡訊' }));
    expect(query.mock.calls[1][1]).toEqual({ otpChannel: 'sms' });

    // 輸入驗證碼：信任裝置預設不勾
    const trust = await screen.findByRole('checkbox', { name: /加入國泰的信任裝置/ });
    expect(trust).not.toBeChecked();
    // 前四碼是國泰畫面上讀出來的，唯讀，只給你核對
    const shown = screen.getByRole('textbox', { name: '國泰畫面上的前四碼' });
    expect(shown).toHaveValue('ABCD');
    expect(shown).toHaveAttribute('readonly');
    expect(screen.getAllByTestId('cathay-otp-digit')).toHaveLength(6);
    await user.type(screen.getByRole('textbox', { name: '驗證碼後六碼數字' }), '111111');
    await user.click(screen.getByRole('button', { name: '送出驗證碼' }));
    expect(query.mock.calls[2][1]).toEqual({ otp: '111111', trustDevice: false });
    expect(await screen.findByRole('alert')).toHaveTextContent('驗證碼錯誤');

    // 錯了還在同一步，可以再輸入；這次勾信任裝置
    const digits = screen.getByRole('textbox', { name: '驗證碼後六碼數字' });
    await user.clear(digits);
    await user.click(digits);
    // 貼上舊的那封（前四碼不同）：擋下來並說明
    await user.paste('ZZZZ-999999');
    expect(screen.getByText(/可能是之前寄的舊驗證碼/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '送出驗證碼' })).toBeDisabled();
    await user.clear(digits);
    await user.paste('ABCD-222222');
    expect(digits).toHaveValue('222222');
    await user.click(screen.getByRole('checkbox', { name: /加入國泰的信任裝置/ }));
    await user.click(screen.getByRole('button', { name: '送出驗證碼' }));
    expect(query.mock.calls[3][1]).toEqual({ otp: '222222', trustDevice: true });
    expect((await screen.findAllByText(/國泰世華 活期儲蓄存款/)).length).toBeGreaterThan(0);
    expect(screen.queryByRole('textbox', { name: '驗證碼後六碼數字' })).toBeNull();
    expect(screen.getByRole('button', { name: /套用 \d+ 個項目/ })).toBeInTheDocument();
    // 只有第一次送了密碼
    expect(query.mock.calls.filter((c) => 'password' in c[1])).toHaveLength(1);
  });
});

describe('CashSyncModal · 國泰（送出前擋下一定會錯的密碼）', () => {
  const needQuery: CashSyncPlan = { ...plan, source: 'cathay', ok: false, error: '輸入網銀密碼，查詢國泰世華的存款與信用卡', errorCode: 'CATHAY_NEEDS_QUERY', needsCredentials: true, items: [], candidates: {} };

  it('symbols in the password are refused before anything is sent; identity can be re-entered', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'cashSyncPlan').mockImplementation(async (src) => (src === 'cathay' ? needQuery : plan));
    const query = vi.spyOn(api, 'cashSyncQuery').mockResolvedValue(needQuery);
    render(<CashSyncModal onClose={vi.fn()} onApplied={vi.fn()} />);
    await user.click(await screen.findByRole('radio', { name: '國泰世華' }));

    // 身分已經存過：只問密碼，但可以改身分
    expect(screen.queryByLabelText('身分證字號')).toBeNull();
    await user.type(await screen.findByLabelText(/網銀密碼/), 'abc!123');
    expect(screen.getByLabelText(/網銀密碼/)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/只收英文與數字/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '登入並查詢' })).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(query).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText(/網銀密碼/));
    await user.type(screen.getByLabelText(/網銀密碼/), 'abc123');
    await user.click(screen.getByRole('button', { name: '更換身分證字號／用戶代號' }));
    await user.type(screen.getByLabelText('身分證字號'), 'a123456789');
    await user.type(screen.getByLabelText('網銀用戶代號'), 'newuser');
    await user.click(screen.getByRole('button', { name: '登入並查詢' }));
    expect(query).toHaveBeenCalledWith('cathay', expect.objectContaining({ password: 'abc123', userId: 'A123456789', account: 'newuser' }));
  });
});
