import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { designData, DESIGN_IDS } from '../../../../e2e/fixtures/design-data';
import { sliceHistory } from '../../../../e2e/fixtures/backend-logic';
import { api } from '../../../api';
import HoldingsTable from '../../../components/HoldingsTable';
import type { HistoryState } from '../../../hooks/useHistory';
import type { Ledger } from '../../../hooks/useLedger';
import type { SubId } from '../../../nav';
import { flowRows } from '../../../selectors/cashflow';
import { holdingViews, sortHoldings } from '../../../selectors/holdings';
import { rangeDef, trendSeries, type RangeId } from '../../../selectors/history';
import type { History } from '../../../types';
import type { Ledgers, ScreenProps } from '../../types';
import { resetHoldingAmountsHiddenForTests, setHoldingAmountsHidden } from '../../../privacy';
import { overviewActions } from '../actions';
import OverviewScreen, { overviewMenu } from '../routes';
import DesktopOverview, { type OverviewSection } from '../DesktopOverview';
import MobileOverview, { type MobileOverviewSection } from '../../mobile/MobileOverview';
import TrendChart from '../TrendChart';
import { resetTrendRange, setTrendRange, useTrend, useTrendRange, type TrendState } from '../useTrend';

const NOW = new Date('2026-09-22T12:00:00+08:00');
const snap = designData.snapshot;
const historyOf = (id: RangeId): History => sliceHistory(designData.history.points, rangeDef(id).days);
const seriesOf = (id: RangeId) => trendSeries(historyOf(id).points, id);

const ledger = <T,>(data: T | null | undefined): Ledger<T> => ({
  data: data ?? null,
  error: '',
  notice: '',
  setNotice: vi.fn(),
  reload: vi.fn().mockResolvedValue(undefined),
});

const LEDGERS: Ledgers = {
  trades: ledger(designData.trades),
  expenses: ledger(designData.expenses),
  incomes: ledger(designData.incomes),
  recurringExpenses: ledger(designData.recurringExpenses),
  fx: ledger(designData.fxTransfers),
  repayments: ledger(designData.repayments),
  dividends: ledger(designData.dividends),
  rewards: ledger(designData.dividendRewards),
};

const FLOW = flowRows(
  {
    expenses: designData.expenses,
    incomes: designData.incomes,
    recurringExpenses: designData.recurringExpenses,
    repayments: designData.repayments,
  },
  snap.fx.rates,
);

const history90: HistoryState = { data: historyOf('90D'), error: '' };

/** `section`：直接指定總覽的區塊（2026-12 改版後淨值走勢、配置、現金流、手機今天／結構／走勢不再是子分頁） */
type OvProps = ScreenProps & { section?: string };

function Overview(p: OvProps) {
  if (!p.section) return <OverviewScreen {...p} />;
  return p.isMobile ? (
    <MobileOverview {...p} section={p.section as MobileOverviewSection} />
  ) : (
    <DesktopOverview {...p} section={p.section as OverviewSection} />
  );
}

function screenProps(over: Partial<OvProps> = {}): OvProps {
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
    sub: 'home',
    isMobile: false,
    ledgers: LEDGERS,
    flow: FLOW,
    historyRevision: 'r1',
    history90,
    trend90: seriesOf('90D'),
    holdSort: { key: 'mv', dir: -1 },
    onHoldSort: vi.fn(),
    cashId: null,
    onCashId: vi.fn(),
    reloadSnapshot: vi.fn().mockResolvedValue(undefined),
    onError: vi.fn(),
    notify: vi.fn(),
    ...over,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.spyOn(api, 'brokers').mockResolvedValue({ suggestions: [] });
  vi.spyOn(api, 'history').mockImplementation(async (days = 0) => sliceHistory(designData.history.points, days));
});

afterEach(() => {
  cleanup();
  act(() => resetTrendRange());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const trendState = (over: Partial<TrendState> = {}): TrendState => ({
  range: '90D',
  setRange: vi.fn(),
  series: seriesOf('90D'),
  seriesRange: '90D',
  error: '',
  ...over,
});

/* ---------- 走勢區間 store 與 useTrend ---------- */

describe('走勢區間', () => {
  it('模組層的 store：一個畫面選了 1Y，另一個（全部 ⇄ 淨值走勢）也是 1Y', () => {
    const a = renderHook(() => useTrendRange());
    const b = renderHook(() => useTrendRange());
    expect(a.result.current[0]).toBe('90D');
    act(() => a.result.current[1]('1Y'));
    expect(b.result.current[0]).toBe('1Y');
    b.unmount();
    const c = renderHook(() => useTrendRange());
    expect(c.result.current[0]).toBe('1Y');
  });

  it('90D 用 App 已經抓好的那份，不另外打 /api/history', () => {
    const { result } = renderHook(() =>
      useTrend({ historyRevision: 'r', history90, trend90: seriesOf('90D'), enabled: true }),
    );
    expect(result.current.series?.delta).toBe(144_643);
    expect(api.history).not.toHaveBeenCalled();
  });

  it('其他區間自己抓；換區間時先留著舊的那段，標著它自己的區間', async () => {
    let release: (() => void) | null = null;
    vi.mocked(api.history).mockImplementation(async (days = 0) => {
      if (days === 30) await new Promise<void>((r) => (release = r));
      return sliceHistory(designData.history.points, days);
    });
    const { result } = renderHook(() =>
      useTrend({ historyRevision: 'r', history90, trend90: seriesOf('90D'), enabled: true }),
    );
    act(() => setTrendRange('1Y'));
    // 第一次換區間、1 年的還沒回來：先畫 App 已經有的 90 天（標著 90D），不閃成空白
    expect(result.current.range).toBe('1Y');
    expect(result.current.seriesRange).toBe('90D');
    expect(result.current.series?.delta).toBe(144_643);
    await waitFor(() => expect(result.current.series?.delta).toBe(296_643));
    expect(result.current.seriesRange).toBe('1Y');
    expect(api.history).toHaveBeenLastCalledWith(365, expect.any(AbortSignal));

    act(() => setTrendRange('30D'));
    expect(result.current.range).toBe('30D');
    // 30 天的還沒回來：畫的仍是 1 年那段，而且說明寫 1 年
    expect(result.current.seriesRange).toBe('1Y');
    await waitFor(() => expect(release).not.toBeNull());
    await act(async () => release!());
    await waitFor(() => expect(result.current.seriesRange).toBe('30D'));
    expect(result.current.series?.delta).toBe(44_643);
  });

  it('換到別的區間抓失敗：不拿 90 天的冒充，回報錯誤', async () => {
    vi.mocked(api.history).mockRejectedValue(new Error('讀取歷史失敗'));
    const { result } = renderHook(() =>
      useTrend({ historyRevision: 'r', history90, trend90: seriesOf('90D'), enabled: true }),
    );
    act(() => setTrendRange('ALL'));
    await waitFor(() => expect(result.current.error).toBe('讀取歷史失敗'));
    expect(result.current.series).toBeNull();
    expect(result.current.seriesRange).toBe('ALL');
  });

  it('抓過的區間跨掛載保留：切子分頁（重新掛載）時直接用、不重抓，也不先閃回 90 天', async () => {
    const first = renderHook(() =>
      useTrend({ historyRevision: 'r', history90, trend90: seriesOf('90D'), enabled: true }),
    );
    act(() => setTrendRange('1Y'));
    await waitFor(() => expect(first.result.current.seriesRange).toBe('1Y'));
    first.unmount();
    expect(api.history).toHaveBeenCalledTimes(1);

    // 重新掛載（總覽換子分頁）：第一個 render 就是 1 年那段
    const second = renderHook(() =>
      useTrend({ historyRevision: 'r', history90, trend90: seriesOf('90D'), enabled: true }),
    );
    expect(second.result.current.seriesRange).toBe('1Y');
    expect(second.result.current.series?.delta).toBe(296_643);
    expect(api.history).toHaveBeenCalledTimes(1);

    // 報價更新（revision 換了）才重抓；新的回來之前先畫舊的那段 1 年
    second.unmount();
    const third = renderHook(() =>
      useTrend({ historyRevision: 'r2', history90, trend90: seriesOf('90D'), enabled: true }),
    );
    expect(third.result.current.seriesRange).toBe('1Y');
    await waitFor(() => expect(api.history).toHaveBeenCalledTimes(2));
  });

  it('沒有 snapshot 時不抓', () => {
    act(() => setTrendRange('ALL'));
    renderHook(() => useTrend({ historyRevision: 'r', history90, trend90: null, enabled: false }));
    expect(api.history).not.toHaveBeenCalled();
  });
});

/* ---------- 走勢圖 ---------- */

describe('TrendChart', () => {
  it('區間鈕：選中的 aria-pressed，點別的回報', () => {
    const setRange = vi.fn();
    render(<TrendChart variant="card" trend={trendState({ setRange })} />);
    const group = screen.getByRole('group', { name: '走勢區間' });
    expect(within(group).getByRole('button', { name: '90D' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(group).getByRole('button', { name: '1Y' }));
    expect(setRange).toHaveBeenCalledWith('1Y');
  });

  it('卡片版：三條格線、淨資產線＋成本虛線，線貼齊左右兩邊；X 軸刻度五格', () => {
    const { container } = render(<TrendChart variant="card" trend={trendState()} />);
    expect(container.querySelector('svg')).toHaveAttribute('viewBox', '0 0 760 116');
    expect(container.querySelectorAll('line.grid')).toHaveLength(3);
    const main = container.querySelector('path.main')!.getAttribute('d')!;
    expect(main.startsWith('M0.0,')).toBe(true);
    expect(main).toMatch(/L760\.0,[\d.]+$/);
    expect(container.querySelector('path.cost')).not.toBeNull();
    expect(container.querySelector('path.main')).toHaveAttribute('vector-effect', 'non-scaling-stroke');
    expect([...container.querySelectorAll('.ov-ticks span')].map((s) => s.textContent)).toEqual(
      seriesOf('90D').ticks,
    );
  });

  it('全高版：標題列有區間變化、圖例寫成本基準、區間統計（最高／最低／最大回撤）', () => {
    const { container } = render(<TrendChart variant="full" trend={trendState()} />);
    expect(container.querySelector('svg')).toHaveAttribute('viewBox', '0 0 760 300');
    expect(container.querySelectorAll('line.grid')).toHaveLength(4);
    expect(container.querySelector('.ov-trend-delta')).toHaveTextContent('+NT$144,643 +8.45%');
    expect(container.querySelector('.ov-trend-delta')).toHaveClass('up');
    const legend = container.querySelector('.ov-legend')!;
    expect(legend).toHaveTextContent('淨資產');
    expect(legend).toHaveTextContent('成本基準');
    expect(legend).toHaveTextContent('最高');
    expect(legend).toHaveTextContent('最大回撤');
    expect(legend).toHaveTextContent('淨值 NT$1,856,643');
    expect(legend).toHaveTextContent('成本基準 NT$1,833,443');
    expect(legend).not.toHaveTextContent('投入成本');
    // 設計稿的全高圖：線寬是 viewBox 單位、跟著圖拉高（卡片版是固定像素）
    expect(container.querySelector('path.main')).not.toHaveAttribute('vector-effect');
    expect(container.querySelector('path.cost')).not.toHaveAttribute('vector-effect');
  });

  it('「全部」：前段沒有淨資產 → 另外畫總資產脈絡線、圖例多一個總資產', () => {
    const { container } = render(
      <TrendChart variant="full" trend={trendState({ range: 'ALL', seriesRange: 'ALL', series: seriesOf('ALL') })} />,
    );
    expect(container.querySelector('path.ctx')).not.toBeNull();
    expect(container.querySelector('.ov-legend')).toHaveTextContent('總資產');
    expect(container.querySelector('path.main')!.getAttribute('d')!.startsWith('M0.0')).toBe(false);
  });

  it('手機版：320×96、沒有成本線、沒有圖例', () => {
    const { container } = render(<TrendChart variant="mobile" trend={trendState()} />);
    expect(container.querySelector('svg')).toHaveAttribute('viewBox', '0 0 320 96');
    expect(container.querySelector('path.cost')).toBeNull();
    expect(container.querySelector('.ov-legend')).toBeNull();
    expect(container.querySelector('.m-card')).not.toBeNull();
  });

  it('滑過：十字線、點、讀數（日期、淨資產、成本基準、未實現、負債）；離開就收', () => {
    const { container } = render(<TrendChart variant="full" trend={trendState()} />);
    const plot = container.querySelector('.ov-plot') as HTMLElement;
    plot.getBoundingClientRect = () => ({ left: 100, width: 1000, top: 0, height: 300, right: 1100, bottom: 300, x: 100, y: 0, toJSON: () => ({}) });
    fireEvent.pointerMove(plot, { clientX: 1100, pointerType: 'mouse' });
    const tip = screen.getByRole('status');
    expect(tip).toHaveTextContent('2026-09-22');
    expect(tip).toHaveTextContent('淨資產NT$1,856,643');
    // 虛線跟淨資產比：成本基準 1,872,400 − 負債 38,957；兩線落差 = 未實現
    expect(tip).toHaveTextContent('成本基準NT$1,833,443');
    expect(tip).toHaveTextContent('未實現+NT$23,200');
    expect(tip).toHaveTextContent('負債NT$38,957');
    expect(tip).toHaveClass('flip');
    expect(container.querySelector('line.cross')).not.toBeNull();
    expect(container.querySelector('.ov-dot')).not.toBeNull();

    fireEvent.pointerMove(plot, { clientX: 100, pointerType: 'mouse' });
    expect(screen.getByRole('status')).toHaveTextContent(seriesOf('90D').dates[0]!);
    expect(screen.getByRole('status')).not.toHaveClass('flip');

    fireEvent.pointerLeave(plot, { pointerType: 'mouse' });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('方向鍵逐日移動讀數，Esc 收起', () => {
    const { container } = render(<TrendChart variant="card" trend={trendState()} />);
    const plot = container.querySelector('.ov-plot') as HTMLElement;
    const dates = seriesOf('90D').dates;
    fireEvent.keyDown(plot, { key: 'ArrowLeft' });
    expect(screen.getByRole('status')).toHaveTextContent(dates.at(-2)!);
    fireEvent.keyDown(plot, { key: 'ArrowRight' });
    fireEvent.keyDown(plot, { key: 'ArrowRight' });
    expect(screen.getByRole('status')).toHaveTextContent(dates.at(-1)!);
    fireEvent.keyDown(plot, { key: 'Escape' });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('那天還沒有淨資產：讀數寫總資產，不寫負債 0', () => {
    const all = seriesOf('ALL');
    const { container } = render(
      <TrendChart variant="full" trend={trendState({ range: 'ALL', seriesRange: 'ALL', series: all })} />,
    );
    // 「全部」有近千個交易日：一鍵一鍵按回第一天，每一下都重 render 整張圖（全套平行跑時會逾時）。
    // 直接滑到最左邊就是第一天；再按一次左鍵確認停在第一天、不會越界。
    const plot = container.querySelector('.ov-plot') as HTMLElement;
    plot.getBoundingClientRect = () => ({ left: 100, width: 1000, top: 0, height: 300, right: 1100, bottom: 300, x: 100, y: 0, toJSON: () => ({}) });
    fireEvent.pointerMove(plot, { clientX: 100, pointerType: 'mouse' });
    fireEvent.keyDown(plot, { key: 'ArrowLeft' });
    const tip = screen.getByRole('status');
    expect(tip).toHaveTextContent(all.dates[0]!);
    expect(tip).toHaveTextContent('總資產');
    expect(tip).not.toHaveTextContent('負債');
  });

  it('空的、錯誤、載入中', () => {
    const empty = { ...seriesOf('90D'), dates: [], net: [], cost: [], total: [], ticks: [], delta: null, pct: null, stats: null };
    const { rerender, container } = render(<TrendChart variant="card" trend={trendState({ series: empty })} />);
    expect(screen.getByText(/還沒有歷史資料/)).toBeInTheDocument();
    rerender(<TrendChart variant="card" trend={trendState({ series: null, error: '500 Internal Server Error' })} />);
    // 錯誤講是哪一份資料讀不到
    expect(screen.getByText('讀取走勢失敗：500 Internal Server Error')).toBeInTheDocument();
    rerender(<TrendChart variant="card" trend={trendState({ series: null })} />);
    expect(container.querySelector('path.main')).toBeNull();
    expect(container.querySelectorAll('line.grid')).toHaveLength(3);
    // 還在抓：講「讀取中…」，不是一張只有格線的空圖（桌機卡片、全高、手機都一樣）
    expect(screen.getByText('讀取中…')).toBeInTheDocument();
    rerender(<TrendChart variant="mobile" trend={trendState({ series: null })} />);
    expect(screen.getByText('讀取中…')).toBeInTheDocument();
  });
});

/* ---------- 桌機畫面 ---------- */

describe('總覽（桌機）', () => {
  it('hero：淨資產、今日、90 天、結構條、負債與總資產、五列 KPI', () => {
    const { container } = render(<Overview {...screenProps()} />);
    const hero = container.querySelector('.ov-hero') as HTMLElement;
    expect(within(hero).getByText('淨資產 · TWD')).toBeInTheDocument();
    expect(hero.querySelector('.ov-big')).toHaveTextContent('NT$1,856,643');
    expect(hero.querySelector('[data-kpi="day"]')).toHaveTextContent('+NT$5,580今日 +0.40%');
    expect(hero.querySelector('[data-kpi="range"]')).toHaveTextContent('+NT$144,64390 天 +8.45%');
    expect(within(hero).getByRole('img', { name: '資產結構：台股 73.6%、現金 26.4%' })).toBeInTheDocument();
    expect(hero.querySelector('.ov-hero-nums')).toHaveTextContent(
      '台股73.6%NT$1,395,600現金26.4%NT$500,000負債 −NT$38,957總資產 NT$1,895,600',
    );
    expect([...hero.querySelectorAll('.ov-kpi')].map((k) => k.textContent)).toEqual([
      '未實現損益+NT$23,200',
      '含息報酬+NT$28,200',
      '投入成本NT$1,372,400',
      '本月淨流入+NT$20,220',
      '目標偏離+3.6pp',
    ]);
    expect(hero.querySelector('[data-kpi="drift"] dd')).toHaveClass('warn');
    expect(hero.querySelector('[data-kpi="monthNet"] dd')).not.toHaveClass('up');
  });

  it('收支帳還沒回來：本月淨流入「—」；沒有負債：不寫負債', () => {
    const noLia = { ...snap, totals: { ...snap.totals, liabilities: 0, netWorth: snap.totals.total } };
    const { container } = render(<Overview {...screenProps({ flow: null, snap: noLia })} />);
    expect(container.querySelector('[data-kpi="monthNet"] dd')).toHaveTextContent('—');
    expect(container.querySelector('.ov-hero-nums')).not.toHaveTextContent('負債');
  });

  it('hero 的區間變化跟著走勢圖選的區間（1Y → 「1 年 +19.02%」）', async () => {
    const { container } = render(<Overview {...screenProps()} />);
    fireEvent.click(screen.getByRole('button', { name: '1Y' }));
    await waitFor(() =>
      expect(container.querySelector('[data-kpi="range"]')).toHaveTextContent('+NT$296,6431 年 +19.02%'),
    );
  });

  it('全部：走勢卡 ＋ 9 欄持股卡（含均價、靜態表頭、TOTAL 列），「看明細 →」去投資 › 持股', () => {
    const props = screenProps();
    render(<Overview {...props} />);
    expect(screen.getByRole('region', { name: '淨值走勢' })).toBeInTheDocument();
    const table = screen.getByRole('table', { name: '持股明細' });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      '股票',
      '股數',
      '均價',
      '現價',
      '單日漲跌',
      '市值',
      '佔總資產',
      '未實現損益',
    ]);
    expect(within(table).queryAllByRole('button', { name: /市值/ })).toHaveLength(0);
    expect(table.querySelector('.ht-row .c-avg')).toBeInTheDocument();
    // 合計列的佔總資產 = 全部持股 ÷ 總資產（1,395,600 ÷ 1,895,600）
    expect(table.querySelector('.ht-total')).toHaveTextContent('合計成本 NT$1,372,400NT$1,395,60073.6%+NT$23,200(+1.69%)');
    expect(table).toHaveTextContent('持股 · 7 檔');
    fireEvent.click(within(table).getByRole('button', { name: '看明細 →' }));
    expect(props.goto).toHaveBeenCalledWith({ group: 'invest', sub: 'holdings' });
  });

  it('全部：持股卡 8 欄含均價，點一列開個股明細視窗，不在卡片裡展開', () => {
    const props = screenProps();
    render(<Overview {...props} />);
    const table = screen.getByRole('table', { name: '持股明細' });
    expect(within(table).getAllByRole('columnheader')).toHaveLength(8);
    expect(within(table).getByRole('columnheader', { name: '均價' })).toBeInTheDocument();
    const row = table.querySelector('.ht-row') as HTMLElement;
    expect(row).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(row);
    expect(props.open).toHaveBeenCalledWith({ kind: 'stockDetail', stockId: expect.any(String) });
    expect(table.querySelector('.ht-detail')).toBeNull();
    fireEvent.click(within(table).getByRole('button', { name: '看明細 →' }));
    expect(props.goto).toHaveBeenCalledWith({ group: 'invest', sub: 'holdings' });
  });

  it('淨值走勢：全高圖', () => {
    const { container } = render(<Overview {...screenProps({ section: 'trend' })} />);
    expect(container.querySelector('.ov-trend.full')).not.toBeNull();
  });

  it('資產配置：配置分析、目標條 ＋ 再平衡建議、再平衡監控同一頁', () => {
    render(<Overview {...screenProps({ section: 'allocation' })} />);
    expect(screen.getByRole('region', { name: '目標偏離' })).toHaveTextContent('需調整');
    expect(screen.getByRole('region', { name: '再平衡建議' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '資產配置分析' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '再平衡監控' })).toBeInTheDocument();
  });

  it('沒設目標：可以編輯時有「設定目標」鈕', () => {
    const props = screenProps({ section: 'allocation', snap: { ...snap, rebalance: { ...snap.rebalance, enabled: false } } });
    render(<Overview {...props} />);
    fireEvent.click(screen.getByRole('button', { name: '設定目標' }));
    expect(props.open).toHaveBeenCalledWith({ kind: 'targets' });
  });

  it('現金流：收入／支出／還款三條、淨流入、分類佔比 · 9 月、相較 8 月（不上漲跌色）', () => {
    const { container } = render(<Overview {...screenProps({ section: 'cashflow' })} />);
    const flow = screen.getByRole('region', { name: '本月現金流' });
    expect([...flow.querySelectorAll('.ov-fbar')].map((b) => b.textContent)).toEqual([
      '收入NT$68,000',
      '支出NT$41,280',
      '還款NT$6,500',
    ]);
    expect((flow.querySelector('.ov-fbar.expense .fill') as HTMLElement).style.width).toBe('60.7%');
    expect(flow).toHaveTextContent('淨流入+NT$20,220');
    const cats = screen.getByRole('region', { name: '分類佔比' });
    expect(cats).toHaveTextContent('分類佔比 · 9 月');
    expect(cats).toHaveTextContent('居住NT$18,000 43.6%');
    expect(cats.querySelector('.ov-flow-foot')).toHaveTextContent('相較 8 月−NT$3,140');
    expect(container.querySelector('.ov-flow-foot .v.down')).toBeNull();
  });

  it('現金流：收支帳還沒回來 → 「—」，分類佔比說「讀取中…」', () => {
    render(<Overview {...screenProps({ section: 'cashflow', flow: null })} />);
    expect(screen.getByRole('region', { name: '本月現金流' })).toHaveTextContent('淨流入—');
    expect(screen.getByRole('region', { name: '分類佔比' })).toHaveTextContent('讀取中…');
  });

  it('現金流：有一本收支帳讀取失敗 → 說讀取失敗與原因，不是一直「讀取中」', () => {
    const ledgers = { ...LEDGERS, expenses: { ...ledger(null), error: '後端爆了' } };
    render(<Overview {...screenProps({ section: 'cashflow', flow: null, ledgers })} />);
    const cats = screen.getByRole('region', { name: '分類佔比' });
    expect(cats).toHaveTextContent('讀取失敗：後端爆了');
    expect(cats).not.toHaveTextContent('讀取中');
  });
});

/* ---------- ⋯ 選單 ---------- */

describe('總覽的 ⋯', () => {
  const labels = (sub: SubId, over: Partial<ScreenProps> = {}) =>
    overviewActions({ ...screenProps(over), sub }, NOW).map((i) => i.label);

  it('首頁：快到期的負債「記一筆還款」＋ 調整目標配置', () => {
    expect(labels('home')).toEqual(['記一筆還款 · 信用卡', '調整目標配置']);
  });

  it('記一筆還款：開還款表單並帶好負債與金額（不會自動扣款）', () => {
    const props = screenProps();
    overviewActions({ ...props, sub: 'home' }, NOW)[0]!.onSelect();
    expect(props.open).toHaveBeenCalledWith({
      kind: 'repayment',
      preset: { liabilityId: DESIGN_IDS.card, amount: 28_457 },
    });
  });

  it('持股：新增持股與同步庫存；配置：調整目標、再平衡試算；其他沒有', () => {
    expect(labels('holdings')).toEqual(['新增持股', '同步庫存']);
    expect(labels('allocation')).toEqual(['調整目標配置', '再平衡試算']);
    expect(labels('ai')).toEqual([]);
    expect(labels('cashflow')).toEqual([]);
  });

  it('再平衡試算：直接開試算視窗（只算不寫）', () => {
    const props = screenProps();
    overviewActions({ ...props, sub: 'allocation' }, NOW).find((i) => i.key === 'sim')!.onSelect();
    expect(props.open).toHaveBeenCalledWith({ kind: 'rebalanceSim' });
    expect(props.goto).not.toHaveBeenCalled();
  });

  it('唯讀（雲端不能改）：沒有任何寫入入口（只剩只算不寫的試算）', () => {
    expect(labels('home', { canEdit: false })).toEqual([]);
    expect(labels('allocation', { canEdit: false })).toEqual(['再平衡試算']);
    expect(labels('holdings', { canEdit: false, canBroker: false })).toEqual([]);
  });

  it('沒設目標時寫「設定目標配置」（沒有目標就沒有試算）；手機 hero 的 ⋯ 是同一份', () => {
    const noTargets = { ...snap, rebalance: { ...snap.rebalance, enabled: false } };
    expect(labels('allocation', { snap: noTargets })).toEqual(['設定目標配置']);
    expect(overviewMenu({ ...screenProps({ isMobile: true }) }).map((i) => i.label)).toContain(
      '調整目標配置',
    );
  });

  it('桌機 hero 右上：有項目才出現 ⋯', () => {
    const { container, rerender } = render(<Overview {...screenProps()} />);
    expect(within(container.querySelector('.ov-hero') as HTMLElement).getByRole('button', { name: '更多動作' })).toBeInTheDocument();
    rerender(<Overview {...screenProps({ sub: 'ai' })} />);
    expect(within(container.querySelector('.ov-hero') as HTMLElement).queryByRole('button', { name: '更多動作' })).toBeNull();
  });
});

/* ---------- 手機 ---------- */

describe('總覽（手機）', () => {
  it('今天：四列、點待繳開「記一筆還款」', () => {
    const props = screenProps({ section: 'today', isMobile: true });
    render(<Overview {...props} />);
    const today = screen.getByRole('region', { name: '今天' });
    const rows = within(today).getAllByRole('button');
    expect(rows.map((r) => r.textContent)).toEqual([
      '待繳 · 信用卡 10/05NT$28,457',
      '待領股息 · 2 筆NT$7,500',
      '本月淨流入+NT$20,220',
      '目標偏離+3.6pp',
    ]);
    fireEvent.click(rows[0]!);
    expect(props.open).toHaveBeenCalledWith({
      kind: 'repayment',
      preset: { liabilityId: DESIGN_IDS.card, amount: 28_457 },
    });
    fireEvent.click(rows[1]!);
    expect(props.goto).toHaveBeenCalledWith({ group: 'invest', sub: 'dividends' });
    fireEvent.click(rows[2]!);
    expect(props.goto).toHaveBeenCalledWith({ group: 'flow', sub: 'ledger' });
    fireEvent.click(rows[3]!);
    expect(props.goto).toHaveBeenCalledWith({ group: 'invest', sub: 'allocation' });
  });

  it('今天：唯讀時待繳改成去負債頁', () => {
    const props = screenProps({ section: 'today', isMobile: true, canEdit: false });
    render(<Overview {...props} />);
    fireEvent.click(within(screen.getByRole('region', { name: '今天' })).getAllByRole('button')[0]!);
    expect(props.open).not.toHaveBeenCalled();
    expect(props.goto).toHaveBeenCalledWith({ group: 'funds', sub: 'liabilities' });
  });

  it('今天：持股前 4 檔（佔比、股數、均價、單日 K 棒、市值與未實現），點列開個股明細', () => {
    const props = screenProps({ section: 'today', isMobile: true });
    render(<Overview {...props} />);
    const card = screen.getByRole('region', { name: '持股' });
    expect(card).toHaveTextContent('持股 · 前 4 檔');
    const rows = card.querySelectorAll('.ov-mh-row');
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveTextContent('2330 台積電31.1% · 500 股均價 NT$1,080+0.68%NT$590,000+NT$50,000');
    expect(rows[0]!.querySelector('.day-candle svg rect')).not.toBeNull();
    expect(rows[0]).toHaveTextContent('均價');
    fireEvent.click(rows[1]!);
    expect(props.open).toHaveBeenCalledWith({ kind: 'stockDetail', stockId: DESIGN_IDS.stock['2603'] });
    fireEvent.click(within(card).getByRole('button', { name: '看全部' }));
    expect(props.goto).toHaveBeenCalledWith({ group: 'invest', sub: 'holdings' });
  });

  it('結構：16px 結構條（現金只寫「現金」）、圖例四列、帳戶分佈；點帳戶去資金 › 帳戶', () => {
    const props = screenProps({ section: 'structure', isMobile: true });
    const { container } = render(<Overview {...props} />);
    expect(container.querySelector('.ov-struct.sm')).toHaveTextContent('台股 73.6%現金');
    expect([...container.querySelectorAll('.ov-lrows .lr')].map((r) => r.textContent)).toEqual([
      '台股NT$1,395,600',
      '現金NT$500,000',
      '負債−NT$38,957',
      '淨資產NT$1,856,643',
    ]);
    const accts = within(screen.getByRole('region', { name: '帳戶分佈' })).getAllByRole('button');
    expect(accts.map((a) => a.textContent)).toEqual(['台新銀行NT$268,400', '國泰世華NT$142,000', '永豐證券NT$58,600', '現金NT$31,000']);
    fireEvent.click(accts[1]!);
    expect(props.onCashId).toHaveBeenCalledWith(DESIGN_IDS.cash.cathay);
    expect(props.goto).toHaveBeenCalledWith({ group: 'funds', sub: 'accounts' });
  });

  it('走勢：手機版圖 ＋ 三列摘要（{區間}變化／報酬率／投入成本）', async () => {
    render(<Overview {...screenProps({ section: 'trend', isMobile: true })} />);
    const sum = screen.getByRole('region', { name: '區間摘要' });
    expect([...sum.querySelectorAll('.ov-trow')].map((r) => r.textContent)).toEqual([
      '90 天變化+NT$144,643',
      '報酬率+8.45%',
      // 「怎麼算的」以前掛在 title 上，手機沒有 hover 所以改成畫出來的一行小字
      '投入成本以成交價計，不含現金與手續費NT$1,372,400',
    ]);
    fireEvent.click(screen.getByRole('button', { name: '30D' }));
    await waitFor(() => expect(sum.querySelector('.ov-trow')).toHaveTextContent('30 天變化+NT$44,643'));
  });
});

/* ---------- HoldingsTable 的總覽版本 ---------- */

describe('HoldingsTable variant', () => {
  const views = holdingViews(snap, sortHoldings(snap.stocks, { key: 'mv', dir: -1 }));
  const base = {
    snap,
    views,
    sort: { key: 'mv' as const, dir: -1 as const },
    onSort: vi.fn(),
    onOpenRow: vi.fn(),
  };

  it('截圖案例：今日上漲不代表依買進成本有獲利，未實現損益顯示負值', () => {
    const row = { ...snap.stocks[0]!, symbol: '2345', name: '智邦', shares: 10,
      avgCost: 1897.7, price: 1895, marketValue: 18950,
      unrealized: -27, unrealizedPct: -0.14, dayPl: 1200, changePercent: 6.76,
      dividends: 300, totalPl: 273, hasLivePrice: true };
    const fixture = { ...snap, stocks: [row], totals: { ...snap.totals, unrealized: -27, unrealizedPct: -0.14 } };
    const { container } = render(<HoldingsTable {...base} snap={fixture} views={holdingViews(fixture, [row])} />);
    expect(screen.getByRole('columnheader', { name: '未實現損益' })).toBeInTheDocument();
    expect(container.querySelector('.c-pl')).toHaveTextContent('−NT$27(−0.14%)');
    expect(container.querySelector('.c-pl')).toHaveClass('down');
    expect(container.querySelector('.t-pl')).toHaveTextContent('−NT$27(−0.14%)');
    expect(container.querySelector('.day-candle-pct')).toHaveTextContent('+6.76%');
    expect(container.querySelector('.c-day')).toBeNull();
  });

  it('預設（投資）：9 欄、可排序、TOTAL 列開賣出試算', () => {
    const onToggleSell = vi.fn();
    const { container } = render(<HoldingsTable {...base} showSell={false} onToggleSell={onToggleSell} />);
    expect(screen.getAllByRole('columnheader')).toHaveLength(9);
    // 合計成本跨均價、現價、單日三欄，避免完整金額被截斷
    expect(container.querySelector('.ht-row')!.children).toHaveLength(9);
    expect(container.querySelector('.ht-total')!.children).toHaveLength(7);
    expect(container.querySelector('.ht-total .t-cost')).toHaveAttribute('aria-colspan', '3');
    expect(screen.getByRole('button', { name: '市值 ↓' })).toBeInTheDocument();
    expect(container.querySelectorAll('.day-candle')).toHaveLength(snap.stocks.length);
    expect(container.querySelector('.heat')).toBeNull();
    fireEvent.click(container.querySelector('.ht-total')!);
    expect(onToggleSell).toHaveBeenCalled();
    expect(container.firstElementChild).toHaveClass('wb-card ht', { exact: true });
  });

  it('兩種總覽持股表都是 8 欄，每列 8 格', () => {
    const { container, rerender } = render(<HoldingsTable {...base} variant="overview" />);
    expect(container.querySelector('.ht-row')!.children).toHaveLength(8);
    expect(container.querySelector('.ht-total')!.children).toHaveLength(6);
    expect(container.querySelector('.ht-total .t-cost')).toHaveAttribute('aria-colspan', '3');
    expect(container.firstElementChild).toHaveClass('ov-ht8');
    expect(container.querySelector('.ht-row .c-avg')).not.toBeNull();
    rerender(<HoldingsTable {...base} variant="overviewFull" />);
    expect(container.querySelector('.ht-row')!.children).toHaveLength(8);
    expect(container.querySelector('.c-div')).toBeNull();
    expect(container.firstElementChild).toHaveClass('ov-ht8');
  });

  it('沒有持股時不叫人按「新增持股」（總覽沒有那顆鈕）', () => {
    render(<HoldingsTable {...base} views={[]} variant="overview" />);
    expect(screen.getByText('還沒有持股。')).toBeInTheDocument();
  });

  it('投資頁沒有持股：能寫入才叫人按「新增持股」；唯讀不提那顆看不到的鈕', () => {
    const { rerender } = render(<HoldingsTable {...base} views={[]} />);
    expect(screen.getByText('還沒有持股。')).toBeInTheDocument();
    expect(screen.queryByText(/新增持股/)).toBeNull();
    rerender(<HoldingsTable {...base} views={[]} canEdit />);
    expect(screen.getByText('還沒有持股。按右上「新增持股」加入第一檔。')).toBeInTheDocument();
  });

  it('沒有任何一檔有報價：TOTAL 的未實現損益是「—」，不是後端加總出來的 0', () => {
    const noQuote = {
      ...snap,
      stocks: snap.stocks.map((r) => ({ ...r, dayPl: null, changePercent: null, hasLivePrice: false })),
      totals: { ...snap.totals, dayPl: 0, dayPlPct: 0 },
    };
    const v = holdingViews(noQuote, noQuote.stocks);
    const { container } = render(<HoldingsTable {...base} snap={noQuote} views={v} />);
    expect(container.querySelector('.ht-total .t-pl')).toHaveTextContent('—');
    expect(container.querySelector('.ht-total .t-pl')).not.toHaveClass('up');
    // 缺報價的「—」不能用全站 .empty，否則 34px 留白會把列高撐開
    const missing = container.querySelectorAll('.day-candle.is-missing');
    expect(missing).toHaveLength(noQuote.stocks.length);
    for (const el of missing) expect(el).not.toHaveClass('empty');
  });

  it('ARIA：未報價的說明列與全部賣出試算是一整格（aria-colspan），不會把「手續費」對到「股數」欄', () => {
    const one = { ...snap, stocks: snap.stocks.map((r, i) => (i === 0 ? { ...r, hasLivePrice: false } : r)) };
    const v = holdingViews(one, one.stocks);
    const { container } = render(<HoldingsTable {...base} snap={one} views={v} showSell />);
    const note = container.querySelector('.ht-note')!;
    expect(note.querySelectorAll('[role="cell"]')).toHaveLength(1);
    expect(note.querySelector('[role="cell"]')).toHaveAttribute('aria-colspan', '9');
    const sell = container.querySelector('.ht-sell')!;
    expect(sell.querySelectorAll('[role="cell"]')).toHaveLength(1);
    expect(sell.querySelector('[role="cell"]')).toHaveAttribute('aria-colspan', '9');
    // 手續費、證交稅是後端逐檔算好的加總
    const fee = one.stocks.reduce((a, r) => a + r.sellFee, 0);
    expect(sell).toHaveTextContent(`手續費 −NT$${Math.round(fee).toLocaleString('zh-TW')}`);
  });

  it('設定「持股只看 %」：市值、股數與損益金額遮起來，損益格只剩 %；賣出試算也不露金額', () => {
    setHoldingAmountsHidden(true);
    try {
      const row = { ...snap.stocks[0]!, marketValue: 18950, unrealized: -27, unrealizedPct: -0.14, hasLivePrice: true };
      const fixture = { ...snap, stocks: [row] };
      const { container } = render(
        <HoldingsTable {...base} snap={fixture} views={holdingViews(fixture, [row])} showSell />,
      );
      expect(container.querySelector('.c-mv')).toHaveTextContent('••••••已隱藏');
      expect(container.querySelector('.c-qty')).toHaveTextContent('••••••已隱藏');
      expect(container.querySelector('.c-pl')).toHaveTextContent(/^−0\.14%$/);
      expect(container.querySelector('.c-pl')).toHaveClass('down');
      expect(container.querySelector('.t-mv')).toHaveTextContent('••••••已隱藏');
      expect(container.querySelector('.t-pl')).not.toHaveTextContent('NT$');
      expect(container.querySelector('.ht-sell')).toHaveTextContent('實收淨額 ••••••已隱藏');
      expect(container.querySelector('.ht-sell')).not.toHaveTextContent(/實收損益 [+−]?NT\$/);
    } finally {
      resetHoldingAmountsHiddenForTests();
    }
  });

  it('點持股列或按 Enter 交由彈窗開啟，不在表格內展開', () => {
    const onOpenRow = vi.fn();
    const { container } = render(<HoldingsTable {...base} onOpenRow={onOpenRow} />);
    const row = container.querySelector('.ht-row') as HTMLElement;
    expect(row).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(row);
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(onOpenRow).toHaveBeenNthCalledWith(1, views[0]!.row.id);
    expect(onOpenRow).toHaveBeenNthCalledWith(2, views[0]!.row.id);
    expect(container.querySelector('.ht-detail')).toBeNull();
  });
});
