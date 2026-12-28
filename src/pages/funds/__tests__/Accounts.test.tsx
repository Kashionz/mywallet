import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { designData, DESIGN_IDS } from '../../../../e2e/fixtures/design-data';
import type { Ledger } from '../../../hooks/useLedger';
import { setTotalsHidden } from '../../../privacy';
import type { CashLinkInfo, Snapshot, TdccStatus } from '../../../types';
import MobileAccounts from '../../mobile/MobileAccounts';
import AccountsPage from '../AccountsPage';
import { syncAgo, syncSources } from '../syncSources';

const api = vi.hoisted(() => ({ tdccStatus: vi.fn(), brokers: vi.fn() }));
vi.mock('../../../api', async (orig) => ({ ...(await orig<typeof import('../../../api')>()), api }));

const NOW = new Date(2026, 8, 22, 12, 0, 0);
const nowSec = NOW.getTime() / 1000;
const CASH = DESIGN_IDS.cash;

const link = (source: CashLinkInfo['source'], ago: number | null): CashLinkInfo => ({
  source,
  key: `${source}:x`,
  label: source,
  state: 'active',
  lastSyncedAt: ago === null ? null : nowSec - ago,
  lastAppliedAmount: null,
});

const base: Snapshot = structuredClone(designData.snapshot);
/** 本機後端：永豐交割戶綁永豐、國泰活存綁國泰網銀、台新綁集保；現金沒綁 */
const local: Snapshot = {
  ...base,
  cashLinks: {
    [CASH.sinopac]: link('sinopac', 3 * 3600),
    [CASH.cathay]: link('cathay', 2 * 86_400),
    [CASH.taishin]: link('tdcc', 20 * 60),
  },
};

const tdcc = (status: TdccStatus['status']): TdccStatus => ({
  status,
  configured: status !== 'unconfigured',
  hasSession: status === 'healthy',
  secretStoreAvailable: true,
  cryptoAvailable: true,
  awaitingOtp: status === 'awaiting_otp',
  otpChannel: null,
  otpExpiresAt: null,
  otpResendAvailableAt: null,
  lastSyncAt: null,
  lastErrorCode: null,
  lastError: null,
  lastErrorAt: null,
});

function ledger<T>(data: T): Ledger<T> {
  return { data, error: '', notice: '', setNotice: vi.fn(), reload: vi.fn().mockResolvedValue(undefined) };
}

/** 手機錢包裡的卡（不含攤開那張右上角的編輯鈕） */
const bankCards = () => within(screen.getByRole('list', { name: '帳戶' })).getAllByRole('button').filter((b) => b.classList.contains('mx-bank'));

function props(over: Record<string, unknown> = {}) {
  return {
    snap: local,
    canEdit: true,
    canBroker: true,
    canRemoteSync: false,
    apply: vi.fn(),
    open: vi.fn(),
    ask: vi.fn(),
    handleConflict: vi.fn().mockResolvedValue(false),
    goto: vi.fn(),
    trades: ledger(designData.trades!),
    repayments: ledger(designData.repayments!),
    fx: ledger(designData.fxTransfers!),
    cashId: CASH.taishin as string | null,
    onCashId: vi.fn(),
    onSelect: vi.fn(),
    notify: vi.fn(),
    onError: vi.fn(),
    reloadSnapshot: vi.fn().mockResolvedValue(undefined),
    ...over,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  api.tdccStatus.mockReset().mockResolvedValue(tdcc('needs_action'));
  api.brokers.mockReset().mockResolvedValue({ suggestions: [] });
});

afterEach(() => {
  cleanup();
  setTotalsHidden(false);
  vi.useRealTimers();
});

describe('syncSources', () => {
  it('syncAgo：剛剛／分鐘／小時／天，一週以上寫日期；沒同步過寫「尚未同步」', () => {
    const ms = NOW.getTime();
    expect(syncAgo(nowSec - 10, ms)).toBe('剛剛');
    expect(syncAgo(nowSec - 12 * 60, ms)).toBe('12 分鐘前');
    expect(syncAgo(nowSec - 3 * 3600, ms)).toBe('3 小時前');
    expect(syncAgo(nowSec - 2 * 86_400, ms)).toBe('2 天前');
    expect(syncAgo(new Date(2026, 8, 1, 9).getTime() / 1000, ms)).toBe('09/01');
    expect(syncAgo(null, ms)).toBe('尚未同步');
  });

  it('只列綁過的來源，照固定順序；券商看登入、集保看連線、網銀每次登入', () => {
    const rows = syncSources(local, tdcc('needs_action'));
    expect(rows.map((r) => r.code)).toEqual(['sinopac', 'tdcc', 'cathay']);
    expect(rows[0]).toMatchObject({ linked: ['永豐證券'], status: { tone: 'ok', text: '已登入', action: 'sync' } });
    expect(rows[1]!.status).toMatchObject({ tone: 'warn', text: '需要重新登入', action: 'tdccLogin', actionLabel: '重新登入' });
    expect(rows[2]!.status).toMatchObject({ tone: 'muted', action: 'sync' });
    // 富邦沒登入：綁了才列，動作是去券商連線
    const fubon = syncSources({ ...local, cashLinks: { [CASH.sinopac]: link('fubon', null) } }, null);
    expect(fubon[0]!.status).toMatchObject({ tone: 'warn', text: '尚未登入', action: 'brokerLogin' });
    // 集保設定過但還沒綁任何帳戶：一樣列出來（登入失效是最常要處理的事）
    expect(syncSources({ ...base, cashLinks: {} }, tdcc('healthy')).map((r) => r.code)).toEqual(['tdcc']);
    expect(syncSources({ ...base, cashLinks: {} }, tdcc('unconfigured'))).toEqual([]);
  });
});

describe('帳戶 › 帳戶與同步（桌機）', () => {
  it('摘要列：現金總額、帳戶數、最近同步；主動作是同步帳戶', async () => {
    const p = props();
    render(<AccountsPage {...p} />);
    const summary = screen.getByRole('region', { name: '現金總額' });
    expect(summary).toHaveTextContent('NT$500,000');
    expect(summary).toHaveTextContent('4 個');
    expect(summary).toHaveTextContent('20 分鐘前');
    fireEvent.click(within(summary).getByRole('button', { name: '同步帳戶' }));
    expect(p.open).toHaveBeenCalledWith({ kind: 'cashSync' });
    await screen.findByRole('button', { name: '集保 e 存摺：重新登入' });
  });

  it('帳戶清單在頁面裡：每列餘額、來源與上次同步（沒綁寫「手動」）；點一列換明細', async () => {
    const p = props();
    render(<AccountsPage {...p} />);
    const list = screen.getByRole('list', { name: '帳戶' });
    const rows = within(list).getAllByRole('button');
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual([
      '台新銀行 · 活存 0021',
      '國泰世華 · 活存 8814',
      '永豐證券 · 交割戶 3302',
      '現金 · 手邊現金',
    ]);
    expect(rows[0]).toHaveAttribute('aria-pressed', 'true');
    expect(rows[0]).toHaveTextContent('NT$268,400');
    expect(rows[0]).toHaveTextContent('集保 e 存摺 · 20 分鐘前');
    expect(rows[1]).toHaveTextContent('國泰世華 · 2 天前');
    expect(rows[2]).toHaveTextContent('永豐證券 · 3 小時前');
    expect(rows[3]).toHaveTextContent('手動');
    fireEvent.click(rows[2]!);
    expect(p.onCashId).toHaveBeenCalledWith(CASH.sinopac);
    await screen.findByRole('button', { name: '集保 e 存摺：重新登入' });
  });

  it('明細：選中帳戶的標題、餘額、近期流水；編輯帳戶與記一筆', async () => {
    const p = props();
    render(<AccountsPage {...p} />);
    expect(screen.getByRole('heading', { name: '台新銀行 · 活存 0021' })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: '近期流水' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '編輯帳戶' }));
    expect(p.open).toHaveBeenLastCalledWith({ kind: 'cash', row: expect.objectContaining({ id: CASH.taishin }) });
    fireEvent.click(screen.getByRole('button', { name: '記一筆' }));
    expect(p.open).toHaveBeenLastCalledWith({ kind: 'record', tab: 'trade', preset: { cashId: CASH.taishin } });
    await screen.findByRole('button', { name: '集保 e 存摺：重新登入' });
  });

  it('同步來源：集保失效 → 就地展開集保登入；國泰 → 同步視窗；富邦沒登入 → 券商連線', async () => {
    const snap: Snapshot = { ...local, cashLinks: { ...local.cashLinks, [CASH.wallet]: link('fubon', null) } };
    const p = props({ snap });
    render(<AccountsPage {...p} />);
    const relogin = await screen.findByRole('button', { name: '集保 e 存摺：重新登入' });
    expect(relogin).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(relogin);
    expect(relogin).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('form', { name: '集保登入' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '國泰世華：同步' }));
    expect(p.open).toHaveBeenLastCalledWith({ kind: 'cashSync' });
    fireEvent.click(screen.getByRole('button', { name: '富邦證券：登入' }));
    expect(p.open).toHaveBeenLastCalledWith({ kind: 'settings', view: 'connection' });
  });

  it('雲端（沒有 cashLinks、連不到券商）：沒有同步來源，主動作是新增帳戶，不去讀集保', () => {
    const p = props({ snap: base, canBroker: false });
    render(<AccountsPage {...p} />);
    expect(screen.queryByRole('heading', { name: '同步來源' })).toBeNull();
    expect(screen.queryByRole('button', { name: '同步帳戶' })).toBeNull();
    const add = screen.getByRole('button', { name: '新增帳戶' });
    fireEvent.click(add);
    expect(p.open).toHaveBeenCalledWith({ kind: 'cash', row: null });
    expect(api.tdccStatus).not.toHaveBeenCalled();
  });

  it('唯讀：沒有任何寫入的入口', async () => {
    render(<AccountsPage {...props({ canEdit: false, snap: base, canBroker: false })} />);
    for (const name of ['同步帳戶', '新增帳戶', '編輯帳戶', '記一筆', '更多動作']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });

  it('外幣帳戶：清單與明細都寫原幣與台幣換算', async () => {
    const usd = { id: 'usd', institution: 'Wise', currency: 'USD', amount: 1_000, rate: 32, twdValue: 32_000, note: '' };
    const snap: Snapshot = { ...local, cash: [...local.cash, usd] };
    render(<AccountsPage {...props({ snap, cashId: 'usd' })} />);
    const row = screen.getByRole('button', { name: 'Wise' });
    expect(row).toHaveTextContent('USD');
    expect(row).toHaveTextContent('USD 1,000.00');
    expect(row).toHaveTextContent('≈ NT$32,000');
    expect(screen.getByText('台幣約', { selector: 'dt' }).nextElementSibling).toHaveTextContent('NT$32,000');
    await screen.findByRole('button', { name: '集保 e 存摺：重新登入' });
  });
});

describe('帳戶 › 帳戶與同步（手機）', () => {
  it('一頁由上到下：可動用現金 → 帳戶（一疊卡）→ 負債；流水與同步來源在桌機；點帳戶切換', async () => {
    const p = props();
    render(<MobileAccounts {...p} />);
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['帳戶', '負債']);
    expect(screen.queryByRole('region', { name: /近期流水$/ })).toBeNull();
    expect(screen.queryByRole('list', { name: '同步來源' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '國泰世華 · 活存 8814' }));
    expect(p.onSelect).toHaveBeenCalledWith(CASH.cathay);
    await screen.findByText('需要重新登入');
  });

  it('負債接在帳戶下面：每筆一張卡，點開有記一筆還款', async () => {
    const p = props({ snap: base });
    render(<MobileAccounts {...p} />);
    const debts = screen.getByRole('region', { name: '負債' });
    expect(debts).toHaveTextContent('2 筆');
    const card = within(debts).getByRole('region', { name: '信用卡' });
    expect(card).toHaveTextContent('−NT$28,457');
    fireEvent.click(within(card).getByRole('button', { expanded: false }));
    fireEvent.click(within(card).getByRole('button', { name: '記一筆還款' }));
    expect(p.open).toHaveBeenCalledWith({ kind: 'repayment', preset: expect.objectContaining({ amount: 28_457 }) });
  });

  it('錢包：卡片寫原幣、來源與佔現金；外幣寫台幣約值；25 顆圓點照佔比分', async () => {
    const usd = { id: 'usd', institution: 'Wise', currency: 'USD', amount: 1_000, rate: 32, twdValue: 32_000, note: '' };
    const snap: Snapshot = { ...local, cash: [...local.cash, usd] };
    const { container } = render(<MobileAccounts {...props({ snap })} />);
    const cards = bankCards();
    expect(cards[0]).toHaveAttribute('aria-pressed', 'true');
    expect(cards[0]).toHaveTextContent('NT$268,400');
    expect(cards[0]).toHaveTextContent('集保 e 存摺 · 20 分鐘前');
    expect(cards[0]).toHaveTextContent('53.7%');
    expect(cards[4]).toHaveTextContent('USD 1,000.00');
    expect(cards[4]).toHaveTextContent('≈ NT$32,000');
    // 右下角每張卡都是同一件事：佔現金多少
    expect(cards[4]).toHaveTextContent('佔現金 6.4%');
    // 報讀器要聽得到餘額（按鈕的名稱只有帳戶名）
    expect(cards[0]).toHaveAccessibleDescription(/NT\$268,400.*佔現金 53\.7%/);
    // 一列 25 顆、一顆 4%：五個帳戶各一組，每組至少一顆
    expect(container.querySelectorAll('.mx-dots-grp')).toHaveLength(5);
    expect(container.querySelectorAll('.mx-dots i')).toHaveLength(25);
    await screen.findByText('需要重新登入');
  });

  it('有負餘額的帳戶：不畫佔比圓點（一顆不再是 4%），卡片照樣寫原值', async () => {
    const snap: Snapshot = { ...local, cash: local.cash.map((c, i) => (i === 1 ? { ...c, amount: -5_000, twdValue: -5_000 } : c)) };
    const { container } = render(<MobileAccounts {...props({ snap })} />);
    expect(container.querySelector('.mx-dots')).toBeNull();
    expect(screen.getByRole('button', { name: '國泰世華 · 活存 8814' })).toHaveTextContent('−NT$5,000');
    await screen.findByText('需要重新登入');
  });

  it('來源出了問題：那張卡講出是什麼事，不只換顏色', async () => {
    render(<MobileAccounts {...props()} />);
    const first = bankCards()[0]!;
    expect(await within(first).findByText('需要重新登入')).toBeInTheDocument();
    expect(first.querySelector('.src')).toHaveClass('is-warn');
  });

  it('兩個帳戶的識別色撞在一起時換一個：刻度沒有圖例，只靠顏色對到卡片', () => {
    const wise = { id: 'usd', institution: 'Wise', currency: 'USD', amount: 1_000, rate: 32, twdValue: 32_000, note: '' };
    const { container } = render(<MobileAccounts {...props({ snap: { ...base, cash: [...base.cash, wise] } })} />);
    const ticks = [...container.querySelectorAll<HTMLElement>('.mx-dots-grp')].map((g) => g.style.getPropertyValue('--c'));
    expect(new Set(ticks).size).toBe(5);
    const cards = [...container.querySelectorAll<HTMLElement>('.mx-bank')].map((c) => c.style.getPropertyValue('--f'));
    expect(cards).toEqual(ticks);
  });

  it('雲端（snapshot 沒有 cashLinks）：不知道有沒有綁，卡片不說「手動」', () => {
    const p = props({ canBroker: false, snap: { ...base, cashLinks: undefined, capabilities: { edit: true, brokerActions: false, remoteSyncTools: true } } });
    render(<MobileAccounts {...p} />);
    expect(screen.queryByText('手動')).toBeNull();
    cleanup();

    // 真的是空的才寫「手動」
    render(<MobileAccounts {...props({ snap: { ...base, cashLinks: {} } })} />);
    expect(screen.getAllByText('手動')).toHaveLength(4);
  });

  it('疊卡：選中的那張攤開，右上角是編輯帳戶；手機不寫本月變動、沒有流水', () => {
    const p = props({ snap: base });
    const { container } = render(<MobileAccounts {...p} />);
    const items = [...screen.getByRole('list', { name: '帳戶' }).children];
    expect(items.map((li) => li.classList.contains('is-open'))).toEqual([true, false, false, false]);
    expect(items.at(-1)).toHaveClass('is-last');
    expect(screen.queryByText(/本月變動/)).toBeNull();
    expect(container.querySelector('.mx-acct-ev')).toBeNull();
    // 編輯鈕只在攤開的那張上
    const edit = screen.getByRole('button', { name: '編輯帳戶：台新銀行 · 活存 0021' });
    expect(items[0]).toContainElement(edit);
    fireEvent.click(edit);
    expect(p.open).toHaveBeenCalledWith({ kind: 'cash', row: expect.objectContaining({ id: CASH.taishin }) });
  });

  it('點另一張卡就換成攤開那張；點已經攤開的不再選一次', () => {
    const p = props({ snap: base });
    const { rerender } = render(<MobileAccounts {...p} />);
    fireEvent.click(bankCards()[1]!);
    expect(p.onSelect).toHaveBeenLastCalledWith(CASH.cathay);
    rerender(<MobileAccounts {...p} cashId={CASH.cathay} />);
    expect(bankCards()[1]).toHaveAttribute('aria-pressed', 'true');
    expect(bankCards()[0]).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('list', { name: '帳戶' }).children[1]).toContainElement(screen.getByRole('button', { name: /^編輯帳戶/ }));
    // 已經是選中的那張：再點不用再選一次
    p.onSelect.mockClear();
    fireEvent.click(bankCards()[1]!);
    expect(p.onSelect).not.toHaveBeenCalled();
  });

  it('信用卡溢繳（負債合計是負的）：寫成正的，不是兩個負號', () => {
    const snap: Snapshot = { ...base, totals: { ...base.totals, liabilities: -1_200 } };
    render(<MobileAccounts {...props({ snap })} />);
    expect(screen.getByRole('region', { name: '可動用現金' }).querySelector('[data-metric="lia"]')).toHaveTextContent('負債NT$1,200');
  });

  it('還在讀取 snapshot：版面在，數字都是「—」', () => {
    render(<MobileAccounts {...props({ snap: null })} />);
    expect(screen.getByRole('region', { name: '可動用現金' })).toHaveTextContent('可動用現金—現金—負債—');
    expect(screen.getByRole('status')).toHaveTextContent('讀取中…');
  });

  it('隱藏總額：錢包裡疊著與攤開的金額都遮住', () => {
    setTotalsHidden(true);
    const { container } = render(<MobileAccounts {...props({ snap: base })} />);
    for (const sel of ['.mx-hero', '.mx-purse', '.mx-lia']) expect(container.querySelector(sel)!.textContent).not.toMatch(/\d{1,3},\d{3}/);
  });

  it('唯讀：沒有任何寫入的入口', () => {
    render(<MobileAccounts {...props({ canEdit: false, snap: base, canBroker: false })} />);
    for (const name of ['換匯轉帳', '新增帳戶', '同步帳戶', '編輯帳戶', '編輯轉帳', '刪除轉帳', '新增債務']) {
      expect(screen.queryByRole('button', { name: new RegExp(`^${name}`) })).toBeNull();
    }
  });
});
