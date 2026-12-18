import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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
  it('一頁由上到下：可動用現金 → 帳戶（皮夾與口袋）→ 負債；流水與同步來源在桌機；點帳戶切換', async () => {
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

  it('皮夾：卡片寫原幣、來源與佔現金；外幣寫台幣約值；100 格刻度照佔比分', async () => {
    const usd = { id: 'usd', institution: 'Wise', currency: 'USD', amount: 1_000, rate: 32, twdValue: 32_000, note: '' };
    const snap: Snapshot = { ...local, cash: [...local.cash, usd] };
    const { container } = render(<MobileAccounts {...props({ snap })} />);
    const cards = within(screen.getByRole('list', { name: '帳戶' })).getAllByRole('button');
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
    const accounts = screen.getByRole('list', { name: '帳戶' });
    const first = within(accounts).getAllByRole('button')[0]!;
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

  it('口袋：選中帳戶「本月」的變動（這個月沒有紀錄就是 NT$0）與編輯帳戶；流水清單不在手機', () => {
    vi.setSystemTime(new Date(2027, 0, 1, 9, 0, 0));
    const p = props({ snap: base });
    const { container } = render(<MobileAccounts {...p} />);
    const pocket = screen.getByRole('region', { name: /本月變動$/ });
    expect(pocket.querySelector('.mx-pocket')).toHaveTextContent('本月變動');
    expect(pocket.querySelector('.mx-pocket .net')).toHaveTextContent('NT$0');
    expect(container.querySelector('.mx-acct-ev')).toBeNull();
    fireEvent.click(within(pocket).getByRole('button', { name: '編輯帳戶' }));
    expect(p.open).toHaveBeenCalledWith({ kind: 'cash', row: expect.objectContaining({ id: CASH.taishin }) });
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

  it('滑動皮夾：手指還按著就不選定、資料更新也不動它；放手停下來才換帳戶', () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const p = props({ snap: base });
    const { rerender } = render(<MobileAccounts {...p} />);
    const strip = screen.getByRole('list', { name: '帳戶' });
    [...strip.children].forEach((li, i) => Object.defineProperty(li, 'offsetLeft', { value: 16 + i * 324 }));
    fireEvent.touchStart(strip);
    strip.scrollLeft = 200;
    fireEvent.scroll(strip);
    act(() => vi.advanceTimersByTime(1_000));
    expect(p.onSelect).not.toHaveBeenCalled();
    // 輪詢回來：每次都是新的陣列
    rerender(<MobileAccounts {...p} snap={structuredClone(base)} />);
    expect(strip.scrollLeft).toBe(200);
    expect(within(strip).getAllByRole('button')[1]).toHaveAttribute('aria-pressed', 'true');
    fireEvent.touchEnd(strip);
    act(() => vi.advanceTimersByTime(200));
    expect(p.onSelect).toHaveBeenCalledExactlyOnceWith(CASH.cathay);
    rerender(<MobileAccounts {...p} cashId={CASH.cathay} />);
    // 對齊交給 scroll-snap，選取不再回寫捲動位置
    expect(strip.scrollLeft).toBe(200);
  });

  it('鍵盤走過卡片沒有選取：焦點還在皮夾裡就停在那張，離開整個皮夾才捲回選中的', () => {
    const p = props({ snap: base });
    render(<MobileAccounts {...p} />);
    const strip = screen.getByRole('list', { name: '帳戶' });
    [...strip.children].forEach((li, i) => Object.defineProperty(li, 'offsetLeft', { value: 16 + i * 324 }));
    const scrollTo = vi.fn((o?: ScrollToOptions) => { strip.scrollLeft = o?.left ?? 0; });
    strip.scrollTo = scrollTo as typeof strip.scrollTo;
    const cards = within(strip).getAllByRole('button');
    strip.scrollLeft = 972; // 已經用 Tab 走到第四張
    fireEvent.blur(cards[2]!, { relatedTarget: cards[3] });
    expect(scrollTo).not.toHaveBeenCalled();
    fireEvent.blur(cards[3]!, { relatedTarget: screen.getByRole('button', { name: '編輯帳戶' }) });
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ left: 0 }));
    expect(p.onSelect).not.toHaveBeenCalled();
  });

  it('焦點移進皮夾時瀏覽器自己先捲到那張：晚到的捲動事件不算選取', () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const p = props({ snap: base });
    render(<MobileAccounts {...p} />);
    const strip = screen.getByRole('list', { name: '帳戶' });
    [...strip.children].forEach((li, i) => Object.defineProperty(li, 'offsetLeft', { value: 16 + i * 324 }));
    const last = within(strip).getAllByRole('button')[3]!;
    vi.spyOn(last, 'matches').mockReturnValue(true);
    strip.scrollLeft = 972;
    fireEvent.focus(last);
    fireEvent.scroll(strip);
    act(() => vi.advanceTimersByTime(1_000));
    expect(p.onSelect).not.toHaveBeenCalled();
  });

  it('隱藏總額：皮夾與口袋的金額都遮住', () => {
    setTotalsHidden(true);
    const { container } = render(<MobileAccounts {...props({ snap: base })} />);
    for (const sel of ['.mx-hero', '.mx-purse', '.mx-pocket', '.mx-lia']) expect(container.querySelector(sel)!.textContent).not.toMatch(/\d{1,3},\d{3}/);
  });

  it('唯讀：沒有任何寫入的入口', () => {
    render(<MobileAccounts {...props({ canEdit: false, snap: base, canBroker: false })} />);
    for (const name of ['換匯轉帳', '新增帳戶', '同步帳戶', '編輯帳戶', '編輯轉帳', '刪除轉帳', '新增債務']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });
});
