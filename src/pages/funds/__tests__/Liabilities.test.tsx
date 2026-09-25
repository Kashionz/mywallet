import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { designData } from '../../../../e2e/fixtures/design-data';
import type { Ledger } from '../../../hooks/useLedger';
import type { Liability, Repayment, RepaymentsResponse, Snapshot } from '../../../types';
import MobileLiabilities from '../../mobile/MobileLiabilities';
import LiabilitiesPage from '../LiabilitiesPage';
import RepaymentsPage from '../RepaymentsPage';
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
  vi.useRealTimers();
});

const row = (name: string) => screen.getAllByRole('row').find((r) => r.classList.contains('lb-row') && r.textContent?.includes(name))!;

describe('資金 › 負債（桌機）', () => {
  it('hero：總餘額、13 天內到期（提醒色）、佔總資產', () => {
    const { container } = render(<LiabilitiesPage {...props()} />);
    expect(screen.getByText('資金 › 負債 · 總餘額')).toBeInTheDocument();
    const due = container.querySelector('.wb-kpi .v.warn')!;
    expect(due).toHaveTextContent('28,457');
    expect(screen.getByText('13 天內到期')).toBeInTheDocument();
    expect(screen.getByText('2.1%')).toBeInTheDocument();
  });

  it('負債表：類型、每期、到期、進度', () => {
    render(<LiabilitiesPage {...props()} />);
    const c = row('信用卡');
    expect(c).toHaveTextContent('循環');
    expect(c).toHaveTextContent('28,457');
    expect(c).toHaveTextContent('全額');
    expect(c.querySelector('.due')).toHaveClass('warn');
    expect(c.querySelector('.due')).toHaveTextContent('10/05 · 13 天');
    expect(c).toHaveTextContent('本期未繳');
    const l = row('學貸');
    expect(l).toHaveTextContent('分期');
    expect(l.querySelector('.due')).not.toHaveClass('warn');
    expect(l.querySelector('.due')).toHaveTextContent('每月 10 日');
    expect(l).toHaveTextContent('已還 3 期 · 剩 7 期');
    expect(within(l).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '30');
  });

  it('沒有任何一格用漲跌色', () => {
    const { container } = render(<LiabilitiesPage {...props()} />);
    expect(container.querySelectorAll('.up, .down')).toHaveLength(0);
  });

  it('登記還款（在還款紀錄頁）：只有信用卡在提醒 → 帶好信用卡與餘額', () => {
    const p = props();
    render(<RepaymentsPage {...p} />);
    fireEvent.click(screen.getByRole('button', { name: '登記還款' }));
    expect(p.open).toHaveBeenCalledWith({ kind: 'repayment', preset: { liabilityId: card.id, amount: 28_457 } });
  });

  it('點一列展開明細：年利率、剩餘期數、扣款帳戶、備註與動作；本期已繳就沒有「忽略本期」', () => {
    const p = props();
    const { container } = render(<LiabilitiesPage {...p} />);
    fireEvent.click(row('學貸'));
    expect(row('學貸')).toHaveAttribute('aria-expanded', 'true');
    const detail = within(container.querySelector<HTMLElement>('.lb-detail')!);
    expect(detail.getByText('1.775%')).toBeInTheDocument();
    expect(detail.getByText('7 期')).toBeInTheDocument();
    expect(detail.getByText('台新銀行')).toBeInTheDocument();
    expect(detail.getByText('就學貸款，共 29 期')).toBeInTheDocument();
    expect(detail.getByText('09/10 已繳 · 最近還款 09/10')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '忽略本期' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '記一筆還款' }));
    expect(p.open).toHaveBeenLastCalledWith({ kind: 'repayment', preset: { liabilityId: loan.id, amount: 1_500 } });
    fireEvent.click(screen.getByRole('button', { name: '編輯' }));
    expect(p.open).toHaveBeenLastCalledWith({ kind: 'liability', row: loan });
    fireEvent.click(screen.getByRole('button', { name: '刪除' }));
    expect(p.ask).toHaveBeenCalledWith('刪除負債', expect.stringContaining('還款紀錄會保留'), expect.any(Function));
  });

  it('忽略本期：送出整筆負債（termMonths 不能掉），只改 dueAckDate', async () => {
    const s = pendingLoan();
    const p = props({ snap: s });
    render(<LiabilitiesPage {...p} />);
    expect(row('學貸').querySelector('.due')).toHaveTextContent('09/10 · 逾期');
    fireEvent.click(row('學貸'));
    expect(screen.getByText(/09\/10 未繳/)).toBeInTheDocument();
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

  it('還款紀錄（自己一頁）：負數金額、本金／利息各一欄、扣款帳戶、備註；hero 本月已還、今年利息', () => {
    const { container } = render(<RepaymentsPage {...props()} />);
    const rows = container.querySelectorAll('.lb-rrow');
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveTextContent('09/10');
    expect(rows[0]).toHaveTextContent('−1,500');
    expect(rows[0]).toHaveTextContent('台新銀行');
    const cells = (i: number) => [...(rows[i]?.querySelectorAll('[role="cell"]') ?? [])].map((c) => c.textContent);
    // 日期、負債、金額、本金、利息、扣款帳戶、備註：桌機不再把利息／備註塞成附註
    expect(cells(0).slice(0, 7)).toEqual(['09/10', '學貸', '−1,500', '1,482', '18', '台新銀行', '']);
    // 沒拆利息：利息寫「—」，本金就是整筆；有備註的放在備註欄
    expect(cells(1).slice(3, 7)).toEqual(['5,000', '—', '台新銀行', '本期先繳部分']);
    expect(rows[0]?.querySelector('.lb-extras')).toBeNull();
    expect(container.querySelector('.wb-card-foot')).toHaveTextContent('共5 筆');
    // 9 月：09/10 的 1,500 ＋ 09/05 的 5,000；今年利息 18 ＋ 20 ＋ 22
    expect(screen.getByText('本月已還').previousElementSibling).toHaveTextContent('6,500');
    expect(screen.getByText('今年利息').previousElementSibling).toHaveTextContent('60');
  });

  it('還款紀錄的表格只含列：標題在表格外、用 aria-labelledby 命名', () => {
    render(<RepaymentsPage {...props()} />);
    const table = screen.getByRole('table', { name: '還款紀錄' });
    expect(within(table).getAllByRole('row')).toHaveLength(6); // 表頭 ＋ 5 筆
    expect(within(table).queryByText('還款紀錄')).toBeNull();
  });

  it('刪還款紀錄：確認框講明不還原現金與負債；確定後刪、重載帳與 snapshot', async () => {
    const p = props();
    render(<RepaymentsPage {...p} />);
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
    render(<RepaymentsPage {...p} />);
    fireEvent.click(screen.getAllByRole('button', { name: '編輯還款紀錄' })[1]!);
    expect(p.open).toHaveBeenCalledWith({ kind: 'repayment', row: expect.objectContaining({ date: '2026-09-05' }) });
  });

  it('唯讀（canEdit=false）：沒有任何寫入的入口', () => {
    render(<LiabilitiesPage {...props({ canEdit: false, snap: pendingLoan() })} />);
    expect(screen.queryByRole('button', { name: '登記還款' })).toBeNull();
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
        [card.id]: { source: 'esun', key: 'esun:card:TWD', label: '玉山銀行信用卡', state: 'active', lastSyncedAt: null, lastAppliedAmount: null },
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
    // 負債頁的主動作是新增債務（hero 一顆、空狀態一顆，都帶 ＋）；登記還款在還款紀錄頁
    const adds = screen.getAllByRole('button', { name: '新增債務' });
    expect(adds).toHaveLength(2);
    for (const b of adds) expect(b.querySelector('svg')).not.toBeNull();
    expect(screen.queryByRole('button', { name: '登記還款' })).toBeNull();
    cleanup();
    // 還款紀錄頁：還在讀是「讀取中…」，不是「還沒有還款紀錄」；hero 的數字是「—」
    render(<RepaymentsPage {...p} />);
    expect(screen.getByText('讀取中…')).toBeInTheDocument();
    expect(screen.queryByText(/還沒有還款紀錄/)).toBeNull();
    expect(screen.getByRole('button', { name: '登記還款' })).toBeDisabled();
    expect(screen.getByText('本月已還').previousElementSibling).toHaveTextContent('—');
  });

  it('負債頁底部：今年已還、「看還款紀錄 →」到還款紀錄頁', () => {
    const p = props();
    const { container } = render(<LiabilitiesPage {...p} />);
    expect(container.querySelector('.wb-card-foot .v')).toHaveTextContent('32,340');
    expect(container.querySelector('.lb-rrow')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '看還款紀錄 →' }));
    expect(p.goto).toHaveBeenCalledWith({ group: 'funds', sub: 'repayments' });
  });

  it('還款紀錄還沒回來：進度寫「—」，不閃「本期未繳」「0 / 7 期」；今年已還也是「—」', () => {
    const { container } = render(<LiabilitiesPage {...props({ repayments: { ...ledger(), data: null } })} />);
    expect(row('信用卡').querySelector('.cap')).toHaveTextContent('—');
    expect(row('學貸').querySelector('.cap')).toHaveTextContent('—');
    expect(container.querySelector('.wb-card-foot .v')).toHaveTextContent('—');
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
    expect(screen.getByText('320,000')).toBeInTheDocument();
  });
});

describe('資金 › 負債（手機）', () => {
  it('負債卡：負數餘額、到期、每期、進度；點開有同樣的動作', () => {
    const p = props();
    render(<MobileLiabilities {...p} />);
    const c = screen.getByRole('region', { name: '信用卡' });
    expect(c).toHaveTextContent('−28,457');
    expect(c).toHaveTextContent('10/05 · 13 天');
    expect(c).toHaveTextContent('每期 全額');
    expect(c).toHaveTextContent('本期未繳');
    expect(screen.getByRole('region', { name: '學貸' })).toHaveTextContent('已還 3 期 · 剩 7 期');
    fireEvent.click(within(c).getByRole('button', { expanded: false }));
    fireEvent.click(within(c).getByRole('button', { name: '記一筆還款' }));
    expect(p.open).toHaveBeenCalledWith({ kind: 'repayment', preset: { liabilityId: card.id, amount: 28_457 } });
  });

  it('還款紀錄：最近 5 筆、點一列出編輯／刪除、今年已還', () => {
    const extra = designData.repayments!.repayments.map((r, i) => ({ ...r, id: `old-${i}`, date: r.date.replace('2026', '2025') }));
    const p = props({ repayments: ledger([...designData.repayments!.repayments, ...extra]) });
    const { container } = render(<MobileLiabilities {...p} />);
    expect(container.querySelectorAll('.lb-mrow')).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: '全部 10 筆' }));
    expect(container.querySelectorAll('.lb-mrow')).toHaveLength(10);
    expect(container.querySelector('.lb-mfoot')).toHaveTextContent('今年已還32,340');

    fireEvent.click(container.querySelector('.lb-mrow')!);
    expect(screen.getByText('刪除紀錄不還原現金與負債')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '刪除' }));
    expect(p.ask).toHaveBeenCalledWith('刪除還款紀錄', expect.stringContaining('不還原現金與負債'), expect.any(Function));
  });

  it('唯讀：列不能點', () => {
    const { container } = render(<MobileLiabilities {...props({ canEdit: false })} />);
    expect(container.querySelector('button.lb-mrow')).toBeNull();
  });

  it('hero ⋯：登記還款（帶信用卡）、新增債務；唯讀沒有', () => {
    const p = { ...props(), sub: 'liabilities' } as unknown as ScreenProps;
    const items = fundsMenu(p);
    expect(items.map((i) => i.label)).toEqual(['登記還款', '新增債務']);
    items[0]!.onSelect();
    expect(p.open).toHaveBeenCalledWith({ kind: 'repayment', preset: { liabilityId: card.id, amount: 28_457 } });
    items[1]!.onSelect();
    expect(p.open).toHaveBeenLastCalledWith({ kind: 'liability', row: null });
    expect(fundsMenu({ ...p, canEdit: false })).toEqual([]);
  });
});
