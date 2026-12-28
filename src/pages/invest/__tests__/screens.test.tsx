import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ledger } from '../../../hooks/useLedger';
import type {
  Rebalance,
  Snapshot,
  Trade,
  TradesResponse,
} from '../../../types';
import type { PageProps, Pending } from '../../types';
import { setHoldingAmountsHidden } from '../../../privacy';
import TradesPage from '../TradesPage';
import TargetsPage from '../TargetsPage';
import InvestSheet from '../parts/InvestSheet';
import { YearStepper } from '../../../components/wb/Stepper';
import MobileHoldings from '../../mobile/MobileHoldings';
import { investMenu } from '../routes';
import type { ScreenProps } from '../../types';

const apiMock = vi.hoisted(() => ({
  brokers: vi.fn().mockResolvedValue({
    suggestions: [
      { code: 'sinopac', label: '永豐', hasApi: true },
      { code: 'cathay', label: '國泰', hasApi: false },
    ],
  }),
  deleteTrade: vi.fn().mockResolvedValue({ ok: true }),
  syncSinopacDeals: vi.fn(),
  brokerDeals: vi.fn().mockResolvedValue({ deals: [] }),
  setTargets: vi.fn(),
}));
vi.mock('../../../api', () => ({ api: apiMock }));

afterEach(cleanup);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-09-22T12:00:00+08:00'));
});
afterEach(() => {
  vi.useRealTimers();
});

const trade = (over: Partial<Trade>): Trade => ({
  id: 'a',
  ts: 1,
  date: '2026-09-18',
  side: 'buy',
  symbol: '2330',
  name: '台積電',
  shares: 100,
  price: 1150,
  amount: 115_000,
  fee: 164,
  tax: 0,
  net: 115_164,
  broker: 'sinopac',
  note: '',
  stockId: 's1',
  lotId: 'l1',
  cashId: 'sp',
  costBasis: null,
  realized: null,
  ...over,
});

const trades: Trade[] = [
  trade({}),
  trade({
    id: 'b', date: '2026-09-12', side: 'sell', symbol: '2603', name: '長榮', shares: 500, price: 198, amount: 99_000,
    fee: 141, tax: 297, net: 98_562, costBasis: 180.284, realized: 8_420,
  }),
  trade({ id: 'c', date: '2025-03-05', symbol: '0050', name: '元大台灣50', shares: 800, price: 188.05, amount: 150_440, fee: 214 }),
];

const ledger = <T,>(data: T | null): Ledger<T> => ({
  data,
  error: '',
  notice: '',
  setNotice: vi.fn(),
  reload: vi.fn().mockResolvedValue(undefined),
});

const tradesLedger = () =>
  ledger<TradesResponse>({
    trades,
    summary: {
      count: 3, buys: 2, sells: 1, buyAmount: 265_440, sellAmount: 99_000, feeTotal: 519, taxTotal: 297,
      realized: 8_420, realizedYtd: 8_420, realizedPct: 9.34, realizedYtdPct: 9.34, year: '2026',
    },
  });

const rebalance = (over: Partial<Rebalance> = {}): Rebalance => ({
  enabled: true,
  band: 2,
  targets: { stock: 70, cash: 30 },
  balanced: false,
  rows: [
    { key: 'stock', label: '台股', current: 1_395_600, currentPct: 73.62, targetPct: 70, targetValue: 1_326_920, drift: 68_680, driftPct: 3.62, action: 'reduce', amount: 68_680 },
    { key: 'cash', label: '現金', current: 500_000, currentPct: 26.38, targetPct: 30, targetValue: 568_680, drift: -68_680, driftPct: -3.62, action: 'add', amount: 68_680 },
  ],
  holdings: [
    { stockId: 's1', symbol: '2330', name: '台積電', action: 'reduce', shares: 24, price: 1180, amount: 28_320, hasLivePrice: true },
  ],
  ...over,
});

const snap = (over: Partial<Rebalance> = {}) =>
  ({
    version: 3,
    cash: [{ id: 'sp', institution: '永豐證券', currency: 'TWD', amount: 58_600, twdValue: 58_600 }],
    stocks: [],
    liabilities: [],
    fx: { rates: { TWD: 1 } },
    totals: { stockMarketValue: 1_395_600, cashTwd: 500_000, total: 1_895_600 },
    rebalance: rebalance(over),
  }) as unknown as Snapshot;

const base = (over: Partial<PageProps> = {}): PageProps => ({
  snap: snap(),
  canEdit: true,
  canBroker: true,
  canRemoteSync: false,
  apply: vi.fn(),
  open: vi.fn(),
  ask: vi.fn(),
  handleConflict: vi.fn().mockResolvedValue(false),
  goto: vi.fn(),
  ...over,
});

describe('桌機 交易紀錄', () => {
  it('摘要列只算今年；篩選賣出；展開看已實現；刪除要確認不還原', () => {
    const props = base();
    render(<TradesPage {...props} trades={tradesLedger()} />);
    expect(screen.getByRole('region', { name: '今年已實現損益' })).toBeInTheDocument();
    // 沒有舊的 eyebrow：頁名在頁首，這裡不再有 h1
    expect(document.querySelector('.wb-eyebrow, h1')).toBeNull();
    // 主數字是已實現損益（上漲跌色），筆數在次要數字裡講買幾賣幾
    expect(document.querySelector('.ps-value')).toHaveTextContent('+NT$8,420');
    expect(document.querySelector('.ps-value .up')).not.toBeNull();
    expect(screen.getByText('2 筆')).toBeInTheDocument();
    expect(screen.getByText('買 1 · 賣 1')).toBeInTheDocument();
    expect(screen.getAllByRole('row').filter((r) => r.classList.contains('iv-tt-row'))).toHaveLength(2);
    // 淨額與已實現直接成欄：賣出那列不用展開就看得到
    const sellRow = [...document.querySelectorAll('.iv-tt-row')].find((r) => r.textContent?.includes('2603'))!;
    expect(sellRow.querySelector('.r')).toHaveTextContent('+NT$8,420 (+9.34%)');
    expect(sellRow.querySelector('.n')?.textContent).toMatch(/^\+/);
    expect(screen.getByText(/顯示 2 \/ 2 筆/)).toBeInTheDocument();

    fireEvent.click(within(screen.getByRole('group', { name: '篩選買賣' })).getByRole('button', { name: '賣出' }));
    const rows = document.querySelectorAll('.iv-tt-row');
    expect(rows).toHaveLength(1);
    expect(screen.getByText(/顯示 1 \/ 2 筆/)).toBeInTheDocument();

    fireEvent.click(rows[0]!);
    expect(rows[0]).toHaveAttribute('aria-expanded', 'true');
    expect(document.querySelector('.iv-tt-detail')).toHaveTextContent('+NT$8,420 (+9.34%)');
    expect(document.querySelector('.iv-tt-detail')).toHaveTextContent('永豐證券');
    // 交易紀錄不可編輯（要修正就刪掉重記）：展開後也只有刪除
    expect(screen.queryByRole('button', { name: /編輯/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '刪除 2026-09-12 2603 這筆紀錄' }));
    expect(props.ask).toHaveBeenCalledWith('刪除交易紀錄', expect.stringContaining('不會還原持股或現金'), expect.any(Function));
    // 點工具鈕不會順便收合那一列
    expect(rows[0]).toHaveAttribute('aria-expanded', 'true');
  });

  it('年份步進：往前一年看 2025', () => {
    render(<TradesPage {...base()} trades={tradesLedger()} />);
    fireEvent.click(screen.getByRole('button', { name: '上一年' }));
    expect(screen.getByRole('region', { name: '2025 年已實現損益' })).toBeInTheDocument();
    expect(document.querySelectorAll('.iv-tt-row')).toHaveLength(1);
    // 188.05 不能被捨成 188.1
    expect(document.querySelector('.iv-tt-row .p')).toHaveTextContent('188.05');
  });

  it('唯讀：沒有刪除工具，也沒有「新增交易」', () => {
    render(<TradesPage {...base({ canEdit: false })} trades={tradesLedger()} />);
    expect(document.querySelector('.row-tools')).toBeNull();
    expect(screen.queryByRole('button', { name: '新增交易' })).toBeNull();
  });

  it('摘要列的「新增交易」開記一筆的交易分頁；買賣篩選在區塊標題列，不在摘要列', () => {
    const props = base();
    render(<TradesPage {...props} trades={tradesLedger()} />);
    const actions = document.querySelector<HTMLElement>('.ps-actions')!;
    fireEvent.click(within(actions).getByRole('button', { name: '新增交易' }));
    expect(props.open).toHaveBeenCalledWith({ kind: 'record', tab: 'trade' });
    expect(within(actions).queryByRole('group', { name: '篩選買賣' })).toBeNull();
    expect(document.querySelector('.iv-sec-head [aria-label="篩選買賣"]')).not.toBeNull();
  });

  it('讀取失敗：數字是「—」不是 0，也不說「還沒有交易紀錄」', () => {
    const failed = { ...ledger<TradesResponse>(null), error: '讀取交易紀錄失敗' };
    render(<TradesPage {...base()} trades={failed} />);
    expect(screen.getByText('讀取交易紀錄失敗')).toBeInTheDocument();
    expect(document.querySelector('.ps-value')).toHaveTextContent('—');
    expect(document.querySelector('.ps-stat')).toHaveTextContent('—');
    expect(screen.queryByText(/還沒有交易紀錄/)).not.toBeInTheDocument();
    expect(document.querySelector('.iv-foot')).not.toHaveTextContent(/\d/);
  });

  it('往年唯一一筆不見了（重新讀取後）：回到今年，不卡在空年份', () => {
    const tl = tradesLedger();
    const { rerender } = render(<TradesPage {...base()} trades={tl} />);
    fireEvent.click(screen.getByRole('button', { name: '上一年' }));
    expect(screen.getByRole('region', { name: '2025 年已實現損益' })).toBeInTheDocument();
    const withoutOld = { ...tl, data: { ...tl.data!, trades: trades.filter((x) => x.id !== 'c') } };
    rerender(<TradesPage {...base()} trades={withoutOld} />);
    expect(screen.getByRole('region', { name: '今年已實現損益' })).toBeInTheDocument();
    expect(document.querySelectorAll('.iv-tt-row')).toHaveLength(2);
    expect(screen.queryByRole('group', { name: '年份' })).not.toBeInTheDocument();
  });
});

describe('桌機 配置（目標）', () => {
  it('摘要列 +3.6pp（warn）、70 / 30、調整目標；左欄不放需調整徽章；沒有 eyebrow', () => {
    const props = base();
    render(<TargetsPage {...props} />);
    expect(document.querySelector('.iv-pp')).toHaveTextContent('+3.6pp');
    expect(document.querySelector('.iv-pp')).toHaveClass('warn');
    expect(screen.getByText('70 / 30')).toBeInTheDocument();
    expect(screen.queryByText('需調整')).not.toBeInTheDocument();
    expect(document.querySelector('.wb-eyebrow, .wb-hero, h1')).toBeNull();
    // 區塊標題：類別配置｜再平衡建議（不再有一句重複金額的建議句）
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['類別配置', '再平衡建議']);
    expect(document.querySelector('.tg-hint')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '調整目標' }));
    expect(props.open).toHaveBeenCalledWith({ kind: 'targets' });
  });

  it('摘要列講結論：哪一類超配、要搬多少錢；達標時說已達標', () => {
    const { unmount } = render(<TargetsPage {...base()} />);
    expect(screen.getByRole('region', { name: '台股超配' })).toBeInTheDocument();
    const move = screen.getByText('建議賣出台股').closest('.ps-stat')!;
    expect(move).toHaveTextContent('NT$68,680');
    unmount();

    const ok = rebalance({ balanced: true, rows: rebalance().rows.map((x) => ({ ...x, action: 'hold' as const })) });
    render(<TargetsPage {...base({ snap: snap(ok) })} />);
    expect(screen.getByRole('region', { name: '最大偏離' })).toBeInTheDocument();
    expect(screen.getByText('已達標', { selector: '.ps-stat dd' })).toBeInTheDocument();
  });

  it('每一類一列：現在的比重、差多少錢；現金的目標是自動的、不能直接改', () => {
    render(<TargetsPage {...base()} />);
    const stock = within(screen.getByRole('group', { name: '台股' }));
    expect(stock.getByText('超配 +3.6pp')).toBeInTheDocument();
    expect(stock.getByText('現在 73.6% · NT$1,395,600')).toBeInTheDocument();
    expect(stock.getByText('比目標多 NT$68,680 · 建議賣出')).toBeInTheDocument();
    expect(stock.getByLabelText('台股目標（%）')).toHaveValue('70');

    const cash = within(screen.getByRole('group', { name: '現金' }));
    expect(cash.getByText('比目標少 NT$68,680')).toBeInTheDocument();
    expect(cash.getByText('自動')).toBeInTheDocument();
    expect(cash.queryByRole('textbox')).toBeNull();
  });

  it('在列上調目標：現金跟著變、馬上預覽；逐檔建議先收起來；取消還原', () => {
    render(<TargetsPage {...base()} />);
    const stock = within(screen.getByRole('group', { name: '台股' }));
    const cash = within(screen.getByRole('group', { name: '現金' }));
    const list = within(screen.getByRole('region', { name: '再平衡建議' }));
    expect(list.getByText('2330')).toBeInTheDocument();

    for (let i = 0; i < 4; i++) fireEvent.click(stock.getByRole('button', { name: '台股目標加 1%' }));
    expect(stock.getByLabelText('台股目標（%）')).toHaveValue('74');
    expect(cash.getByText('26%')).toBeInTheDocument();
    // 74 / 26 離現在的 73.6 / 26.4 不到 2pp：兩類都達標
    expect(stock.getByText('已達標')).toBeInTheDocument();
    expect(cash.getByText('已達標')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('尚未儲存台股 70 → 74%、現金 30 → 26%');
    expect(list.queryByText('2330')).toBeNull();
    expect(list.getByText(/目標還沒儲存/)).toBeInTheDocument();

    // 打超過 100：夾在「100 − 其他類」
    fireEvent.change(stock.getByLabelText('台股目標（%）'), { target: { value: '140' } });
    expect(stock.getByLabelText('台股目標（%）')).toHaveValue('100');
    expect(stock.getByRole('button', { name: '台股目標加 1%' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(stock.getByLabelText('台股目標（%）')).toHaveValue('70');
    expect(screen.queryByRole('status')).toBeNull();
    expect(list.getByText('2330')).toBeInTheDocument();
  });

  it('加入類別、儲存：四個鍵加起來 100，帶版本號；存好收掉草稿', async () => {
    const props = base();
    const next = snap();
    apiMock.setTargets.mockResolvedValueOnce(next);
    render(<TargetsPage {...props} />);
    fireEvent.click(screen.getByRole('button', { name: '＋ 海外股' }));
    fireEvent.change(screen.getByLabelText('海外股目標（%）'), { target: { value: '10' } });
    expect(within(screen.getByRole('group', { name: '海外股' })).getByText(/比目標少 NT\$189,560 · 建議買進/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '儲存目標' }));
    expect(apiMock.setTargets).toHaveBeenCalledWith({ stock: 70, usStock: 10, crypto: 0, cash: 20 }, 3);
    await vi.waitFor(() => expect(props.apply).toHaveBeenCalledWith(next));
    await vi.waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  });

  it('儲存失敗：錯誤留在儲存列，草稿不丟', async () => {
    apiMock.setTargets.mockRejectedValueOnce(new Error('寫不進去'));
    render(<TargetsPage {...base()} />);
    fireEvent.click(screen.getByRole('button', { name: '台股目標減 1%' }));
    fireEvent.click(screen.getByRole('button', { name: '儲存目標' }));
    await vi.waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('寫不進去'));
    expect(screen.getByLabelText('台股目標（%）')).toHaveValue('69');
  });

  it('唯讀：看得到目標，沒有 −／＋、輸入框與加入類別', () => {
    render(<TargetsPage {...base({ canEdit: false })} />);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /目標加 1%/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '＋ 海外股' })).toBeNull();
    expect(within(screen.getByRole('group', { name: '台股' })).getByText('70%')).toBeInTheDocument();
  });

  it('沒設目標：沒有摘要列，空狀態給設定目標，也沒有調整鈕', () => {
    const props = base({ snap: snap({ enabled: false, rows: [], holdings: [] }) });
    render(<TargetsPage {...props} />);
    expect(document.querySelector('.ps')).toBeNull();
    expect(screen.queryByRole('button', { name: '調整目標' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '設定目標' }));
    expect(props.open).toHaveBeenCalledWith({ kind: 'targets' });
  });
});

describe('手機 持股', () => {
  it('持股：佔比、損益金額與 %；沒有報價寫「—」；排序鈕講得出現在的方向', () => {
    const stock = (over: object) => ({
      id: 's1', symbol: '2330', name: '台積電', shares: 500, marketValue: 590_000, unrealized: 50_000, unrealizedPct: 9.26, dayPl: 5_000, hasLivePrice: true, ...over,
    });
    const stocks = [stock({}), stock({ id: 's2', symbol: '2603', name: '長榮', marketValue: 205_000, hasLivePrice: false, dayPl: null })];
    const props = base({ snap: { ...snap(), stocks, sparklines: {} } as unknown as Snapshot });
    const onHoldSort = vi.fn();
    const { rerender } = render(<MobileHoldings {...props} sort={{ key: 'mv', dir: -1 }} onHoldSort={onHoldSort} />);
    const region = within(screen.getByRole('region', { name: '持股' }));
    const tsmc = region.getByRole('button', { name: /^2330 台積電 明細：市值 NT\$590,000，未實現損益 \+NT\$50,000（\+9\.26%）/ });
    expect(tsmc).toHaveTextContent('31.1%500 股');
    expect(region.getByRole('button', { name: /^2603 長榮 明細：.*未實現損益 —，無報價，市值以成本估/ }).querySelector('.pl')).toHaveTextContent('—無報價，以成本估');
    // 有一檔沒報價：合計的未實現也是「—」
    expect(document.querySelector('[data-metric="pl"] dd')).toHaveTextContent('—');
    // 少了哪幾檔要講：未實現缺報價、今日只加到一檔
    expect(document.querySelector('[data-metric="pl"] .note')).toHaveTextContent('1 檔無報價');
    expect(document.querySelector('[data-metric="day"] .note')).toHaveTextContent('僅 1／2 檔');
    expect(screen.getByRole('img', { name: '總資產分布：台積電 31.1%、長榮 10.8%、現金 26.4%' })).toBeInTheDocument();
    fireEvent.click(tsmc);
    expect(props.open).toHaveBeenCalledWith({ kind: 'stockDetail', stockId: 's1' });

    fireEvent.click(region.getByRole('button', { name: '依市值排序，目前由大到小' }));
    expect(onHoldSort).toHaveBeenCalledWith('mv');
    expect(region.getByRole('button', { name: '排序：市值' })).toBeInTheDocument();
    rerender(<MobileHoldings {...props} sort={{ key: 'code', dir: 1 }} onHoldSort={onHoldSort} />);
    expect(region.getByRole('button', { name: '依代號排序，目前由小到大' })).toBeInTheDocument();
  });

  it('持股刻度：放開才亮那一列、過一下自己暗掉；直向捲頁不改選取；提示框開明細', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const stock = (id: string, marketValue: number) => ({
      id, symbol: id, name: `股${id}`, shares: 1, marketValue, unrealized: 1, unrealizedPct: 1, dayPl: 1, hasLivePrice: true,
    });
    const stocks = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id, i) => stock(id, 70 - i * 10 || 1));
    const props = base({ snap: { ...snap(), stocks, sparklines: {}, totals: { ...snap()!.totals, total: 400, cashTwd: 100 } } as unknown as Snapshot });
    render(<MobileHoldings {...props} sort={{ key: 'mv', dir: -1 }} onHoldSort={vi.fn()} />);
    const bar = screen.getByRole('img', { name: /^總資產分布/ });
    // 每一段 40px 寬
    [...bar.children].forEach((el, i) => { el.getBoundingClientRect = () => ({ left: i * 40, right: i * 40 + 40, top: 0, bottom: 10 }) as DOMRect; });
    const at = (type: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel', x: number, y = 0) =>
      fireEvent[type](bar, { clientX: x, clientY: y, button: 0, pointerId: 1 });
    const tip = () => document.querySelector('.mx-spread-tip')!;
    const lit = () => [...document.querySelectorAll('.is-picked')].map((el) => el.getAttribute('data-focus-key'));

    expect(tip()).toHaveTextContent('股a');
    at('pointerDown', 60);
    at('pointerMove', 62, 30);
    at('pointerCancel', 62, 60);
    expect(tip()).toHaveTextContent('股a');
    expect(lit()).toEqual([]);

    at('pointerDown', 10);
    at('pointerMove', 60);
    expect(tip()).toHaveTextContent('股b');
    at('pointerMove', 100);
    at('pointerUp', 100);
    expect(lit()).toEqual(['stock:c']);
    act(() => { vi.advanceTimersByTime(3000); });
    expect(lit()).toEqual([]);
    expect(tip()).toHaveTextContent('股c');
    fireEvent.click(tip());
    expect(props.open).toHaveBeenCalledWith({ kind: 'stockDetail', stockId: 'c' });

    // 「其他 N 檔」只報名字，不把好幾列一起上色
    at('pointerDown', 210);
    at('pointerUp', 210);
    fireEvent.click(bar, { clientX: 210 });
    expect(tip()).toHaveTextContent('其他 2 檔');
    expect(lit()).toEqual([]);
  });

  it('持股：現金合計是負的時候，列上的佔比跟刻度條用同一個分母', () => {
    const stock = (id: string, marketValue: number) => ({ id, symbol: id, name: `股${id}`, shares: 1, marketValue, unrealized: 1, unrealizedPct: 1, dayPl: 1, hasLivePrice: true });
    const owed = { ...snap(), stocks: [stock('a', 60), stock('b', 40)], sparklines: {}, totals: { ...snap()!.totals, total: 80, cashTwd: -20 } } as unknown as Snapshot;
    render(<MobileHoldings {...base({ snap: owed })} sort={{ key: 'mv', dir: -1 }} onHoldSort={vi.fn()} />);
    expect(document.querySelector('.mx-spread-tip')).toHaveTextContent('股a60.0%');
    expect([...document.querySelectorAll('.mx-hold-weight')].map((el) => el.textContent)).toEqual(['60.0%', '40.0%']);
    expect(screen.getByRole('button', { name: /^a 股a 明細：.*，佔持股市值 60\.0%/ })).toBeInTheDocument();
  });

  it('持股：snapshot 還沒到就先畫架子與「—」；沒有名稱的持股寫代號', () => {
    const { rerender } = render(<MobileHoldings {...base({ snap: null })} sort={{ key: 'mv', dir: -1 }} onHoldSort={vi.fn()} />);
    expect(screen.getByRole('region', { name: '持股市值' })).toHaveTextContent('—');
    expect(screen.getByRole('status')).toHaveTextContent('讀取中…');
    expect(screen.queryByText(/還沒有持股/)).toBeNull();
    const stocks = [{ id: 's1', symbol: '6669', name: '', shares: 1, marketValue: 100, hasLivePrice: false, dayPl: null }];
    rerender(<MobileHoldings {...base({ snap: { ...snap(), stocks, sparklines: {} } as unknown as Snapshot })} sort={{ key: 'mv', dir: -1 }} onHoldSort={vi.fn()} />);
    expect(screen.getByRole('button', { name: /^6669 明細/ }).querySelector('.name')).toHaveTextContent('6669');
  });

  it('持股只看 %：「未實現」改依報酬率比，也不給選看不到的股數', async () => {
    setHoldingAmountsHidden(true);
    try {
      const stock = (id: string, unrealized: number, unrealizedPct: number) => ({
        id, symbol: id, name: id, shares: 1, marketValue: 100, unrealized, unrealizedPct, dayPl: 1, hasLivePrice: true,
      });
      const stocks = [stock('big', 900, 5), stock('small', 10, 30), stock('loss', -5, -2)];
      render(<MobileHoldings {...base({ snap: { ...snap(), stocks, sparklines: {} } as unknown as Snapshot })} sort={{ key: 'pl', dir: -1 }} onHoldSort={vi.fn()} />);
      expect([...document.querySelectorAll('.mx-hold-item .pp')].map((el) => el.textContent)).toEqual(['+30.00%', '+5.00%', '−2.00%']);
      expect(screen.getByRole('button', { name: '依報酬率排序，目前由大到小' })).toBeInTheDocument();
    } finally {
      setHoldingAmountsHidden(false);
    }
  });

  it('持股的動作收在頁首 ⋯（頁面上沒有捷徑列）：唯讀沒有新增、沒有券商就沒有同步；賣出試算都看得到', () => {
    const one = { ...snap(), stocks: [{ id: 's1', symbol: '2330', name: '台積電', shares: 1, marketValue: 100, hasLivePrice: false, dayPl: null }], sparklines: {}, cashLinks: [] } as unknown as Snapshot;
    const props = base({ snap: one });
    render(<MobileHoldings {...props} sort={{ key: 'mv', dir: -1 }} onHoldSort={vi.fn()} />);
    expect(screen.queryByRole('group', { name: '快速動作' })).toBeNull();
    const menu = (over: Partial<PageProps> = {}) => investMenu({ ...props, ...over, sub: 'holdings' } as unknown as ScreenProps);
    const items = menu();
    expect(items.map((i) => i.label)).toEqual(['新增持股', '全部賣出試算', '同步庫存', '集保庫存對帳']);
    items.find((i) => i.label === '集保庫存對帳')!.onSelect();
    expect(props.open).toHaveBeenCalledWith({ kind: 'tdccReconcile' });
    items.find((i) => i.label === '全部賣出試算')!.onSelect();
    expect(props.open).toHaveBeenLastCalledWith({ kind: 'sellEstimate' });
    expect(menu({ canEdit: false, canBroker: false }).map((i) => i.label)).toEqual(['全部賣出試算']);
  });

});

describe('彈出視窗', () => {
  const sheetProps = (modal: Pending, open = vi.fn()) => ({
    modal: modal as never,
    snap: snap(),
    canEdit: true,
    open,
    close: vi.fn(),
    handleConflict: vi.fn().mockResolvedValue(false),
    trades: tradesLedger(),
  });

  it('交易明細：實收、已實現；刪除換成確認框，確認後才打 API', async () => {
    const open = vi.fn();
    render(<InvestSheet {...sheetProps({ kind: 'tradeDetail', tradeId: 'b' }, open)} />);
    const dlg = screen.getByRole('dialog');
    expect(dlg).toHaveTextContent('NT$98,562');
    expect(dlg).toHaveTextContent('+NT$8,420 (+9.34%)');
    // 交易紀錄不可編輯：明細只有刪除
    expect(within(dlg).queryByRole('button', { name: /編輯/ })).toBeNull();
    fireEvent.click(within(dlg).getByRole('button', { name: '刪除這筆紀錄' }));
    const confirm = open.mock.calls[0]![0] as Extract<Pending, { kind: 'confirm' }>;
    expect(confirm.kind).toBe('confirm');
    expect(confirm.body).toContain('不會還原持股或現金');
    expect(apiMock.deleteTrade).not.toHaveBeenCalled();
    await confirm.run();
    expect(apiMock.deleteTrade).toHaveBeenCalledWith('b');
  });

  it('再平衡試算：套用建議後落在範圍內', () => {
    render(<InvestSheet {...sheetProps({ kind: 'rebalanceSim' })} />);
    const dlg = screen.getByRole('dialog');
    expect(dlg).toHaveTextContent('目前偏離最大的是台股 +3.6pp。');
    fireEvent.click(within(dlg).getByRole('button', { name: '套用建議' }));
    expect(within(dlg).getByLabelText('台股買賣金額')).toHaveValue('−68,680');
    expect(dlg.querySelector('.iv-sim-cash')).toHaveTextContent('+NT$68,680');
    expect(dlg).toHaveTextContent('調整之後各類都落在目標 ±2pp 以內。');
    // 結果表：每一類一列，調整過的附原值
    const rows = within(within(dlg).getByRole('table', { name: '試算結果' })).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(rows[1]).toHaveTextContent('原 NT$1,395,600');
    fireEvent.click(within(dlg).getByRole('button', { name: '清除' }));
    expect(dlg).toHaveTextContent('目前偏離最大的是台股 +3.6pp。');
  });

  it('累計統計：累計與各年度', () => {
    render(<InvestSheet {...sheetProps({ kind: 'tradeStats' })} />);
    const dlg = screen.getByRole('dialog');
    expect(dlg).toHaveTextContent('累計交易稅');
    expect(within(dlg).getAllByRole('row')).toHaveLength(3);
  });
});

describe('YearStepper', () => {
  it('只有一個年份不顯示；到頭 disabled', () => {
    const onChange = vi.fn();
    const { container, rerender } = render(<YearStepper years={['2026']} year="2026" onChange={onChange} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<YearStepper years={['2026', '2024']} year="2026" onChange={onChange} />);
    expect(screen.getByRole('button', { name: '下一年' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '上一年' }));
    expect(onChange).toHaveBeenCalledWith('2024');
  });
});
