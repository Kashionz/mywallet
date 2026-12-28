import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { designData } from '../../../../e2e/fixtures/design-data';
import type { Ledger } from '../../../hooks/useLedger';
import { setTotalsHidden } from '../../../privacy';
import type { Liability, Repayment, RepaymentsResponse, Snapshot } from '../../../types';
import { MobileDebts } from '../../mobile/MobileLiabilities';
import LiabilitiesPage from '../LiabilitiesPage';
import type { LiabilityScreenProps } from '../LiabilitiesParts';
import { fundsMenu } from '../routes';
import type { ScreenProps } from '../../types';

const api = vi.hoisted(() => ({
  updateLiability: vi.fn(),
  deleteLiability: vi.fn(),
  deleteRepayment: vi.fn(),
}));

vi.mock('../../../api', async (orig) => ({ ...(await orig<typeof import('../../../api')>()), api }));

const NOW = new Date(2026, 8, 22, 12, 0, 0);

const snap: Snapshot = structuredClone(designData.snapshot);
const card = snap.liabilities.find((l) => l.kind === 'card')!;
const loan = snap.liabilities.find((l) => l.kind === 'loan')!;

const ledger = (rows: Repayment[] = designData.repayments!.repayments): Ledger<RepaymentsResponse> => ({
  data: { repayments: rows, summary: { count: rows.length } },
  error: '',
  notice: '',
  setNotice: vi.fn(),
  reload: vi.fn().mockResolvedValue(undefined),
});

function props(over: Partial<LiabilityScreenProps> = {}): LiabilityScreenProps {
  return {
    snap,
    canEdit: true,
    canBroker: true,
    canRemoteSync: false,
    apply: vi.fn(),
    open: vi.fn(),
    ask: vi.fn(),
    handleConflict: vi.fn().mockResolvedValue(false),
    goto: vi.fn(),
    repayments: ledger(),
    reloadSnapshot: vi.fn().mockResolvedValue(undefined),
    onError: vi.fn(),
    notify: vi.fn(),
    ...over,
  };
}

/** 學貸本期（9/10）沒繳：後端的 due 長這樣 */
const pendingLoan = (): Snapshot => ({
  ...snap,
  liabilities: snap.liabilities.map((l): Liability =>
    l.id === loan.id
      ? { ...l, due: { tracked: true, dueDate: '2026-09-10', paid: false, pending: true, suggested: 1_500, overduePeriods: 0, lastRepaidDate: '2026-08-10' } }
      : l,
  ),
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  api.updateLiability.mockReset().mockResolvedValue(snap);
  api.deleteLiability.mockReset().mockResolvedValue(snap);
  api.deleteRepayment.mockReset().mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  setTotalsHidden(false);
  vi.useRealTimers();
});

const row = (name: string) => screen.getAllByRole('row').find((r) => r.classList.contains('fd-lrow') && r.textContent?.includes(name))!;

/** 摘要列某個次要數字（dt 標籤 → dd 數字） */
const stat = (caption: string) => screen.getByText(caption, { selector: '.ps-stat dt' }).nextElementSibling;

describe('帳戶 › 負債與還款（桌機）', () => {
  it('摘要列：負債總額、13 天內到期（提醒色）、今年已還、今年利息、佔總資產；沒有頁內小標題', () => {
    const { container } = render(<LiabilitiesPage {...props()} />);
    const summary = screen.getByRole('region', { name: '負債總額' });
    expect(summary).toHaveTextContent('NT$38,957');
    expect(stat('13 天內到期')).toHaveClass('warn');
    expect(stat('13 天內到期')).toHaveTextContent('NT$28,457');
    // 今年已還 = 所有今年還款；今年利息 18 ＋ 20 ＋ 22
    expect(stat('今年已還')).toHaveTextContent('NT$32,340');
    expect(stat('今年利息')).toHaveTextContent('60');
    expect(stat('佔總資產')).toHaveTextContent('2.1%');
    expect(container.querySelector('h1, .wb-hero, .wb-eyebrow')).toBeNull();
    // 一個摘要：兩段各一個 h2，不重複「負債」「還款紀錄」的大標
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['負債2', '還款紀錄']);
  });

  it('負債表：類型、應繳、到期、進度', () => {
    render(<LiabilitiesPage {...props()} />);
    expect(screen.getByRole('columnheader', { name: '應繳' })).toBeInTheDocument();
    const c = row('信用卡');
    expect(c.querySelector('.lb-kind')).toHaveTextContent('信用卡');
    expect(c).toHaveTextContent('NT$28,457');
    // 信用卡本期應繳是餘額（不再寫「全額」）；學貸是月付
    expect(c.querySelector('.per')).toHaveTextContent('NT$28,457');
    expect(row('學貸').querySelector('.per')).toHaveTextContent('NT$1,500');
    expect(c.querySelector('.due')).toHaveClass('warn');
    expect(c.querySelector('.due')).toHaveTextContent('10/05 · 13 天');
    expect(c).toHaveTextContent('本期未繳');
    const l = row('學貸');
    expect(l.querySelector('.lb-kind')).toHaveTextContent('貸款');
    expect(l.querySelector('.due')).not.toHaveClass('warn');
    expect(l.querySelector('.due')).toHaveTextContent('每月 10 日');
    expect(l).toHaveTextContent('已還 3 期 · 剩 7 期');
    expect(within(l).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '30');
  });

  it('沒有任何一格用漲跌色', () => {
    const { container } = render(<LiabilitiesPage {...props()} />);
    expect(container.querySelectorAll('.up, .down')).toHaveLength(0);
  });

  it('新增還款（摘要列主鈕）：只有信用卡在提醒 → 帶好信用卡與餘額', () => {
    const p = props();
    render(<LiabilitiesPage {...p} />);
    fireEvent.click(screen.getByRole('button', { name: '新增還款' }));
    expect(p.open).toHaveBeenCalledWith({ kind: 'repayment', preset: { liabilityId: card.id, amount: 28_457 } });
  });

  it('點一列展開明細：年利率、剩餘期數、扣款帳戶、備註與動作；本期已繳就沒有「忽略本期」', () => {
    const p = props();
    const { container } = render(<LiabilitiesPage {...p} />);
    fireEvent.click(row('學貸'));
    expect(row('學貸')).toHaveAttribute('aria-expanded', 'true');
    const detail = within(container.querySelector<HTMLElement>('.lb-detail')!);
    expect(detail.getByText('年利率')).toBeInTheDocument();
    expect(detail.getByText('1.775%')).toBeInTheDocument();
    expect(detail.getByText('7 期')).toBeInTheDocument();
    expect(detail.getByText('台新銀行')).toBeInTheDocument();
    expect(detail.getByText('就學貸款，共 29 期')).toBeInTheDocument();
    // 「下期」只講應繳，不寫到期狀態與最近還款
    expect(detail.getByText('下期')).toBeInTheDocument();
    expect(detail.getByText('應繳 NT$1,500')).toBeInTheDocument();
    expect(detail.queryByText(/最近還款|已繳/)).toBeNull();
    expect(screen.queryByRole('button', { name: '忽略本期' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '記一筆還款' }));
    expect(p.open).toHaveBeenLastCalledWith({ kind: 'repayment', preset: { liabilityId: loan.id, amount: 1_500 } });
    fireEvent.click(screen.getByRole('button', { name: '編輯' }));
    expect(p.open).toHaveBeenLastCalledWith({ kind: 'liability', row: loan });
    fireEvent.click(screen.getByRole('button', { name: '刪除' }));
    expect(p.ask).toHaveBeenCalledWith('刪除負債', expect.stringContaining('還款紀錄會保留'), expect.any(Function));
  });

  it('信用卡明細不列年利率、月付、剩餘期數、下期（貸款才有）', () => {
    const { container } = render(<LiabilitiesPage {...props()} />);
    fireEvent.click(row('信用卡'));
    const detail = container.querySelector<HTMLElement>('.lb-detail')!;
    for (const k of ['年利率', '月付', '剩餘期數', '下期']) expect(within(detail).queryByText(k)).toBeNull();
    expect(within(detail).getByText('繳款日')).toBeInTheDocument();
    cleanup();

    // 綁了銀行帳單：只多一列下期未入帳，後面只寫「未入帳金額」
    const withBank: Snapshot = {
      ...snap,
      liabilityLinks: {
        [card.id]: { source: 'esun' as const, key: 'esun:card:TWD', label: '玉山銀行信用卡', state: 'active' as const, lastSyncedAt: NOW.getTime() / 1000 - 180, lastAppliedAmount: null },
      },
      liabilities: snap.liabilities.map((l): Liability =>
        l.id === card.id
          ? { ...l, bankCard: { source: 'esun', paymentDueDate: null, unposted: 35_193, unpostedSource: 'unbilled', unpostedAsOf: 1_790_000_000 } }
          : l,
      ),
    };
    const again = render(<LiabilitiesPage {...props({ snap: withBank })} />);
    fireEvent.click(row('信用卡'));
    const d2 = again.container.querySelector<HTMLElement>('.lb-detail')!;
    expect(within(d2).getByText('下期未入帳')).toBeInTheDocument();
    // 綁定的來源：「同步自」＋來源名稱與多久前同步
    expect(within(d2).getByText('同步自')).toBeInTheDocument();
    expect(within(d2).getByText(/^玉山銀行信用卡 · .+前$/)).toBeInTheDocument();
    expect(within(d2).getByText('NT$35,193（未入帳金額）')).toBeInTheDocument();
    expect(within(d2).queryByText('下期')).toBeNull();
  });

  it('忽略本期：送出整筆負債（termMonths 不能掉），只改 dueAckDate', async () => {
    const s = pendingLoan();
    const p = props({ snap: s });
    render(<LiabilitiesPage {...p} />);
    expect(row('學貸').querySelector('.due')).toHaveTextContent('09/10 · 逾期');
    fireEvent.click(row('學貸'));
    // 逾期那一期：下期應繳是後端的建議金額；「09/10 未繳」只留在到期欄，明細不再重複
    const detail = document.querySelector<HTMLElement>('.lb-detail')!;
    expect(within(detail).getByText('應繳 NT$1,500')).toBeInTheDocument();
    expect(detail).not.toHaveTextContent('未繳');
    fireEvent.click(screen.getByRole('button', { name: '忽略本期' }));
    await vi.waitFor(() => expect(p.apply).toHaveBeenCalled());
    expect(api.updateLiability).toHaveBeenCalledWith(
      loan.id,
      expect.objectContaining({ termMonths: 7, dueDay: 10, cashId: loan.cashId, dueAckDate: '2026-09-10', balance: 10_500, rate: 1.775 }),
      s.version,
    );
    expect(p.notify).toHaveBeenCalled();
  });

  it('忽略本期失敗：衝突交給 handleConflict，其他錯誤上橫幅', async () => {
    api.updateLiability.mockRejectedValueOnce(new Error('雲端離線'));
    const p = props({ snap: pendingLoan() });
    render(<LiabilitiesPage {...p} />);
    fireEvent.click(row('學貸'));
    fireEvent.click(screen.getByRole('button', { name: '忽略本期' }));
    await vi.waitFor(() => expect(p.onError).toHaveBeenCalledWith('雲端離線'));
    expect(p.apply).not.toHaveBeenCalled();
  });

  it('還款紀錄（負債表下方）：負數金額、本金／利息各一欄、扣款帳戶、備註；標題旁本月已還與筆數', () => {
    const { container } = render(<LiabilitiesPage {...props()} />);
    const rows = container.querySelectorAll('.fd-reps .fd-tr');
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveTextContent('09/10');
    expect(rows[0]).toHaveTextContent('−NT$1,500');
    expect(rows[0]).toHaveTextContent('台新銀行');
    const cells = (i: number) => [...(rows[i]?.querySelectorAll('[role="cell"]') ?? [])].map((c) => c.textContent);
    // 日期、負債、金額、本金、利息、扣款帳戶、備註：桌機不再把利息／備註塞成附註
    expect(cells(0).slice(0, 7)).toEqual(['09/10', '學貸', '−NT$1,500', 'NT$1,482', 'NT$18', '台新銀行', '']);
    // 沒拆利息：利息寫「—」，本金就是整筆；有備註的放在備註欄
    expect(cells(1).slice(3, 7)).toEqual(['NT$5,000', '—', '台新銀行', '本期先繳部分']);
    expect(rows[0]?.querySelector('.lb-extras')).toBeNull();
    // 9 月：09/10 的 1,500 ＋ 09/05 的 5,000
    expect(container.querySelector('#repayments .fd-sec-meta')).toHaveTextContent('本月已還 NT$6,500 · 共 5 筆');
  });

  it('還款紀錄的表格只含列：標題在表格外、用 aria-labelledby 命名', () => {
    render(<LiabilitiesPage {...props()} />);
    const table = screen.getByRole('table', { name: '還款紀錄' });
    expect(within(table).getAllByRole('row')).toHaveLength(6); // 表頭 ＋ 5 筆
    expect(within(table).queryByText('還款紀錄')).toBeNull();
  });

  it('刪還款紀錄：確認框講明不還原現金與負債；確定後刪、重載帳與 snapshot', async () => {
    const p = props();
    render(<LiabilitiesPage {...p} />);
    fireEvent.click(screen.getAllByRole('button', { name: '刪除還款紀錄' })[0]!);
    expect(p.ask).toHaveBeenCalledWith('刪除還款紀錄', expect.stringContaining('不還原現金與負債'), expect.any(Function));
    const run = vi.mocked(p.ask).mock.calls[0]![2];
    await run();
    expect(api.deleteRepayment).toHaveBeenCalledWith(designData.repayments!.repayments[0]!.id);
    expect(p.repayments.reload).toHaveBeenCalled();
    expect(p.reloadSnapshot).toHaveBeenCalled();
  });

  it('編輯還款紀錄開既有的還款視窗', () => {
    const p = props();
    render(<LiabilitiesPage {...p} />);
    fireEvent.click(screen.getAllByRole('button', { name: '編輯還款紀錄' })[1]!);
    expect(p.open).toHaveBeenCalledWith({ kind: 'repayment', row: expect.objectContaining({ date: '2026-09-05' }) });
  });

  it('唯讀（canEdit=false）：沒有任何寫入的入口', () => {
    render(<LiabilitiesPage {...props({ canEdit: false, snap: pendingLoan() })} />);
    expect(screen.queryByRole('button', { name: '新增還款' })).toBeNull();
    expect(screen.queryByRole('button', { name: '新增債務' })).toBeNull();
    expect(screen.queryByRole('button', { name: '更多動作' })).toBeNull();
    expect(screen.queryByRole('button', { name: '刪除還款紀錄' })).toBeNull();
    fireEvent.click(row('學貸'));
    expect(screen.getByText('1.775%')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '忽略本期' })).toBeNull();
    expect(screen.queryByRole('button', { name: '記一筆還款' })).toBeNull();
  });

  it('綁了銀行帳單的卡片：展開有「刷卡明細」，開唯讀的明細視窗；沒綁的沒有', () => {
    const open = vi.fn();
    const linked: Snapshot = {
      ...snap,
      liabilityLinks: {
        [card.id]: { source: 'esun' as const, key: 'esun:card:TWD', label: '玉山銀行信用卡', state: 'active' as const, lastSyncedAt: null, lastAppliedAmount: null },
      },
    };
    render(<LiabilitiesPage {...props({ snap: linked, open, canEdit: false })} />);
    fireEvent.click(row(card.institution));
    fireEvent.click(screen.getByRole('button', { name: '刷卡明細' }));
    expect(open).toHaveBeenCalledWith({ kind: 'cardTransactions', liabilityId: card.id });
    // 唯讀也看得到明細，但沒有寫入的按鈕
    expect(screen.queryByRole('button', { name: '記一筆還款' })).toBeNull();
    fireEvent.click(row('學貸'));
    expect(screen.getAllByRole('button', { name: '刷卡明細' })).toHaveLength(1);
  });

  it('沒有負債、還款還沒回來', () => {
    const p = props({ snap: { ...snap, liabilities: [] }, repayments: { ...ledger(), data: null } });
    render(<LiabilitiesPage {...p} />);
    expect(screen.getByText(/還沒有負債/)).toBeInTheDocument();
    // 新增債務在「負債」標題旁（帶 ＋）；沒有負債時新增還款不能按
    const add = screen.getByRole('button', { name: '新增債務' });
    expect(add.querySelector('svg')).not.toBeNull();
    fireEvent.click(add);
    expect(p.open).toHaveBeenCalledWith({ kind: 'liability', row: null });
    expect(screen.getByRole('button', { name: '新增還款' })).toBeDisabled();
    // 還款紀錄還在讀是「讀取中…」，不是「還沒有還款紀錄」；摘要的數字是「—」
    expect(screen.getByText('讀取中…')).toBeInTheDocument();
    expect(screen.queryByText(/還沒有還款紀錄/)).toBeNull();
    expect(stat('今年已還')).toHaveTextContent('—');
    expect(stat('今年利息')).toHaveTextContent('—');
  });

  it('同步負債：本機有銀行連線時收在摘要列的 ⋯，開只處理信用卡的同步視窗；瀏覽器版沒有', async () => {
    const p = props({ snap: { ...snap, cashLinks: {} } });
    render(<LiabilitiesPage {...p} />);
    const more = screen.getByRole('button', { name: '更多動作' });
    fireEvent.pointerDown(more, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole('menuitem', { name: '同步負債' }));
    expect(p.open).toHaveBeenCalledWith({ kind: 'cashSync', target: 'liabilities' });
    cleanup();
    // 雲端 snapshot 沒有 cashLinks、或連不到券商：沒有這一項（⋯ 也就不出現）
    render(<LiabilitiesPage {...props()} />);
    expect(screen.queryByRole('button', { name: '更多動作' })).toBeNull();
    cleanup();
    render(<LiabilitiesPage {...props({ snap: { ...snap, cashLinks: {} }, canBroker: false })} />);
    expect(screen.queryByRole('button', { name: '更多動作' })).toBeNull();
  });

  it('一頁兩段：新增還款是唯一的主鈕（帶 ＋）；還款紀錄就在同一頁，不用連結跳過去', () => {
    const { container } = render(<LiabilitiesPage {...props()} />);
    const primaries = container.querySelectorAll('.pill.primary');
    expect(primaries).toHaveLength(1);
    expect(primaries[0]).toHaveTextContent('新增還款');
    expect(primaries[0]!.querySelector('svg')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /看還款紀錄/ })).toBeNull();
    expect(screen.getByRole('table', { name: '負債' })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: '還款紀錄' })).toBeInTheDocument();
  });

  it('還款紀錄還沒回來：進度寫「—」，不閃「本期未繳」「0 / 7 期」；今年已還也是「—」', () => {
    render(<LiabilitiesPage {...props({ repayments: { ...ledger(), data: null } })} />);
    expect(row('信用卡').querySelector('.cap')).toHaveTextContent('—');
    expect(row('學貸').querySelector('.cap')).toHaveTextContent('—');
    expect(stat('今年已還')).toHaveTextContent('—');
    // 到期與 KPI 是 snapshot 算的，不受影響
    expect(row('信用卡').querySelector('.due')).toHaveTextContent('10/05 · 13 天');
  });

  it('還款紀錄讀取失敗：顯示錯誤，進度仍是「—」而不是空清單的樣子', () => {
    render(<LiabilitiesPage {...props({ repayments: { ...ledger(), data: null, error: '讀取還款紀錄失敗' } })} />);
    expect(screen.getByText('讀取還款紀錄失敗')).toBeInTheDocument();
    expect(screen.queryByText('讀取中…')).toBeNull();
    expect(screen.queryByText(/還沒有還款紀錄/)).toBeNull();
    expect(row('學貸').querySelector('.cap')).toHaveTextContent('—');
  });

  it('外幣負債把幣別寫出來', () => {
    const usd: Liability = { ...loan, id: 'usd', institution: '美元貸款', currency: 'USD', fxRate: 32, twdValue: 320_000, balance: 10_000 };
    render(<LiabilitiesPage {...props({ snap: { ...snap, liabilities: [usd] } })} />);
    expect(row('美元貸款').querySelector('.ccy')).toHaveTextContent('USD');
    fireEvent.click(row('美元貸款'));
    expect(screen.getByText('台幣約')).toBeInTheDocument();
    expect(screen.getByText('NT$320,000')).toBeInTheDocument();
  });
});

describe('帳戶頁下半的負債（手機）', () => {
  it('負債卡：負數餘額、到期、應繳、進度；點開有同樣的動作', () => {
    const p = props();
    render(<MobileDebts {...p} />);
    const c = screen.getByRole('region', { name: '信用卡' });
    expect(c).toHaveTextContent('−NT$28,457');
    expect(c).toHaveTextContent('10/05 · 13 天');
    expect(c).toHaveTextContent('應繳 NT$28,457');
    expect(c).toHaveTextContent('本期未繳');
    expect(screen.getByRole('region', { name: '學貸' })).toHaveTextContent('已還 3 期 · 剩 7 期');
    fireEvent.click(within(c).getByRole('button', { expanded: false }));
    fireEvent.click(within(c).getByRole('button', { name: '記一筆還款' }));
    expect(p.open).toHaveBeenCalledWith({ kind: 'repayment', preset: { liabilityId: card.id, amount: 28_457 } });
  });

  it('刻度：信用卡一天一格（剩幾天就亮幾格）、貸款一期一格；沒填期數又沒還過的貸款不畫', () => {
    const { container } = render(<MobileDebts {...props()} />);
    const ticks = (name: string, part: 'fill' | 'rest') =>
      screen.getByRole('region', { name }).querySelectorAll(`.mx-meter i${part === 'fill' ? '.f' : ':not(.f)'}`).length;
    // 9/5 → 10/5 這一期 30 天，還有 13 天
    expect([ticks('信用卡', 'fill'), ticks('信用卡', 'rest')]).toEqual([13, 17]);
    expect(screen.getByRole('img', { name: '信用卡：距離繳款日還有 13 天，一格 1 天' })).toBeInTheDocument();
    expect([ticks('學貸', 'fill'), ticks('學貸', 'rest')]).toEqual([3, 7]);
    expect(screen.getByRole('img', { name: '學貸：已還 3 期 · 剩 7 期，一格 1 期' })).toBeInTheDocument();
    cleanup();

    // 338 期排不下：併成半年一格，而且寫出來
    const house: Liability = { ...loan, id: 'house', institution: '房貸', termMonths: 338 };
    const free: Liability = { ...loan, id: 'free', institution: '親友借款', termMonths: 0, dueDay: 0 };
    render(<MobileDebts {...props({ snap: { ...snap, liabilities: [house, free] } })} />);
    expect([ticks('房貸', 'fill'), ticks('房貸', 'rest')]).toEqual([0, 57]);
    expect(screen.getByRole('region', { name: '房貸' })).toHaveTextContent('剩 338 期');
    expect(screen.getByRole('region', { name: '房貸' })).toHaveTextContent('一格 6 期');
    expect(screen.getByRole('region', { name: '親友借款' }).querySelector('.mx-meter')).toBeNull();
    expect(container.querySelectorAll('.up, .down')).toHaveLength(0);
  });

  it('逾期：已過幾天就亮幾格，文字寫逾期天數；展開有「忽略本期」', () => {
    const late: Liability = { ...card, due: { ...card.due, tracked: true, dueDate: '2026-09-15', nextDueDate: undefined, paid: false, pending: true, suggested: 28_457 } };
    render(<MobileDebts {...props({ snap: { ...snap, liabilities: [late] } })} />);
    const c = screen.getByRole('region', { name: '信用卡' });
    expect(c).toHaveTextContent('09/15 · 逾期 7 天');
    expect(within(c).getByRole('img', { name: '信用卡：繳款日已過 7 天，一格 1 天' })).toBeInTheDocument();
    fireEvent.click(within(c).getByRole('button', { expanded: false }));
    fireEvent.click(within(c).getByRole('button', { name: '忽略本期' }));
    expect(api.updateLiability).toHaveBeenCalledWith(card.id, expect.objectContaining({ dueAckDate: '2026-09-15' }), snap.version);
  });

  it('逾期太久排不下一天一格：併格而且寫出來，格數乘回去就是逾期天數', () => {
    // 6/10 → 9/22 是 104 天
    const late: Liability = { ...card, dueDay: 10, due: { ...card.due, tracked: true, dueDate: '2026-06-10', nextDueDate: undefined, paid: false, pending: true, suggested: 28_457 } };
    render(<MobileDebts {...props({ snap: { ...snap, liabilities: [late] } })} />);
    const c = screen.getByRole('region', { name: '信用卡' });
    expect(c).toHaveTextContent('06/10 · 逾期 104 天');
    expect(c).toHaveTextContent('一格 2 天');
    expect(within(c).getByRole('img', { name: '信用卡：繳款日已過 104 天，一格 2 天' })).toBeInTheDocument();
    expect(c.querySelectorAll('.mx-meter i.f')).toHaveLength(52);
    expect(c.querySelectorAll('.mx-meter i:not(.f)')).toHaveLength(0);
  });

  it('還款紀錄讀取失敗：不留等刻度的空位；信用卡的天數照畫，只寫一格是什麼', () => {
    const { container, rerender } = render(<MobileDebts {...props({ repayments: { ...ledger(), data: null } })} />);
    expect(container.querySelectorAll('.mx-debt-ticks.is-wait')).toHaveLength(1);
    rerender(<MobileDebts {...props({ repayments: { ...ledger(), data: null, error: '讀取失敗' } })} />);
    expect(container.querySelector('.mx-debt-ticks.is-wait')).toBeNull();
    expect(screen.getByRole('region', { name: '信用卡' }).querySelector('.read')!.textContent).toBe('一格 1 天');
    // 貸款的進度是真的不知道：仍然寫「—」
    expect(screen.getByRole('region', { name: '學貸' }).querySelector('.read')!.textContent).toBe('—');
  });

  it('還款紀錄還沒回來：貸款不畫刻度（不知道還了幾期），進度不閃「本期未繳」', () => {
    render(<MobileDebts {...props({ repayments: { ...ledger(), data: null } })} />);
    expect(screen.getByRole('region', { name: '學貸' }).querySelector('.mx-meter')).toBeNull();
    expect(screen.getByRole('region', { name: '信用卡' })).not.toHaveTextContent('本期未繳');
  });

  it('繳款日當天：刻度亮最後一格，不是整排暗掉', () => {
    const today: Liability = { ...card, dueDay: 22, due: { ...card.due, tracked: true, dueDate: '2026-09-22', nextDueDate: '2026-09-22', paid: false, pending: true, suggested: 28_457 } };
    render(<MobileDebts {...props({ snap: { ...snap, liabilities: [today] } })} />);
    const c = screen.getByRole('region', { name: '信用卡' });
    expect(c.querySelectorAll('.mx-meter i.f')).toHaveLength(1);
    expect(within(c).getByRole('img', { name: '信用卡：今天是繳款日，一格 1 天' })).toBeInTheDocument();
  });

  it('還不急的信用卡也寫出日期與剩幾天：跟刻度是同一組數字', () => {
    const far: Liability = { ...card, dueDay: 20, due: { ...card.due, tracked: true, dueDate: '2026-09-20', nextDueDate: '2026-10-20', paid: true, pending: false } };
    render(<MobileDebts {...props({ snap: { ...snap, liabilities: [far] } })} />);
    const due = screen.getByRole('region', { name: '信用卡' }).querySelector('.due')!;
    expect(due).toHaveTextContent('10/20 · 28 天');
    expect(due).not.toHaveClass('warn');
  });

  it('可以同時展開好幾筆：點下面那筆，上面那筆不會收起來', () => {
    render(<MobileDebts {...props()} />);
    const [a, b] = ['信用卡', '學貸'].map((name) => screen.getByRole('region', { name }).querySelector('.mx-debt-sum')!);
    fireEvent.click(a!);
    fireEvent.click(b!);
    expect(a).toHaveAttribute('aria-expanded', 'true');
    expect(b).toHaveAttribute('aria-expanded', 'true');
  });

  it('展開的貸款明細不重複卡面寫過的（剩幾期、這期應繳）；月付跟應繳不同時才列', () => {
    const { container } = render(<MobileDebts {...props()} />);
    const keys = () => [...container.querySelectorAll('.mx-debt-more dt')].map((e) => e.textContent);
    fireEvent.click(screen.getByRole('region', { name: '學貸' }).querySelector('.mx-debt-sum')!);
    expect(keys()).toEqual(['年利率', '繳款日', '扣款帳戶', '備註']);
    cleanup();
    const odd: Liability = { ...loan, due: { tracked: true, dueDate: '2026-09-10', paid: false, pending: true, suggested: 900, overduePeriods: 0 } };
    const next = render(<MobileDebts {...props({ snap: { ...snap, liabilities: [odd] } })} />);
    fireEvent.click(next.container.querySelector('.mx-debt-sum')!);
    expect(next.container.querySelector('.mx-debt-more')).toHaveTextContent('月付NT$1,500');
  });

  it('忽略本期送出中：標示處理中，連點也只送一次', async () => {
    let done!: (s: Snapshot) => void;
    api.updateLiability.mockReturnValue(new Promise<Snapshot>((r) => { done = r; }));
    const p = props({ snap: pendingLoan() });
    render(<MobileDebts {...p} />);
    fireEvent.click(screen.getByRole('region', { name: '學貸' }).querySelector('.mx-debt-sum')!);
    fireEvent.click(screen.getByRole('button', { name: '忽略本期' }));
    const busy = screen.getByRole('button', { name: '處理中…' });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(busy);
    expect(api.updateLiability).toHaveBeenCalledTimes(1);
    done(snap);
    await waitFor(() => expect(p.apply).toHaveBeenCalled());
  });

  it('隱藏總額：卡面與明細都遮住，不能從一筆負債看出合計', () => {
    setTotalsHidden(true);
    const usd: Liability = { ...card, id: 'usd', institution: '美金卡', currency: 'USD', balance: 900, fxRate: 32, twdValue: 28_800 };
    const { container } = render(<MobileDebts {...props({ snap: { ...snap, liabilities: [usd, loan] } })} />);
    container.querySelectorAll('.mx-debt-sum').forEach((b) => fireEvent.click(b));
    const debts = container.querySelectorAll('.mx-debt');
    expect(debts).toHaveLength(2);
    for (const el of debts) expect(el.textContent).not.toMatch(/NT\$|900/);
  });

  it('匯率是離線備援值：外幣負債的換算要講清楚', () => {
    const usd: Liability = { ...card, id: 'usd', institution: '美金卡', currency: 'USD', balance: 900, fxRate: 32, twdValue: 28_800 };
    const { container } = render(<MobileDebts {...props({ snap: { ...snap, fx: { ...snap.fx, source: 'fallback' }, liabilities: [usd] } })} />);
    fireEvent.click(container.querySelector('.mx-debt-sum')!);
    expect(container.querySelector('.mx-debt-more')).toHaveTextContent('台幣約NT$28,800＊');
  });

  it('沒有負債：說清楚，並能新增；唯讀就整段不出現', () => {
    const empty = { ...snap, liabilities: [], totals: { ...snap.totals, liabilities: 0 } };
    const p = props({ snap: empty });
    render(<MobileDebts {...p} />);
    expect(screen.getByRole('region', { name: '負債' })).toHaveTextContent('還沒有負債');
    fireEvent.click(screen.getByRole('button', { name: '新增債務' }));
    expect(p.open).toHaveBeenCalledWith({ kind: 'liability', row: null });
    cleanup();
    const { container } = render(<MobileDebts {...props({ snap: empty, canEdit: false })} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('唯讀：展開只有明細，沒有記一筆還款、忽略本期、編輯、刪除', () => {
    render(<MobileDebts {...props({ canEdit: false, snap: pendingLoan() })} />);
    for (const name of ['信用卡', '學貸']) fireEvent.click(screen.getByRole('region', { name }).querySelector('.mx-debt-sum')!);
    for (const name of ['記一筆還款', '忽略本期', '編輯', '刪除']) expect(screen.queryByRole('button', { name })).toBeNull();
  });

});

describe('手機帳戶頁頁首的 ⋯：帳戶與負債的動作合在一起', () => {
  const screenProps = (over: Partial<LiabilityScreenProps> & { cashId?: string | null } = {}) =>
    ({ ...props(over), sub: 'accounts', cashId: null, ...over }) as unknown as ScreenProps;

  it('帳戶的、負債的都在（新增還款帶好信用卡）；刪除這個帳戶是危險動作，排最後', () => {
    const p = screenProps();
    const items = fundsMenu(p);
    expect(items.map((i) => i.label)).toEqual(['新增帳戶', '換匯／轉帳', '新增還款', '新增債務', '刪除這個帳戶']);
    expect(items.at(-1)!.danger).toBe(true);
    items.find((i) => i.label === '新增還款')!.onSelect();
    expect(p.open).toHaveBeenCalledWith({ kind: 'repayment', preset: { liabilityId: card.id, amount: 28_457 } });
    items.find((i) => i.label === '新增債務')!.onSelect();
    expect(p.open).toHaveBeenLastCalledWith({ kind: 'liability', row: null });
    // 刪的是選中的那個帳戶（沒選就是第一個），先確認
    items.at(-1)!.onSelect();
    expect(p.ask).toHaveBeenCalledWith('刪除帳戶', expect.stringContaining(snap.cash[0]!.institution), expect.any(Function));
    const second = snap.cash[1]!;
    const q = screenProps({ cashId: second.id });
    fundsMenu(q).at(-1)!.onSelect();
    expect(q.ask).toHaveBeenCalledWith('刪除帳戶', expect.stringContaining(second.institution), expect.any(Function));
  });

  it('本機有銀行連線時多「同步帳戶」與「同步負債」，各開各的同步視窗；刪除仍在最後', () => {
    const p = screenProps({ snap: { ...snap, cashLinks: {} } });
    const items = fundsMenu(p);
    expect(items.map((i) => i.label)).toEqual(['新增帳戶', '同步帳戶', '換匯／轉帳', '新增還款', '同步負債', '新增債務', '刪除這個帳戶']);
    items.find((i) => i.label === '同步帳戶')!.onSelect();
    expect(p.open).toHaveBeenLastCalledWith({ kind: 'cashSync' });
    items.find((i) => i.label === '同步負債')!.onSelect();
    expect(p.open).toHaveBeenLastCalledWith({ kind: 'cashSync', target: 'liabilities' });
  });

  it('唯讀：沒有任何項目', () => {
    expect(fundsMenu(screenProps({ canEdit: false }))).toEqual([]);
  });
});
