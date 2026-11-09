/**
 * 階段 4 重畫的那一批 Modal（記一筆與設定以外）：共用零件（PickField、FormFooter、
 * PeriodFields、CategoryField）與每個視窗送出去的內容 —— 版面換了，送出的 payload
 * 必須跟舊版一模一樣。
 */
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import * as Dialog from 'radix-ui/dialog';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../../api';
import { designData, DESIGN_IDS } from '../../../../e2e/fixtures/design-data';
import type { CashRow, Liability, RepaymentPreview, SyncPlan } from '../../../types';
import CashModal from '../../CashModal';
import DividendClaimModal from '../../DividendClaimModal';
import DividendRewardModal from '../../DividendRewardModal';
import ExpensePayModal from '../../ExpensePayModal';
import IncomeReceiveModal from '../../IncomeReceiveModal';
import LiabilityModal from '../../LiabilityModal';
import RepaymentModal from '../../RepaymentModal';
import StockModal from '../../StockModal';
import SyncModal from '../../SyncModal';
import TargetsModal from '../../TargetsModal';
import { FormFooter, PickField } from '../parts';
import { CategoryField, PeriodFields } from '../recurring';
import { remoteSyncPlan } from '../../../remoteSync';

// 遠端同步走指令佇列（輪詢），這裡只要它回一份比對結果
vi.mock('../../../remoteSync', () => ({ remoteSyncPlan: vi.fn(), remoteSyncApply: vi.fn() }));

const snap = designData.snapshot;
const user = () => userEvent.setup();
const radios = (group: string) => within(screen.getByRole('radiogroup', { name: group }));
const checked = (group: string) => radios(group).getByRole('radio', { checked: true });

beforeEach(() => {
  vi.spyOn(api, 'brokers').mockResolvedValue({ suggestions: [] });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/* ---------- 共用零件 ---------- */

describe('PickField', () => {
  function Harness({ n, none }: { n: number; none?: string }) {
    const [value, setValue] = useState('');
    const options = Array.from({ length: n }, (_, i) => ({ value: `v${i}`, label: `選項${i}`, title: `說明${i}` }));
    return (
      <>
        <PickField label="帳戶" options={options} value={value} onChange={setValue} noneLabel={none} placeholder="請選擇" />
        <output aria-label="值">{value || '(空)'}</output>
      </>
    );
  }

  it('選項（含「不指定」）≤ 6 是 chips：radiogroup 用欄名命名，「不指定」送空字串', async () => {
    const u = user();
    render(<Harness n={5} none="不指定" />);
    expect(radios('帳戶').getAllByRole('radio')).toHaveLength(6);
    expect(checked('帳戶')).toHaveAccessibleName('不指定');
    await u.click(radios('帳戶').getByRole('radio', { name: '選項2' }));
    expect(screen.getByLabelText('值')).toHaveTextContent('v2');
    expect(radios('帳戶').getByRole('radio', { name: '選項2' })).toHaveAttribute('title', '說明2');
    await u.click(radios('帳戶').getByRole('radio', { name: '不指定' }));
    expect(screen.getByLabelText('值')).toHaveTextContent('(空)');
  });

  it('超過 6 個換成原生下拉，選項文字帶說明；值一樣', async () => {
    const u = user();
    render(<Harness n={6} none="不指定" />);
    expect(screen.queryByRole('radiogroup')).toBeNull();
    const select = screen.getByLabelText('帳戶');
    expect(select.tagName).toBe('SELECT');
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toContain('選項3 · 說明3');
    await u.selectOptions(select, 'v3');
    expect(screen.getByLabelText('值')).toHaveTextContent('v3');
  });

  it('沒有「不指定」時，chips 一開始沒有選中；下拉的第一個是 placeholder', () => {
    render(<Harness n={2} />);
    expect(radios('帳戶').queryByRole('radio', { checked: true })).toBeNull();
    cleanup();
    render(<Harness n={7} />);
    expect(within(screen.getByLabelText('帳戶')).getAllByRole('option')[0]).toHaveTextContent('請選擇');
  });
});

describe('FormFooter', () => {
  it('主鈕是 form= 指向的 submit；busy 時兩顆都停用、主鈕換字', () => {
    const { rerender } = render(
      <Dialog.Root open>
        <Dialog.Content aria-describedby={undefined}>
          <Dialog.Title>t</Dialog.Title>
          <FormFooter formId="f1" busy={false} label="記錄" note="不會動現金" />
        </Dialog.Content>
      </Dialog.Root>,
    );
    expect(screen.getByRole('button', { name: '記錄' })).toHaveAttribute('form', 'f1');
    expect(screen.getByRole('button', { name: '記錄' })).toHaveAttribute('type', 'submit');
    expect(screen.getByText('不會動現金')).toHaveClass('footer-note');
    rerender(
      <Dialog.Root open>
        <Dialog.Content aria-describedby={undefined}>
          <Dialog.Title>t</Dialog.Title>
          <FormFooter formId="f1" busy label="記錄" />
        </Dialog.Content>
      </Dialog.Root>,
    );
    expect(screen.getByRole('button', { name: '儲存中…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled();
  });
});

describe('PeriodFields / CategoryField', () => {
  it('無期限 ⇄ 結束月份（取消勾選 = 從開始月份起算）', async () => {
    const u = user();
    function Harness() {
      const [end, setEnd] = useState('');
      return <PeriodFields startMonth="2026-09" onStart={() => undefined} endMonth={end} onEnd={setEnd} />;
    }
    render(<Harness />);
    expect(screen.getByRole('group', { name: '執行期間' })).toBeInTheDocument();
    expect(screen.getByText('持續執行，直到手動停用')).toBeInTheDocument();
    await u.click(screen.getByRole('checkbox', { name: '無期限' }));
    expect(screen.getByLabelText('結束月份年份')).toHaveValue('2026');
    expect(screen.getByLabelText('結束月份月份')).toHaveValue('09');
    // 欄名「結束月份」指向年份下拉
    expect(screen.getByLabelText('結束月份', { selector: 'select' })).toBe(screen.getByLabelText('結束月份年份'));
  });

  it('分類 ≤ 8 是 chips、更多是下拉；清單外的舊分類照樣列出來', () => {
    render(<CategoryField categories={['薪資', '租金']} value="舊分類" onChange={() => undefined} />);
    expect(radios('分類').getAllByRole('radio').map((r) => r.textContent)).toEqual(['薪資', '租金', '舊分類']);
    expect(checked('分類')).toHaveTextContent('舊分類');
    cleanup();
    render(<CategoryField categories={Array.from({ length: 9 }, (_, i) => `c${i}`)} value="c4" onChange={() => undefined} />);
    expect(screen.getByLabelText('分類')).toHaveValue('c4');
  });
});

/* ---------- 各視窗送出的內容 ---------- */

describe('StockModal（批次編輯器）', () => {
  it('每一格都有名字；加一批、移除一批；送出的內容跟舊版一樣', async () => {
    const u = user();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const row = snap.stocks.find((s) => s.symbol === '2330')!;
    render(<StockModal row={row} onClose={vi.fn()} onSave={onSave} />);

    expect(screen.getByRole('dialog', { name: '編輯持股' })).toBeInTheDocument();
    const lots = screen.getAllByRole('group', { name: /^第 \d 批$/ });
    expect(lots).toHaveLength(row.lots.length);
    // 只剩一批時不能移除；兩批以上可以
    expect(screen.getByRole('button', { name: '移除第 1 批' })).toBeEnabled();

    // 市場只分台股／美股／加密貨幣；已領過股利的持股「更多」預設展開
    expect(within(screen.getByRole('radiogroup', { name: '市場' })).getByRole('radio', { name: '台股' })).toBeChecked();

    await u.click(screen.getByRole('button', { name: '＋ 加一批' }));
    const n = row.lots.length + 1;
    await u.type(screen.getByLabelText(`第 ${n} 批 股數`), '2050');
    await u.type(screen.getByLabelText(`第 ${n} 批 成本價`), '1,000');
    await u.type(screen.getByLabelText(`第 ${n} 批 券商`), ' 元大 ');
    await u.click(screen.getByRole('button', { name: '儲存' }));

    expect(onSave).toHaveBeenCalledWith({
      symbol: '2330',
      name: row.name,
      market: row.market,
      dividends: row.dividends,
      lots: [
        ...row.lots.map((l) => ({ shares: l.shares, cost: l.cost, broker: l.broker ?? '', dca: false })),
        { shares: 2050, cost: 1000, broker: '元大', dca: false },
      ],
    });
  });

  it('新增：沒代碼擋下、錯誤在操作列上方；名稱留空用代碼', async () => {
    const u = user();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<StockModal row={null} onClose={vi.fn()} onSave={onSave} />);
    expect(screen.getByLabelText('股票代碼')).toHaveFocus();
    expect(screen.getByRole('button', { name: '移除第 1 批' })).toBeDisabled();
    await u.click(screen.getByRole('button', { name: '儲存' }));
    expect(screen.getByRole('alert')).toHaveTextContent('請填寫股票代碼');
    expect(onSave).not.toHaveBeenCalled();

    // 新的一批是空的：只打代碼不會存出一筆成本 0 的 1,000 股
    await u.type(screen.getByLabelText('股票代碼'), '2317');
    await u.click(screen.getByRole('button', { name: '儲存' }));
    expect(screen.getByRole('alert')).toHaveTextContent('請填寫持有股數');
    expect(onSave).not.toHaveBeenCalled();

    await u.type(screen.getByLabelText('第 1 批 股數'), '1500');
    await u.type(screen.getByLabelText('第 1 批 成本價'), '200');
    expect(screen.getByText('平均成本').closest('.fm-summary')).toHaveTextContent('1.500 張');
    await u.click(screen.getByRole('button', { name: '儲存' }));
    expect(onSave).toHaveBeenCalledWith({
      symbol: '2317',
      name: '2317',
      market: 'TSE',
      dividends: 0,
      lots: [{ shares: 1500, cost: 200, broker: '', dca: false }],
    });
  });

  it('市場四選一：美股／英股／加密貨幣送 US／UK／CRYPTO、代碼轉大寫；編輯上櫃股保留原板別', async () => {
    const u = user();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const { unmount } = render(<StockModal row={null} onClose={vi.fn()} onSave={onSave} />);
    const markets = within(screen.getByRole('radiogroup', { name: '市場' }));
    expect(markets.getAllByRole('radio').map((r) => r.textContent)).toEqual(['台股', '美股', '英股', '加密貨幣']);
    // 累積已領股利收在「更多」裡
    expect(screen.getByLabelText('累積已領股利（元）')).not.toBeVisible();

    await u.click(markets.getByRole('radio', { name: '加密貨幣' }));
    await u.type(screen.getByLabelText('幣種'), 'btc');
    await u.type(screen.getByLabelText('第 1 批 數量'), '0.25');
    await u.click(screen.getByRole('button', { name: '儲存' }));
    expect(onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({ symbol: 'BTC', market: 'CRYPTO', lots: [{ shares: 0.25, cost: 0, broker: '', dca: false }] }),
    );
    unmount();

    // 英股：倫敦 USD 交易線，送 UK、代碼轉大寫；買進手續費與含費均價來自後端試算
    const previewHolding = vi.spyOn(api, 'previewHolding').mockResolvedValue({
      market: 'UK', currency: 'USD', isEtf: true, feeNote: '0.15%', shares: 100, amount: 450, fee: 0.68, total: 450.68, avgCost: 4.5068,
    });
    const ukView = render(<StockModal row={null} onClose={vi.fn()} onSave={onSave} />);
    await u.click(within(screen.getByRole('radiogroup', { name: '市場' })).getByRole('radio', { name: '英股' }));
    await u.type(screen.getByLabelText(/股票代碼/), 'valu');
    await u.type(screen.getByLabelText('第 1 批 股數'), '100');
    await u.type(screen.getByLabelText('第 1 批 成本價'), '4.5');
    await waitFor(() =>
      expect(previewHolding).toHaveBeenLastCalledWith(
        { market: 'UK', symbol: 'VALU', lots: [{ shares: 100, cost: 4.5, broker: '', dca: false }] },
        expect.anything(),
      ),
    );
    const summary = screen.getByText('平均成本（含手續費）').closest('.fm-summary')!;
    await waitFor(() => expect(summary).toHaveTextContent('買進手續費 · 0.15%'));
    expect(summary).toHaveTextContent('450.68');
    await u.click(screen.getByRole('button', { name: '儲存' }));
    // lot.cost 存成交價，不含手續費
    expect(onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({ symbol: 'VALU', market: 'UK', lots: [{ shares: 100, cost: 4.5, broker: '', dca: false }] }),
    );
    ukView.unmount();
    previewHolding.mockRestore();

    const otc = { ...snap.stocks[0]!, market: 'OTC' };
    render(<StockModal row={otc} onClose={vi.fn()} onSave={onSave} />);
    await u.click(screen.getByRole('button', { name: '儲存' }));
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ market: 'OTC' }));
  });
});

describe('CashModal', () => {
  it('外幣：彙總塊講約合台幣；送出的內容（餘額去掉千分位）', async () => {
    const u = user();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<CashModal row={null} rates={{ TWD: 1, USD: 32 }} onClose={vi.fn()} onSave={onSave} />);
    await u.type(screen.getByLabelText('帳戶名稱'), '美元戶');
    await u.selectOptions(screen.getByLabelText('幣別'), 'USD');
    await u.type(screen.getByLabelText('餘額'), '1000');
    await u.tab();
    expect(screen.getByLabelText('餘額')).toHaveValue('1,000');
    expect(screen.getByText('約合台幣').closest('.fm-summary')).toHaveTextContent('NT$32,000');
    await u.click(screen.getByRole('button', { name: '儲存' }));
    expect(onSave).toHaveBeenCalledWith({ institution: '美元戶', currency: 'USD', amount: 1000, note: '' });
  });
});

describe('TargetsModal', () => {
  const rebalance = snap.rebalance;

  it('常用比例是 chips，選了同時填兩格；自己打的數字不在清單就沒有選中', async () => {
    const u = user();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<TargetsModal rebalance={rebalance} total={1_000_000} onClose={vi.fn()} onSave={onSave} />);
    expect(checked('常用比例')).toHaveAccessibleName('70 / 30');
    await u.click(radios('常用比例').getByRole('radio', { name: '60 / 40' }));
    expect(screen.getByLabelText('台股（%）')).toHaveValue('60');
    expect(screen.getByLabelText('現金（%）')).toHaveValue('40');
    await u.clear(screen.getByLabelText('台股（%）'));
    await u.type(screen.getByLabelText('台股（%）'), '65');
    expect(radios('常用比例').queryByRole('radio', { checked: true })).toBeNull();
    expect(screen.getByText('換算後比例').closest('.fm-summary')).toHaveTextContent('61.9 / 38.1');
    await u.click(screen.getByRole('button', { name: '儲存' }));
    // 四類都送（沒填的送 0）：雲端整份替換
    expect(onSave).toHaveBeenCalledWith({ stock: 65, usStock: 0, crypto: 0, cash: 40 });
  });

  it('「關閉建議」送 0 / 0；兩格都 0 時儲存停用並說要按關閉建議', async () => {
    const u = user();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<TargetsModal rebalance={rebalance} total={1_000_000} onClose={vi.fn()} onSave={onSave} />);
    await u.clear(screen.getByLabelText('台股（%）'));
    await u.clear(screen.getByLabelText('現金（%）'));
    expect(screen.getByRole('button', { name: '儲存' })).toBeDisabled();
    expect(screen.getByText(/請按左下的「關閉建議」/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: '關閉建議' }));
    expect(onSave).toHaveBeenCalledWith({ stock: 0, usStock: 0, crypto: 0, cash: 0 });
  });

  it('美股／加密貨幣：填了就不顯示常用比例（套用會把它們歸零），換算後比例列出四類', async () => {
    const u = user();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<TargetsModal rebalance={rebalance} total={1_000_000} onClose={vi.fn()} onSave={onSave} />);
    await u.clear(screen.getByLabelText('台股（%）'));
    await u.type(screen.getByLabelText('台股（%）'), '50');
    await u.clear(screen.getByLabelText('海外股（%）'));
    await u.type(screen.getByLabelText('海外股（%）'), '20');
    await u.clear(screen.getByLabelText('加密貨幣（%）'));
    await u.type(screen.getByLabelText('加密貨幣（%）'), '10');
    await u.clear(screen.getByLabelText('現金（%）'));
    await u.type(screen.getByLabelText('現金（%）'), '20');
    expect(screen.queryByRole('radiogroup', { name: '常用比例' })).toBeNull();
    const summary = screen.getByText('換算後比例').closest('.fm-summary')!;
    expect(summary).toHaveTextContent('50.0 / 20.0 / 10.0 / 20.0');
    expect(summary).toHaveTextContent('加密貨幣');
    await u.click(screen.getByRole('button', { name: '儲存' }));
    expect(onSave).toHaveBeenCalledWith({ stock: 50, usStock: 20, crypto: 10, cash: 20 });
  });
});

describe('LiabilityModal', () => {
  const loan = snap.liabilities.find((l) => l.id === DESIGN_IDS.loan)!;

  it('種類是兩段切換；年利率 ⇄ 月付互推還在；送出整筆（保留 dueAckDate）', async () => {
    const u = user();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const row: Liability = { ...loan, dueAckDate: '2026-09-10' };
    render(<LiabilityModal row={row} liabilities={snap.liabilities} cash={snap.cash} rates={snap.fx.rates} onClose={vi.fn()} onSave={onSave} />);

    expect(checked('種類')).toHaveAccessibleName('貸款');
    expect(checked('扣款帳戶')).toHaveAccessibleName('台新銀行');
    expect(screen.getByLabelText('月付金')).toHaveValue('1,500');

    await u.clear(screen.getByLabelText('年利率 %'));
    await u.type(screen.getByLabelText('年利率 %'), '0');
    // 0% × 7 期：10,500 ÷ 7 = 1,500（互推算出來的也補千分位，跟打開時同一種寫法）
    expect(screen.getByLabelText('月付金')).toHaveValue('1,500');
    expect(screen.getByText(/改一邊會重算另一邊/)).toBeInTheDocument();

    await u.click(radios('扣款帳戶').getByRole('radio', { name: '不指定' }));
    await u.click(screen.getByRole('button', { name: '儲存' }));
    expect(onSave).toHaveBeenCalledWith({
      kind: 'loan',
      institution: '學貸',
      currency: 'TWD',
      balance: 10500,
      rate: 0,
      monthlyPayment: 1500,
      termMonths: 7,
      dueDay: 10,
      cashId: '',
      dueAckDate: '2026-09-10',
      note: loan.note,
    });
  });

  it('換幣別：同幣別的扣款帳戶才列得出來，原本選的清掉並講出來', async () => {
    const u = user();
    const card = snap.liabilities.find((l) => l.id === DESIGN_IDS.card)!;
    render(<LiabilityModal row={card} liabilities={snap.liabilities} cash={snap.cash} rates={{ TWD: 1, USD: 32 }} onClose={vi.fn()} onSave={vi.fn()} />);
    await u.selectOptions(screen.getByLabelText('幣別'), 'USD');
    expect(radios('扣款帳戶').getAllByRole('radio')).toHaveLength(1);
    expect(checked('扣款帳戶')).toHaveAccessibleName('不指定');
    expect(screen.getByText(/原本的扣款帳戶幣別不符已清空/)).toBeInTheDocument();
    expect(screen.getByText(/約合台幣/)).toBeInTheDocument();
  });
});

describe('RepaymentModal', () => {
  const pv = (over: Partial<RepaymentPreview> = {}): RepaymentPreview => ({
    date: '2026-09-22',
    liabilityId: DESIGN_IDS.card,
    liabilityName: '信用卡',
    cashId: DESIGN_IDS.cash.taishin,
    cashInstitution: '台新銀行',
    currency: 'TWD',
    amount: 28457,
    interest: 0,
    principal: 28457,
    balanceBefore: 28457,
    balanceAfter: 0,
    cashBefore: 268_400,
    cashAfter: 239_943,
    warning: '',
    note: '',
    ...over,
  });

  it('從待繳進來：負債 chips 帶好、金額補千分位、試算在彙總塊；送出內容跟舊版一樣', async () => {
    const u = user();
    const preview = vi.spyOn(api, 'previewRepayment').mockResolvedValue(pv());
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <RepaymentModal
        liabilities={snap.liabilities}
        cash={snap.cash}
        preset={{ liabilityId: DESIGN_IDS.card, amount: 28457 }}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );
    expect(checked('負債')).toHaveAccessibleName('信用卡');
    expect(checked('扣款帳戶')).toHaveAccessibleName('台新銀行');
    expect(screen.getByLabelText(/實付金額/)).toHaveValue('28,457');
    await waitFor(() => expect(screen.getByText('扣款後帳戶餘額')).toBeInTheDocument());
    expect(preview).toHaveBeenLastCalledWith(
      expect.objectContaining({ amount: 28457, interest: 0 }),
      expect.any(AbortSignal),
    );

    await u.click(radios('扣款帳戶').getByRole('radio', { name: '不動現金' }));
    await u.click(screen.getByRole('button', { name: '記錄' }));
    expect(onSave).toHaveBeenCalledWith({
      date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      liabilityId: DESIGN_IDS.card,
      cashId: '',
      amount: 28457,
      interest: 0,
      note: '',
    });
  });

  it('換負債：帶入那一筆的建議金額與扣款帳戶；試算有警告就不能存', async () => {
    const u = user();
    vi.spyOn(api, 'previewRepayment').mockResolvedValue(pv({ warning: '扣款帳戶餘額不足' }));
    render(<RepaymentModal liabilities={snap.liabilities} cash={snap.cash} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(radios('負債').queryByRole('radio', { checked: true })).toBeNull();
    await u.click(radios('負債').getByRole('radio', { name: '學貸' }));
    const loan = snap.liabilities.find((l) => l.id === DESIGN_IDS.loan)!;
    const suggested = loan.due?.suggested || loan.monthlyPayment;
    expect(screen.getByLabelText(/實付金額/)).toHaveValue(suggested.toLocaleString('en-US'));
    expect(checked('扣款帳戶')).toHaveAccessibleName('台新銀行');
    expect(await screen.findByText('扣款帳戶餘額不足')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '記錄' })).toBeDisabled();
  });
});

describe('RepaymentModal：編輯與外幣', () => {
  const editRow = () => {
    const r = designData.repayments!.repayments.find((x) => x.liabilityId === DESIGN_IDS.loan && x.interest > 0)!;
    return { ...r, amount: 1500 };
  };

  it('編輯不改任何東西：沿用原紀錄的利息（不當成 0 送出，不會多減負債）', async () => {
    const u = user();
    const row = editRow();
    const preview = vi.spyOn(api, 'previewRepayment').mockResolvedValue({
      date: row.date, liabilityId: row.liabilityId, liabilityName: '學貸', cashId: row.cashId, cashInstitution: '台新銀行',
      currency: 'TWD', amount: 1500, interest: row.interest, principal: 1500 - row.interest, balanceBefore: 10_500,
      balanceAfter: 10_500, cashBefore: 268_400, cashAfter: 268_400, warning: '', note: '',
    });
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<RepaymentModal liabilities={snap.liabilities} cash={snap.cash} editing={row} onClose={vi.fn()} onSave={onSave} />);
    await waitFor(() =>
      expect(preview).toHaveBeenLastCalledWith(expect.objectContaining({ amount: 1500, interest: row.interest }), expect.any(AbortSignal)),
    );
    expect(await screen.findByText('其中利息（沿用原紀錄，只有本金減負債）')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: '儲存修改' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ amount: 1500, interest: row.interest }));
  });

  it('實付改得比利息還小：利息跟著夾到實付（後端的不變條件）', async () => {
    const u = user();
    const row = editRow();
    vi.spyOn(api, 'previewRepayment').mockResolvedValue(pv());
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<RepaymentModal liabilities={snap.liabilities} cash={snap.cash} editing={row} onClose={vi.fn()} onSave={onSave} />);
    const input = screen.getByLabelText(/實付金額/);
    await u.clear(input);
    await u.type(input, '10');
    await u.click(screen.getByRole('button', { name: '儲存修改' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ amount: 10, interest: Math.min(row.interest, 10) }));
  });

  it('新增：本期餘額的提示金額跟幣別之間有空格（「28,457 TWD，可再改」）', () => {
    vi.spyOn(api, 'previewRepayment').mockResolvedValue(pv());
    render(
      <RepaymentModal
        liabilities={snap.liabilities}
        cash={snap.cash}
        preset={{ liabilityId: DESIGN_IDS.card, amount: 28457 }}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />,
    );
    expect(screen.getByText(/已帶入本期餘額/)).toHaveTextContent('已帶入本期餘額 28,457 TWD，可再改。');
  });

  it('外幣負債：餘額留兩位小數，不四捨五入成整數', () => {
    vi.spyOn(api, 'previewRepayment').mockResolvedValue(pv({ currency: 'USD' }));
    const usd = { ...snap.liabilities[0]!, id: 'lia-usd', kind: 'card' as const, currency: 'USD', balance: 12.34, cashId: '' };
    render(
      <RepaymentModal liabilities={[usd]} cash={snap.cash} preset={{ liabilityId: 'lia-usd', amount: 12.34 }} onClose={vi.fn()} onSave={vi.fn()} />,
    );
    expect(screen.getByText(/目前餘額/)).toHaveTextContent('目前餘額 12.34 USD');
    expect(screen.getByText(/已帶入本期餘額/)).toHaveTextContent('已帶入本期餘額 12.34 USD，可再改。');
  });

  function pv(over: Partial<RepaymentPreview> = {}): RepaymentPreview {
    return {
      date: '2026-09-22', liabilityId: DESIGN_IDS.card, liabilityName: '信用卡', cashId: '', cashInstitution: '',
      currency: 'TWD', amount: 28457, interest: 0, principal: 28457, balanceBefore: 28457, balanceAfter: 0,
      cashBefore: 0, cashAfter: 0, warning: '', note: '', ...over,
    };
  }
});

describe('股息：新增待領 / 領取', () => {
  it('新增待領：股票下拉（清單長）、金額、彙總塊；送出 stockId / amount / note', async () => {
    const u = user();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<DividendRewardModal stocks={snap.stocks} presetStockId={DESIGN_IDS.stock['2412']} onClose={vi.fn()} onSave={onSave} />);
    expect(screen.getByLabelText('股票')).toHaveValue(DESIGN_IDS.stock['2412']);
    await u.type(screen.getByLabelText('金額（TWD）'), '4000');
    expect(screen.getByText('將加入待領').closest('.fm-summary')).toHaveTextContent('NT$4,000');
    await u.click(screen.getByRole('button', { name: /更多/ }));
    await u.type(screen.getByLabelText('備註'), '每股 4 元');
    await u.click(screen.getByRole('button', { name: '加入待領' }));
    expect(onSave).toHaveBeenCalledWith({ stockId: DESIGN_IDS.stock['2412'], amount: 4000, note: '每股 4 元' });
  });

  it('領取：只列台幣帳戶（chips）、預設第一個、餘額前後在彙總塊', async () => {
    const u = user();
    const onClaim = vi.fn().mockResolvedValue(undefined);
    const reward = designData.dividendRewards!.rewards[0]!;
    const cash: CashRow[] = [
      ...snap.cash,
      { id: 'usd', institution: '美元戶', currency: 'USD', amount: 10, rate: 32, twdValue: 320, note: '' },
    ];
    render(<DividendClaimModal reward={reward} cash={cash} onClose={vi.fn()} onClaim={onClaim} />);
    expect(radios('入帳現金帳戶').getAllByRole('radio')).toHaveLength(snap.cash.length);
    expect(checked('入帳現金帳戶')).toHaveAccessibleName(snap.cash[0]!.institution);
    await u.click(radios('入帳現金帳戶').getByRole('radio', { name: '國泰世華' }));
    expect(screen.getByText('入帳金額').closest('.fm-summary')).toHaveTextContent(
      `NT$142,000 → NT$${(142_000 + reward.amount).toLocaleString('en-US')}`,
    );
    await u.click(screen.getByRole('button', { name: '領取' }));
    expect(onClaim).toHaveBeenCalledWith(DESIGN_IDS.cash.cathay);
  });
});

describe('固定收支：確認收到 / 確認支付', () => {
  it('確認收到：預期金額帶入並補千分位；送出 receivedDate / amount / note', async () => {
    const u = user();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const rule = designData.incomes!.rules[0]!;
    render(<IncomeReceiveModal rule={rule} period="2026-09" onClose={vi.fn()} onSave={onSave} />);
    // 確認收到只寫流水、不動現金 —— 這句話要在視窗上講出來（舊收入頁的說明搬到這裡）
    expect(screen.getByRole('dialog', { name: '確認 2026-09 收入' })).toHaveAccessibleDescription(/不會增加現金/);
    expect(screen.getByLabelText('實際金額')).toHaveValue('68,000');
    await u.click(screen.getByRole('button', { name: /更多/ }));
    await u.type(screen.getByLabelText('備註'), '含加班費');
    await u.click(screen.getByRole('button', { name: '確認收到' }));
    expect(onSave).toHaveBeenCalledWith({ receivedDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), amount: 68000, note: '含加班費' });
  });

  it('確認支付：收款對象帶規則的；金額 0 擋下', async () => {
    const u = user();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const rule = designData.recurringExpenses!.rules.find((r) => r.name === '房租')!;
    render(<ExpensePayModal rule={rule} period="2026-09" onClose={vi.fn()} onSave={onSave} />);
    expect(screen.getByRole('dialog', { name: '確認 2026-09 支出' })).toHaveAccessibleDescription(/不會扣除現金/);
    expect(screen.getByLabelText('收款對象')).toHaveValue(rule.merchant);
    await u.clear(screen.getByLabelText('實際金額'));
    await u.click(screen.getByRole('button', { name: '確認支付' }));
    expect(screen.getByRole('alert')).toHaveTextContent('實際支出金額必須大於 0');
    await u.type(screen.getByLabelText('實際金額'), '18000');
    await u.click(screen.getByRole('button', { name: '確認支付' }));
    expect(onSave).toHaveBeenCalledWith({
      paidDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      amount: 18000,
      merchant: rule.merchant,
      note: '',
    });
  });
});

describe('SyncModal（安全語意不變）', () => {
  const plan: SyncPlan = {
    ok: true,
    provider: 'sinopac',
    providerLabel: '永豐',
    items: [
      { symbol: '2330', name: '台積電', action: 'update', local: { shares: 500, avgCost: 1150 }, broker: { shares: 600, avgCost: 1160 }, otherShares: 0, untaggedShares: 0, dividends: 3500 },
      { symbol: '2882', name: '國泰金', action: 'untagged', local: { shares: 2000, avgCost: 60 }, broker: { shares: 2000, avgCost: 60 }, otherShares: 0, untaggedShares: 2000, dividends: null },
      { symbol: '3008', name: '大立光', action: 'local-only', local: { shares: 20, avgCost: 2500 }, broker: null, otherShares: 0, untaggedShares: 0, dividends: null, removesStock: true, stockDividends: 0 },
    ],
    counts: {},
    actionable: ['2330'],
    recommended: ['2330'],
    removable: ['3008'],
    needsTagging: ['2882'],
  };

  it('未標記沒有勾選框；移除走獨立的 removeSymbols，先確認', async () => {
    const u = user();
    vi.spyOn(api, 'syncPlan').mockResolvedValue(plan);
    const apply = vi.spyOn(api, 'syncApply').mockResolvedValue({ ...snap, syncResult: undefined });
    render(<SyncModal connection={snap.connection} onClose={vi.fn()} onApplied={vi.fn()} />);

    expect(await screen.findByRole('checkbox', { name: '同步 台積電' })).not.toBeChecked();
    expect(screen.queryByRole('checkbox', { name: /國泰金/ })).toBeNull();
    const remove = screen.getByRole('checkbox', { name: '移除 大立光' });
    expect(remove).not.toBeChecked();
    expect(checked('同步來源')).toHaveAccessibleName('永豐');
    await u.click(screen.getByRole('checkbox', { name: '同步 台積電' }));

    await u.click(remove);
    await u.click(screen.getByRole('checkbox', { name: /一併匯入券商的除息金額/ }));
    await u.click(screen.getByRole('button', { name: '套用 2 檔' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('大立光（3008）');
    expect(apply).not.toHaveBeenCalled();
    await u.click(within(confirm).getByRole('button', { name: '確定移除' }));
    await waitFor(() => expect(apply).toHaveBeenCalledWith('sinopac', ['2330'], true, ['3008']));
  });

  it('套用後重新比對的那幾秒：確認框還是講原本要移除的那幾檔（不會變成「移除 0 檔的 部位」）', async () => {
    const u = user();
    const planCall = vi.spyOn(api, 'syncPlan').mockResolvedValueOnce(plan).mockImplementation(() => new Promise(() => {}));
    vi.spyOn(api, 'syncApply').mockResolvedValue({ ...snap, syncResult: undefined });
    render(<SyncModal connection={snap.connection} onClose={vi.fn()} onApplied={vi.fn()} />);
    await u.click(await screen.findByRole('checkbox', { name: '同步 台積電' }));
    await u.click(await screen.findByRole('checkbox', { name: '移除 大立光' }));
    await u.click(screen.getByRole('button', { name: '套用 2 檔' }));
    const confirm = await screen.findByRole('alertdialog', { name: '移除 1 檔的 永豐部位' });
    await u.click(within(confirm).getByRole('button', { name: '確定移除' }));
    await waitFor(() => expect(planCall).toHaveBeenCalledTimes(2));
    const during = screen.getByRole('alertdialog');
    expect(during).toHaveAccessibleName('移除 1 檔的 永豐部位');
    expect(during).toHaveTextContent('大立光（3008）');
    expect(screen.getByText(/只替換 永豐 的批次/)).toBeInTheDocument();
  });

  it('遠端：已無部位的那一列沒有勾選框（遠端不能移除）', async () => {
    vi.mocked(remoteSyncPlan).mockResolvedValue(plan);
    render(<SyncModal connection={snap.connection} remote onSourceChange={vi.fn()} onClose={vi.fn()} onApplied={vi.fn()} />);
    expect(await screen.findByRole('checkbox', { name: '同步 台積電' })).not.toBeChecked();
    expect(screen.queryByRole('checkbox', { name: /大立光/ })).toBeNull();
    expect(screen.getByText(/遠端不能移除持倉/)).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: '幣安現貨' })).toBeNull();
  });

  describe('富邦', () => {
    const fubonPlan: SyncPlan = {
      ok: true,
      provider: 'fubon',
      providerLabel: '富邦',
      items: [
        { symbol: '2330', name: '台積電', action: 'add', local: null, broker: { shares: 3030, avgCost: 519.8 }, otherShares: 0, untaggedShares: 0, dividends: null },
      ],
      counts: {},
      actionable: ['2330'],
      recommended: ['2330'],
      removable: [],
      needsTagging: [],
      unmapped: [
        { symbol: '2603', orderType: 'Short', shares: 1000, reason: '融券／借券部位不同步' },
        { symbol: '2884', orderType: 'Stock', shares: 1000, reason: '缺成本' },
      ],
    };

    it('查富邦、套用時帶 fubon；沒有股利資料就不給匯入股利', async () => {
      const u = user();
      const planCall = vi.spyOn(api, 'syncPlan').mockResolvedValue(fubonPlan);
      const apply = vi.spyOn(api, 'syncApply').mockResolvedValue({ ...snap, syncResult: undefined });
      render(<SyncModal provider="fubon" connection={snap.connection} onClose={vi.fn()} onApplied={vi.fn()} />);

      await u.click(await screen.findByRole('checkbox', { name: '同步 台積電' }));
      expect(planCall).toHaveBeenCalledWith('fubon');
      expect(checked('同步來源')).toHaveAccessibleName('富邦');
      expect(screen.getByText(/只替換 富邦 的批次/)).toBeInTheDocument();
      expect(screen.getByText(/2603（融券／借券部位不同步）、2884（缺成本）/)).toBeInTheDocument();
      expect(screen.queryByRole('checkbox', { name: /一併匯入券商的除息金額/ })).toBeNull();
      await u.click(screen.getByRole('button', { name: '套用 1 檔' }));
      await waitFor(() => expect(apply).toHaveBeenCalledWith('fubon', ['2330'], false, []));
    });

    it('富邦回 0 筆、本地還有富邦部位：警告，移除仍不預設勾選', async () => {
      vi.spyOn(api, 'syncPlan').mockResolvedValue({
        ...fubonPlan,
        items: [
          { symbol: '3008', name: '大立光', action: 'local-only', local: { shares: 20, avgCost: 2500 }, broker: null, otherShares: 0, untaggedShares: 0, dividends: null, removesStock: true, stockDividends: 0 },
        ],
        actionable: [],
        recommended: [],
        removable: ['3008'],
        unmapped: [],
        brokerEmpty: true,
      });
      render(<SyncModal provider="fubon" connection={snap.connection} onClose={vi.fn()} onApplied={vi.fn()} />);
      expect(await screen.findByRole('checkbox', { name: '移除 大立光' })).not.toBeChecked();
      expect(screen.getByText(/富邦回傳 0 筆庫存/)).toBeInTheDocument();
    });

    it('遠端可以在永豐、富邦之間切換，但不列幣安', async () => {
      const u = user();
      const onSourceChange = vi.fn();
      vi.mocked(remoteSyncPlan).mockResolvedValue(plan);
      render(<SyncModal connection={snap.connection} remote onSourceChange={onSourceChange} onClose={vi.fn()} onApplied={vi.fn()} />);
      await screen.findByRole('checkbox', { name: '同步 台積電' });
      await u.click(screen.getByRole('radio', { name: '富邦' }));
      expect(onSourceChange).toHaveBeenCalledWith('fubon');
      expect(screen.queryByRole('radio', { name: '幣安現貨' })).toBeNull();
    });
  });
});
