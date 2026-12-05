import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RecordModal, { type RecordModalProps } from '../RecordModal';
import { groupDigits, topMerchants } from '../recordUtils';
import { tradeNotice } from '../notices';
import { api } from '../../../api';
import type { CashRow, Expense, StockRow, Trade, TradePreview } from '../../../types';

const makeStock = (symbol: string, name: string, lots: StockRow['lots'], price = 12): StockRow => ({
  id: `stock-${symbol}`,
  symbol,
  name,
  market: 'TSE',
  lots,
  shares: lots.reduce((sum, lot) => sum + lot.shares, 0),
  sheets: 0,
  avgCost: 10,
  costValue: 100,
  price,
  hasLivePrice: true,
  priceSource: 'sinopac',
  priceSourceLabel: '永豐',
  change: 0,
  changePercent: 0,
  previousClose: price,
  openPrice: price,
  highPrice: price,
  lowPrice: price,
  isClose: false,
  quoteDate: '2026-08-07',
  marketValue: 100,
  sellFee: 20,
  sellTax: 0,
  netProceeds: 80,
  netUnrealized: 0,
  netUnrealizedPct: 0,
  isEtf: false,
  unrealized: 0,
  unrealizedPct: 0,
  dividends: 0,
  totalPl: 0,
  totalPlPct: 0,
  dayPl: 0,
});

const stocks: StockRow[] = [
  makeStock('3010', '華立', [{ id: 'lot-single', shares: 1, cost: 10, broker: 'sinopac' }]),
  makeStock('009816', '凱基台灣TOP50', [
    { id: 'lot-a', shares: 5, cost: 10, broker: 'sinopac' },
    { id: 'lot-b', shares: 10, cost: 20, broker: 'cathay' },
  ]),
  makeStock('2330', '台積電', [{ id: 'lot-t', shares: 500, cost: 980, broker: '' }], 1180),
];

const cash: CashRow[] = [
  { id: 'cash-tw', institution: '台新銀行', currency: 'TWD', amount: 268_400, rate: 1, twdValue: 268_400, note: '' },
  { id: 'cash-jp', institution: '日圓帳戶', currency: 'JPY', amount: 10_000, rate: 0.2, twdValue: 2_000, note: '' },
];

const expense = (over: Partial<Expense>): Expense => ({
  id: 'exp-1',
  ts: 1,
  date: '2026-09-21',
  title: '午餐',
  category: '餐飲',
  merchant: '自助餐',
  currency: 'TWD',
  amount: 180,
  note: '',
  ...over,
});

const expenses: Expense[] = [
  expense({ id: 'e1', date: '2026-09-21', merchant: '全聯' }),
  expense({ id: 'e2', date: '2026-09-20', merchant: '中油' }),
  expense({ id: 'e3', date: '2026-09-19', merchant: '全聯' }),
  expense({ id: 'e4', date: '2026-09-18', merchant: '巷口咖啡' }),
  expense({ id: 'e5', date: '2026-09-17', merchant: '' }),
  expense({ id: 'e6', date: '2026-09-16', merchant: '台電' }),
  expense({ id: 'e7', date: '2026-09-15', merchant: '中油' }),
  expense({ id: 'e8', date: '2026-09-14', merchant: '家樂福' }),
];

const preview = (overrides: Partial<TradePreview> = {}): TradePreview => ({
  side: 'sell',
  symbol: '009816',
  shares: 2,
  price: 12,
  amount: 24,
  fee: 20,
  tax: 0,
  net: 4,
  isEtf: true,
  feeRate: 0,
  costBasis: 20,
  realized: 4,
  realizedPct: 20,
  lotShares: null,
  lots: [{ lotId: 'lot-a', shares: 2, lotShares: 5, costBasis: 10 }],
  warning: '',
  ...overrides,
});

const renderModal = (props: Partial<RecordModalProps> = {}) => {
  const onSaveTrade = vi.fn().mockResolvedValue(undefined);
  const onSaveExpense = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  const utils = render(
    <RecordModal
      tab="trade"
      stocks={stocks}
      cash={cash}
      categories={['餐飲', '交通', '生活']}
      expenses={expenses}
      onClose={onClose}
      onSaveTrade={onSaveTrade}
      onSaveExpense={onSaveExpense}
      {...props}
    />,
  );
  return { ...utils, onSaveTrade, onSaveExpense, onClose };
};

const dialog = () => screen.getByRole('dialog');
const shares = () => within(dialog()).getByLabelText('股數', { exact: true });
const save = () => within(dialog()).getByRole('button', { name: '儲存' });

/** 賣出：打代號、從清單選那一檔 */
async function pickHolding(user: ReturnType<typeof userEvent.setup>, symbol: string) {
  const combo = within(dialog()).getByRole('combobox', { name: '股票' });
  await user.clear(combo);
  await user.type(combo, symbol);
  await user.click(within(dialog()).getByRole('option', { name: new RegExp(symbol) }));
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(api, 'brokers').mockResolvedValue({
    suggestions: [
      { code: 'sinopac', label: '永豐', hasApi: true },
      { code: 'yuanta', label: '元大', hasApi: false },
      { code: 'cathay', label: '國泰', hasApi: false },
    ],
  });
  vi.spyOn(api, 'previewTrade').mockResolvedValue(preview());
});

afterEach(cleanup);

describe('記一筆：外框與分頁', () => {
  it('標題「記一筆」、預設交易分頁、兩個分頁；買進、股數空白；手續費是唯讀的試算值', async () => {
    renderModal();
    expect(screen.getByRole('dialog', { name: '記一筆' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '交易' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: '收支' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('radio', { name: '買進' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: '賣出' })).toHaveAttribute('aria-checked', 'false');
    expect(shares()).toHaveValue('');
    expect(within(dialog()).getByLabelText('手續費', { exact: true })).toHaveAttribute('readonly');
    // 焦點直接在股票欄
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('combobox', { name: '股票' })));
    // 兩個分頁同一個契約：按鈕按得下去，缺什麼按了才說（停用的按鈕不會講理由）
    expect(save()).toBeEnabled();
    // 這是記帳，不是下單
    expect(dialog()).toHaveTextContent('不會對券商下單');
  });

  it('切分頁不丟草稿：交易填到一半 → 消費 → 回來還在', async () => {
    const user = userEvent.setup();
    renderModal();
    await user.type(shares(), '100');
    await user.click(screen.getByRole('tab', { name: '收支' }));
    await user.type(within(dialog()).getByLabelText('項目'), '晚餐');
    await user.click(screen.getByRole('tab', { name: '交易' }));
    expect(shares()).toHaveValue('100');
    await user.click(screen.getByRole('tab', { name: '收支' }));
    expect(within(dialog()).getByLabelText('項目')).toHaveValue('晚餐');
    expect(dialog()).toHaveTextContent('只記流水，不動現金');
  });

  it("tab='expense' 開在消費分頁", () => {
    renderModal({ tab: 'expense' });
    expect(screen.getByRole('tab', { name: '收支' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: '收支' })).not.toHaveAttribute('hidden');
    expect(document.getElementById(screen.getByRole('tab', { name: '交易' }).getAttribute('aria-controls')!)).toHaveAttribute('hidden');
  });
});

describe('記一筆 › 交易', () => {
  it('買進：從清單選股票 → 帶現價（千分位）、名稱與現價顯示在欄內；手續費顯示後端試算', async () => {
    const user = userEvent.setup();
    vi.mocked(api.previewTrade).mockResolvedValue(
      preview({ side: 'buy', symbol: '2330', shares: 100, price: 1180, amount: 118_000, fee: 168, net: 118_168, feeRate: 0.1424 }),
    );
    const { onSaveTrade } = renderModal();
    const combo = screen.getByRole('combobox', { name: '股票' });
    await user.type(combo, '23');
    expect(combo).toHaveAttribute('aria-expanded', 'true');
    await user.click(screen.getByRole('option', { name: /2330/ }));
    expect(combo).toHaveValue('2330');
    expect(dialog()).toHaveTextContent('台積電');
    expect(dialog()).toHaveTextContent('現價 NT$1,180');
    expect(within(dialog()).getByLabelText('成交價')).toHaveValue('1,180');
    await user.type(shares(), '100');

    await waitFor(() => expect(within(dialog()).getByLabelText('手續費', { exact: true })).toHaveValue('168'));
    expect(api.previewTrade).toHaveBeenLastCalledWith(
      expect.objectContaining({ side: 'buy', symbol: '2330', shares: 100, price: 1180, fee: null, tax: null }),
      expect.any(AbortSignal),
    );
    expect(dialog()).toHaveTextContent('−NT$118,168');
    expect(dialog()).toHaveTextContent('含費 NT$168');

    await user.click(screen.getByRole('radio', { name: '永豐' }));
    await waitFor(() => expect(save()).toBeEnabled());
    await user.click(save());
    await waitFor(() =>
      expect(onSaveTrade).toHaveBeenCalledWith(
        expect.objectContaining({
          side: 'buy',
          symbol: '2330',
          shares: 100,
          price: 1180,
          broker: 'sinopac',
          fee: null,
          tax: null,
          date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        }),
      ),
    );
  });

  it('定期定額：買進才有「買進方式」，選了送 dca 給試算與儲存，摘要標出定期定額費率', async () => {
    const user = userEvent.setup();
    vi.mocked(api.previewTrade).mockResolvedValue(
      preview({ side: 'buy', symbol: '2330', shares: 10, price: 1180, amount: 11_800, fee: 1, net: 11_801, feeRate: 0.0085, feeBroker: 'sinopac', dca: true }),
    );
    const { onSaveTrade } = renderModal();
    const combo = screen.getByRole('combobox', { name: '股票' });
    await user.type(combo, '23');
    await user.click(screen.getByRole('option', { name: /2330/ }));
    await user.type(shares(), '10');
    await user.click(screen.getByRole('radio', { name: '永豐' }));
    const mode = screen.getByRole('radiogroup', { name: '買進方式' });
    expect(within(mode).getByRole('radio', { name: '一般' })).toBeChecked();
    await user.click(within(mode).getByRole('radio', { name: '定期定額' }));
    await waitFor(() =>
      expect(api.previewTrade).toHaveBeenLastCalledWith(
        expect.objectContaining({ broker: 'sinopac', dca: true }),
        expect.any(AbortSignal),
      ),
    );
    expect(await within(dialog()).findByText(/永豐定期定額費率/)).toBeInTheDocument();
    await user.click(save());
    await waitFor(() => expect(onSaveTrade).toHaveBeenCalledWith(expect.objectContaining({ dca: true })));

    // 賣出沒有定期定額
    await user.click(screen.getByRole('radio', { name: '賣出' }));
    expect(screen.queryByRole('radiogroup', { name: '買進方式' })).toBeNull();
  });

  it('版面：日期收在「更多」、彙總塊在最後；連動現金帳戶時講出扣款後餘額與不足', async () => {
    const user = userEvent.setup();
    vi.mocked(api.previewTrade).mockResolvedValue(
      preview({ side: 'buy', symbol: '2330', shares: 1000, price: 1180, amount: 1_180_000, fee: 1682, net: 1_181_682 }),
    );
    renderModal({ preset: { side: 'buy', cashId: 'cash-tw' } });
    const form = within(dialog()).getByRole('form', { name: '交易' });
    // 日期在「更多」裡（預設今天），帶了現金帳戶時「更多」自己展開
    const more = within(form).getByRole('button', { name: /更多/ });
    expect(more).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(more.getAttribute('aria-controls')!)).toContainElement(
      within(form).getByLabelText('日期'),
    );
    // 彙總塊是表單裡最後一塊（結果先講：在操作列正上方）
    const summary = form.querySelector('.fm-summary')!;
    expect(summary.compareDocumentPosition(form.querySelector('.fm-more')!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();

    const combo = screen.getByRole('combobox', { name: '股票' });
    await user.type(combo, '23');
    await user.click(screen.getByRole('option', { name: /2330/ }));
    await user.type(shares(), '1000');
    expect(await within(dialog()).findByText('預估實付')).toBeInTheDocument();
    // 268,400 − 1,181,682 → 負的：用 --warn 那一列講「餘額不足」
    const row = (await within(dialog()).findByText(/台新銀行 扣款後/)).closest('.fm-summary-row')!;
    expect(row).toHaveClass('rx-cash-short');
    expect(row).toHaveTextContent('餘額不足，儲存會被拒絕');
    expect(row).toHaveTextContent('−NT$913,282');
  });

  it('股票欄內的名稱與現價掛在 combobox 的 aria-describedby（螢幕閱讀器念得到）', async () => {
    const user = userEvent.setup();
    renderModal();
    const combo = screen.getByRole('combobox', { name: '股票' });
    expect(combo).not.toHaveAttribute('aria-describedby');
    await user.type(combo, '2330');
    expect(combo).toHaveAccessibleDescription('台積電 現價 NT$1,180');
    await user.clear(combo);
    await user.type(combo, '2317');
    expect(combo).toHaveAccessibleDescription('新代碼');
  });

  it('賣出：點開股票欄列出全部持股（舊版下拉的行為，不只前幾檔）', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 12 }, (_, i) =>
      makeStock(String(1101 + i), `股票${i + 1}`, [{ id: `lot-${i}`, shares: 1000, cost: 10, broker: 'sinopac' }]),
    );
    renderModal({ stocks: many });
    await user.click(screen.getByRole('radio', { name: '賣出' }));
    await user.click(screen.getByRole('combobox', { name: '股票' }));
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(12);
    await user.click(screen.getByRole('option', { name: /1112/ }));
    expect(screen.getByRole('combobox', { name: '股票' })).toHaveValue('1112');
  });

  it('切到賣出、多批還沒分配：試算清空，手續費與總額不留買進的數字', async () => {
    const user = userEvent.setup();
    vi.mocked(api.previewTrade).mockResolvedValue(
      preview({ side: 'buy', symbol: '009816', shares: 2, price: 12, amount: 24, fee: 20, net: 44, lots: undefined }),
    );
    renderModal();
    await user.type(screen.getByRole('combobox', { name: '股票' }), '009816');
    await user.type(within(dialog()).getByLabelText('成交價'), '12');
    await user.type(shares(), '2');
    await waitFor(() => expect(within(dialog()).getByLabelText('手續費', { exact: true })).toHaveValue('20'));
    expect(dialog()).toHaveTextContent('−NT$44');
    fireEvent.click(screen.getByRole('radio', { name: '賣出' }));
    expect(within(dialog()).getByLabelText('手續費', { exact: true })).toHaveValue('');
    expect(dialog()).not.toHaveTextContent('+44');
    expect(dialog()).not.toHaveTextContent('−NT$44');
  });

  it('券商 chips：有 API 的 ＋ 持股裡標過的 ＋ 手動；「手動」打開自由輸入（其他券商／未指定）', async () => {
    const user = userEvent.setup();
    renderModal();
    const group = await screen.findByRole('radiogroup', { name: '券商' });
    await waitFor(() => expect(within(group).getAllByRole('radio').map((r) => r.textContent)).toEqual(['永豐', '國泰', '手動']));
    expect(within(group).queryByRole('radio', { checked: true })).toBeNull();
    await user.click(within(group).getByRole('radio', { name: '手動' }));
    // 有 datalist（券商建議）的 input 是 combobox 角色
    const manual = screen.getByLabelText('券商名稱');
    await waitFor(() => expect(document.activeElement).toBe(manual));
    await user.type(manual, '元大');
    expect(within(group).getByRole('radio', { name: '手動' })).toHaveAttribute('aria-checked', 'true');
    // 再點一次 = 取消（未指定）
    await user.click(within(group).getByRole('radio', { name: '手動' }));
    expect(screen.queryByLabelText('券商名稱')).toBeNull();
  });

  it('打一個持股裡沒有的代號：標「新代碼」並問名稱；不問市場', async () => {
    const user = userEvent.setup();
    renderModal();
    await user.type(screen.getByRole('combobox', { name: '股票' }), '2317');
    expect(dialog()).toHaveTextContent('新代碼');
    expect(within(dialog()).getByLabelText(/名稱/)).toBeInTheDocument();
    expect(within(dialog()).queryByLabelText('市場')).toBeNull();
  });

  it('combobox：方向鍵＋Enter 選、Esc 只收清單不關視窗', async () => {
    const user = userEvent.setup();
    const { onClose } = renderModal();
    const combo = screen.getByRole('combobox', { name: '股票' });
    await user.click(combo);
    await user.keyboard('{ArrowDown}');
    expect(combo).toHaveAttribute('aria-activedescendant');
    await user.keyboard('{Escape}');
    expect(combo).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(combo).toHaveValue('009816');
  });

  it('新的賣出、只有一批：股數照舊空白、按了儲存才說缺什麼（不是無聲停用）', async () => {
    const user = userEvent.setup();
    const { onSaveTrade } = renderModal();
    await user.click(screen.getByRole('radio', { name: '賣出' }));
    await pickHolding(user, '3010');
    expect(shares()).toHaveValue('');
    expect(dialog()).toHaveTextContent('這批全賣');
    expect(save()).toBeEnabled();
    await user.click(save());
    expect(onSaveTrade).not.toHaveBeenCalled();
    // 錯誤掛在「股數」那一格上，不是只丟一條孤零零的橫幅
    const sharesInput = shares();
    expect(sharesInput).toHaveAttribute('aria-invalid', 'true');
    const ids = sharesInput.getAttribute('aria-describedby')!.split(' ');
    expect(ids.map((id) => document.getElementById(id)?.textContent).join(' ')).toContain('股數要大於 0');
  });

  it('多批持股：出現「從哪些批次賣出」、沒分配時按儲存會說出理由', async () => {
    const user = userEvent.setup();
    const { onSaveTrade } = renderModal();
    await user.click(screen.getByRole('radio', { name: '賣出' }));
    await pickHolding(user, '009816');
    expect(shares()).toHaveValue('');
    expect(screen.getByText('從哪些批次賣出')).toBeInTheDocument();
    await user.type(shares(), '7');
    await user.type(within(dialog()).getByLabelText('成交價'), '12');
    await user.click(save());
    expect(onSaveTrade).not.toHaveBeenCalled();
    expect(await within(dialog()).findByText('請至少指定一批要賣的持有批次')).toBeInTheDocument();
  });

  it('多批賣出：股數與各批分配一起送出', async () => {
    const user = userEvent.setup();
    const { onSaveTrade } = renderModal();
    await user.click(screen.getByRole('radio', { name: '賣出' }));
    await pickHolding(user, '009816');
    await user.type(shares(), '7');
    await user.type(within(dialog()).getByLabelText('成交價'), '12');
    await user.type(screen.getByLabelText('成本 NT$10.00 的分配股數'), '5');
    await user.type(screen.getByLabelText('成本 NT$20.00 的分配股數'), '2');

    await waitFor(() => expect(save()).toBeEnabled());
    await user.click(save());
    await waitFor(() =>
      expect(onSaveTrade).toHaveBeenCalledWith(
        expect.objectContaining({
          side: 'sell',
          symbol: '009816',
          shares: 7,
          // 新的賣出不帶券商：後端用各批自己的
          broker: '',
          lotAllocations: [
            { lotId: 'lot-a', shares: 5 },
            { lotId: 'lot-b', shares: 2 },
          ],
        }),
      ),
    );
  });

  it('「全部賣出」填滿每一批與總股數', async () => {
    const user = userEvent.setup();
    const { onSaveTrade } = renderModal();
    await user.click(screen.getByRole('radio', { name: '賣出' }));
    await pickHolding(user, '009816');
    await user.click(screen.getByRole('button', { name: '全部賣出' }));

    expect(shares()).toHaveValue('15');
    expect(screen.getByLabelText('成本 NT$10.00 的分配股數')).toHaveValue('5');
    expect(screen.getByLabelText('成本 NT$20.00 的分配股數')).toHaveValue('10');
    // 數字包在等寬的 span 裡：比對整段文字
    expect(screen.getByRole('region', { name: '賣出批次分配' })).toHaveTextContent('已分配 15 股 ／ 總股數 15 股');
    await user.type(within(dialog()).getByLabelText('成交價'), '12');
    await waitFor(() => expect(save()).toBeEnabled());
    await user.click(save());
    await waitFor(() =>
      expect(onSaveTrade).toHaveBeenCalledWith(
        expect.objectContaining({
          shares: 15,
          lotAllocations: [
            { lotId: 'lot-a', shares: 5 },
            { lotId: 'lot-b', shares: 10 },
          ],
        }),
      ),
    );
  });

  it('手續費與證交稅可「修改」成手填（送進試算），「自動」改回來', async () => {
    const user = userEvent.setup();
    renderModal();
    await user.click(screen.getByRole('radio', { name: '賣出' }));
    await pickHolding(user, '3010');
    await user.type(shares(), '1');
    await user.click(screen.getByRole('button', { name: '修改手續費' }));
    const fee = within(dialog()).getByLabelText('手續費', { exact: true });
    await waitFor(() => expect(document.activeElement).toBe(fee));
    await user.type(fee, '7');
    await user.click(screen.getByRole('button', { name: '修改證交稅' }));
    await user.type(within(dialog()).getByLabelText('證交稅', { exact: true }), '3');

    await waitFor(() =>
      expect(api.previewTrade).toHaveBeenCalledWith(
        expect.objectContaining({ fee: 7, tax: 3 }),
        expect.any(AbortSignal),
      ),
    );
    expect(within(dialog()).getByLabelText('手續費', { exact: true })).toHaveValue('7');
    expect(within(dialog()).getByLabelText('證交稅', { exact: true })).toHaveValue('3');

    await user.click(screen.getByRole('button', { name: '手續費改回自動試算' }));
    await waitFor(() =>
      expect(api.previewTrade).toHaveBeenLastCalledWith(
        expect.objectContaining({ fee: null, tax: 3 }),
        expect.any(AbortSignal),
      ),
    );
    expect(within(dialog()).getByLabelText('手續費', { exact: true })).toHaveAttribute('readonly');
  });

  it('試算回警告：講出來、存不進去', async () => {
    const user = userEvent.setup();
    vi.mocked(api.previewTrade).mockResolvedValue(preview({ warning: '這批只有 1 股，不夠賣 5 股。' }));
    const { onSaveTrade } = renderModal();
    await user.click(screen.getByRole('radio', { name: '賣出' }));
    await pickHolding(user, '3010');
    await user.type(shares(), '5');
    await user.type(within(dialog()).getByLabelText('成交價'), '12');
    expect(await screen.findByText('這批只有 1 股，不夠賣 5 股。')).toBeInTheDocument();
    await user.click(save());
    expect(onSaveTrade).not.toHaveBeenCalled();
    expect(within(dialog()).getAllByText('這批只有 1 股，不夠賣 5 股。').length).toBeGreaterThan(0);
  });

  it('試算失敗：摘要講「試算失敗」', async () => {
    const user = userEvent.setup();
    vi.mocked(api.previewTrade).mockRejectedValue(new Error('後端沒回應'));
    renderModal();
    await user.type(screen.getByRole('combobox', { name: '股票' }), '2330');
    await user.type(shares(), '1');
    await user.type(within(dialog()).getByLabelText('成交價'), '10');
    expect(await screen.findByText(/試算失敗：後端沒回應/)).toBeInTheDocument();
  });

  it('預填（帳戶頁的記一筆）：「更多」自動展開、帶好台幣帳戶；外幣帳戶不在選項', async () => {
    const user = userEvent.setup();
    const { onSaveTrade } = renderModal({ preset: { cashId: 'cash-tw' } });
    expect(screen.getByRole('button', { name: /更多/ })).toHaveAttribute('aria-expanded', 'true');
    const group = screen.getByRole('radiogroup', { name: '實付從現金帳戶扣款' });
    expect(within(group).getByRole('radio', { name: '台新銀行' })).toHaveAttribute('aria-checked', 'true');
    expect(within(group).queryByRole('radio', { name: '日圓帳戶' })).toBeNull();
    await user.type(screen.getByRole('combobox', { name: '股票' }), '2330');
    await user.type(shares(), '1');
    await user.type(within(dialog()).getByLabelText('成交價'), '10');
    await waitFor(() => expect(save()).toBeEnabled());
    await user.click(save());
    await waitFor(() => expect(onSaveTrade).toHaveBeenCalledWith(expect.objectContaining({ cashId: 'cash-tw' })));
  });

  it('預填（個股明細的賣出）：賣出、代號、單一批次自動帶入，焦點在股數', async () => {
    renderModal({ preset: { side: 'sell', symbol: '3010' } });
    expect(screen.getByRole('radio', { name: '賣出' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('combobox', { name: '股票' })).toHaveValue('3010');
    await waitFor(() => expect(document.activeElement).toBe(shares()));
  });

  it('常用張數在「更多」：1 張／+1 張設股數', async () => {
    const user = userEvent.setup();
    renderModal();
    await user.click(screen.getByRole('button', { name: /更多/ }));
    await user.click(screen.getByRole('button', { name: '5 張' }));
    expect(shares()).toHaveValue('5,000');
    await user.click(screen.getByRole('button', { name: '+1 張' }));
    expect(shares()).toHaveValue('6,000');
    expect(screen.getByRole('button', { name: '5 張' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('儲存失敗：錯誤留在表單裡', async () => {
    const user = userEvent.setup();
    const { onSaveTrade } = renderModal();
    onSaveTrade.mockRejectedValueOnce(new Error('現金不足'));
    await user.type(screen.getByRole('combobox', { name: '股票' }), '2330');
    await user.type(shares(), '1');
    await user.type(within(dialog()).getByLabelText('成交價'), '10');
    await waitFor(() => expect(save()).toBeEnabled());
    await user.click(save());
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('現金不足');
  });
});

describe('記一筆 › 交易：多批賣出的試算提示', () => {
  it('股票、股數、成交價都填了、只差批次分配：講「分配好要賣的批次」與還差多少，不叫人去填已經填好的欄位', async () => {
    const user = userEvent.setup();
    renderModal({ preset: { side: 'sell' } });
    await pickHolding(user, '009816');
    await user.type(shares(), '8');
    await user.clear(within(dialog()).getByLabelText('成交價'));
    await user.type(within(dialog()).getByLabelText('成交價'), '12');
    const summary = within(dialog()).getByText(/分配好要賣的批次後試算/);
    expect(summary).toHaveTextContent('分配好要賣的批次後試算（尚有 8 股 未分配）');
    expect(within(dialog()).queryByText('填好股票、股數與成交價後試算')).toBeNull();
  });

  it('交易紀錄不可編輯：沒有「編輯交易」這個標題', () => {
    renderModal();
    expect(screen.queryByRole('dialog', { name: '編輯交易' })).toBeNull();
    expect(screen.getByRole('dialog', { name: '記一筆' })).toBeInTheDocument();
  });
});

describe('記一筆 › 消費：分類清單還沒讀到（null ≠ 空）', () => {
  it('讀取中：說「讀取分類中…」，不是一排空的 chips；儲存擋下來並講原因', async () => {
    const user = userEvent.setup();
    const { onSaveExpense } = renderModal({ tab: 'expense', categories: null });
    expect(within(dialog()).getByRole('status')).toHaveTextContent('讀取分類中…');
    await user.type(within(dialog()).getByLabelText('金額'), '100');
    await user.type(within(dialog()).getByLabelText('項目'), '測試');
    await user.click(save());
    expect(await within(dialog()).findByText('分類清單還在讀取中，請稍候，或用「＋」填這一筆的分類')).toBeInTheDocument();
    expect(within(dialog()).queryByText('請選擇或新增一個分類')).toBeNull();
    expect(onSaveExpense).not.toHaveBeenCalled();
  });

  it('讀取失敗：講錯誤、給重試；「＋」自己填一個分類照樣能存', async () => {
    const user = userEvent.setup();
    const onRetryCategories = vi.fn();
    const { onSaveExpense } = renderModal({
      tab: 'expense',
      categories: null,
      categoriesError: '暫時性錯誤',
      onRetryCategories,
    });
    const alert = within(dialog()).getByText(/分類讀取失敗：暫時性錯誤/);
    await user.click(within(alert).getByRole('button', { name: '重試' }));
    expect(onRetryCategories).toHaveBeenCalledTimes(1);

    await user.type(within(dialog()).getByLabelText('金額'), '100');
    await user.type(within(dialog()).getByLabelText('項目'), '測試');
    await user.click(within(dialog()).getByRole('button', { name: '其他分類' }));
    await user.type(within(dialog()).getByLabelText('新分類名稱'), '餐飲');
    await user.click(save());
    await waitFor(() => expect(onSaveExpense).toHaveBeenCalledWith(expect.objectContaining({ category: '餐飲', amount: 100 }), { addCategory: true }));
  });
});

describe('記一筆 › 消費', () => {
  it('只送純消費欄位：日期、項目、分類、對象、幣別、金額、備註（沒有付款帳戶）', async () => {
    const user = userEvent.setup();
    const { onSaveExpense } = renderModal({ tab: 'expense' });
    expect(screen.queryByText('付款帳戶')).toBeNull();
    await user.type(within(dialog()).getByLabelText('金額'), '1320');
    fireEvent.blur(within(dialog()).getByLabelText('金額'));
    expect(within(dialog()).getByLabelText('金額')).toHaveValue('1,320');
    await user.selectOptions(within(dialog()).getByLabelText('幣別'), 'JPY');
    await user.type(within(dialog()).getByLabelText('項目'), '晚餐 · 拉麵');
    await user.click(screen.getByRole('radio', { name: '交通' }));
    await user.click(screen.getByRole('radio', { name: '中油' }));
    await user.click(save());

    expect(onSaveExpense).toHaveBeenCalledWith({
      kind: 'expense',
      date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      title: '晚餐 · 拉麵',
      category: '交通',
      merchant: '中油',
      currency: 'JPY',
      amount: 1320,
      note: '',
    }, { addCategory: false });
  });

  it('分類預設第一個；「＋」記清單外的分類；對象可自由輸入', async () => {
    const user = userEvent.setup();
    const { onSaveExpense } = renderModal({ tab: 'expense' });
    expect(screen.getByRole('radio', { name: '餐飲' })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('button', { name: '其他分類' }));
    const input = screen.getByRole('textbox', { name: '新分類名稱' });
    await waitFor(() => expect(document.activeElement).toBe(input));
    await user.type(input, '攝影器材');
    expect(screen.getByRole('radio', { name: '餐飲' })).toHaveAttribute('aria-checked', 'false');
    await user.type(screen.getByRole('textbox', { name: '其他對象' }), '相機行');
    await user.type(within(dialog()).getByLabelText('項目'), '鏡頭');
    await user.type(within(dialog()).getByLabelText('金額'), '5000');
    await user.click(save());
    expect(onSaveExpense).toHaveBeenCalledWith(
      expect.objectContaining({ category: '攝影器材', merchant: '相機行', currency: 'TWD' }),
      // 「＋」新打的消費分類：存檔時一併加進分類清單
      { addCategory: true },
    );
  });

  it('對象：最近最常用的 4 個', () => {
    renderModal({ tab: 'expense' });
    const group = screen.getByRole('radiogroup', { name: '對象' });
    expect(within(group).getAllByRole('radio').map((r) => r.textContent)).toEqual(['全聯', '中油', '巷口咖啡', '台電']);
  });

  it('驗證：沒填項目、金額不是正數時講出來、不送出', async () => {
    const user = userEvent.setup();
    const { onSaveExpense } = renderModal({ tab: 'expense' });
    await user.click(save());
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('請輸入消費項目');
    await user.type(within(dialog()).getByLabelText('項目'), '午餐');
    await user.click(save());
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('消費金額必須大於 0');
    expect(onSaveExpense).not.toHaveBeenCalled();
  });

  it('收入：分類換成物品出售、送出 kind=income，不占消費的對象 chips', async () => {
    const user = userEvent.setup();
    const { onSaveExpense } = renderModal({ tab: 'expense' });
    await user.click(within(dialog()).getByRole('radio', { name: '收入' }));
    expect(within(dialog()).getByRole('radio', { name: '物品出售' })).toHaveAttribute('aria-checked', 'true');
    expect(within(dialog()).queryByRole('radio', { name: '餐飲' })).toBeNull();
    expect(within(dialog()).queryByRole('radio', { name: '全聯' })).toBeNull();
    await user.type(within(dialog()).getByLabelText('項目'), '舊筆電');
    await user.type(within(dialog()).getByLabelText('金額'), '8000');
    await user.type(within(dialog()).getByRole('textbox', { name: '其他對象' }), '拍賣');
    await user.click(save());
    expect(onSaveExpense).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'income', title: '舊筆電', category: '物品出售', merchant: '拍賣', amount: 8000 }),
      { addCategory: false },
    );
  });

  it('編輯消費：沒有分頁、標題「編輯消費」、預填（有備註時「更多」展開）', async () => {
    const user = userEvent.setup();
    const row = expense({ id: 'exp-9', title: '房租', category: '居住', merchant: '房東', amount: 18000, note: '九月' });
    const { onSaveExpense } = renderModal({ tab: 'expense', editExpense: row });
    expect(screen.getByRole('dialog', { name: '編輯消費' })).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(within(dialog()).getByLabelText('項目')).toHaveValue('房租');
    expect(within(dialog()).getByLabelText('金額')).toHaveValue('18,000');
    // 居住 不在分類清單裡也照樣列出來、選著
    expect(screen.getByRole('radio', { name: '居住' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('textbox', { name: '其他對象' })).toHaveValue('房東');
    expect(within(dialog()).getByLabelText('備註')).toHaveValue('九月');
    await user.click(save());
    expect(onSaveExpense).toHaveBeenCalledWith(
      expect.objectContaining({ title: '房租', category: '居住', merchant: '房東', amount: 18000, note: '九月' }),
      { addCategory: false },
    );
  });
});

describe('小工具', () => {
  it('groupDigits：補千分位、保留使用者打的小數、不是數字就原樣', () => {
    expect(groupDigits('1180')).toBe('1,180');
    expect(groupDigits('1,180')).toBe('1,180');
    expect(groupDigits('198.50')).toBe('198.50');
    expect(groupDigits('7335')).toBe('7,335');
    expect(groupDigits('')).toBe('');
    expect(groupDigits('abc')).toBe('abc');
    expect(groupDigits('1.2.3')).toBe('1.2.3');
  });

  it('topMerchants：次數多的在前、同次數最近的在前、空的不算', () => {
    expect(topMerchants(expenses, 4)).toEqual(['全聯', '中油', '巷口咖啡', '台電']);
    expect(topMerchants([], 4)).toEqual([]);
  });

  it('tradeNotice：賣光一批、整檔移除（連累計股利）、現金撥入都講出來', () => {
    const base = { trade: { symbol: '2330' } as Trade, lotClosed: false, stockRemoved: false, lostDividends: 0 };
    expect(tradeNotice(base)).toBe('已記錄交易。');
    expect(
      tradeNotice({ ...base, trades: [base.trade, base.trade], lotClosed: true, stockRemoved: true, lostDividends: 2400, cashDelta: 803_990 }),
    ).toBe(
      '已記錄 2 筆賣出（各批一列）。有批次已全部賣出並移除。2330 已無任何持有批次，該檔一併從持股移除，累計已領股利 NT$2,400 也跟著消失。已將實收 NT$803,990 撥入選定的現金帳戶。',
    );
    expect(tradeNotice({ ...base, cashDelta: -118_168 })).toContain('已從選定的現金帳戶扣除實付 NT$118,168。');
  });
});
