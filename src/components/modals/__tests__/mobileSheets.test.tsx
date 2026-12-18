import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../../api';
import { mockViewport } from '../../../test/viewport';
import type { CashRow, CardTransaction, Liability, StockRow } from '../../../types';
import CardTransactionsModal from '../../CardTransactionsModal';
import CashModal from '../../CashModal';
import FxModal from '../../FxModal';
import Modal from '../../Modal';
import StockModal from '../../StockModal';
import { SummaryBlock } from '../../form';
import { StageAmount, fitOneLine, fxSentence, groupAmount, plainAmount, rateOf } from '../mobile';

beforeEach(() => mockViewport('mobile'));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  mockViewport('desktop');
});

describe('手機彈出的純函式', () => {
  it('千分位連負數一起，負號寫成「−」；送出去的仍是 -', () => {
    expect(groupAmount('-12345678')).toBe('−12,345,678');
    expect(groupAmount('1234567.89')).toBe('1,234,567.89');
    expect(groupAmount('-')).toBe('−');
    expect(Number(plainAmount(groupAmount('-1234')).replace(/,/g, ''))).toBe(-1234);
  });

  it('沒有匯率是 null，不是 1', () => {
    expect(rateOf({ USD: 30.6 }, 'USD')).toBe(30.6);
    expect(rateOf({ USD: 30.6 }, 'TWD')).toBe(1);
    expect(rateOf({ USD: 30.6 }, 'EUR')).toBeNull();
    expect(rateOf({ EUR: 0 }, 'EUR')).toBeNull();
  });

  it('成交匯率永遠寫大於 1 的那個方向', () => {
    expect(fxSentence('JPY', 'USD', 0.006806141)).toBe('1 USD = 146.926 JPY');
    expect(fxSentence('TWD', 'USD', 1 / 30.615)).toBe('1 USD = 30.615 TWD');
    expect(fxSentence('USD', 'TWD', 30.615)).toBe('1 USD = 30.615 TWD');
    expect(fxSentence('USD', 'TWD', 0)).toBe('—');
  });

  it('常用對象只留一列放得下的，照原本的順序', () => {
    const names = ['全聯福利中心', '巷口咖啡', '中油', '社區藥局'];
    expect(fitOneLine(names, 326)).toEqual(['全聯福利中心', '巷口咖啡', '中油']);
    expect(fitOneLine(names, 10)).toEqual([]);
  });
});

describe('金額舞台', () => {
  function Stage({ initial, currency }: { initial: string; currency: string }) {
    const [text, setText] = useState(initial);
    return (
      <>
        <StageAmount label="餘額" amount={text} onAmount={setText} currency={currency} onCurrency={vi.fn()} currencies={['TWD', 'USD']} />
        <output>{text}</output>
      </>
    );
  }

  it('邊打邊補千分位；在中間改一個數字，游標留在原地', async () => {
    const user = userEvent.setup();
    render(<Stage initial="" currency="TWD" />);
    const input = screen.getByLabelText<HTMLInputElement>('餘額');
    await user.type(input, '1234567');
    expect(input).toHaveValue('1,234,567');
    fireEvent.change(input, { target: { value: '19,234,567', selectionStart: 2, selectionEnd: 2 } });
    expect(input).toHaveValue('19,234,567');
    expect(input.selectionStart).toBe(2);
  });

  it('清單外的幣別列得出來，不會退回 TWD；負餘額有千分位', () => {
    render(<Stage initial="-12345678" currency="SGD" />);
    expect(screen.getByLabelText('幣別')).toHaveValue('SGD');
    expect(screen.getByLabelText('餘額')).toHaveValue('−12,345,678');
    expect(screen.getByRole('status')).toHaveTextContent('-12345678');
  });
});

describe('彙總塊（手機）', () => {
  it('還沒填時標成 idle；試算中、有附加列或有警告時不是', () => {
    const { container, rerender } = render(<SummaryBlock label="預估實付" value="—" detail="填好後試算" />);
    const block = () => container.querySelector('.fm-summary')!;
    expect(block()).toHaveAttribute('data-idle');
    rerender(<SummaryBlock label="預估實付" value="—" live />);
    expect(block()).not.toHaveAttribute('data-idle');
    rerender(<SummaryBlock label="預估實付" value="NT$1" />);
    expect(block()).not.toHaveAttribute('data-idle');
  });

  it('存不了的原因跟合計同一截；桌機接在附加列最後', () => {
    const { container, unmount } = render(
      <SummaryBlock label="預估實付" value="NT$1" alert="餘額不足">
        <p>手續費</p>
      </SummaryBlock>,
    );
    expect(container.querySelector('.fm-summary-main')).toContainElement(screen.getByRole('alert'));
    unmount();
    mockViewport('desktop');
    const desk = render(
      <SummaryBlock label="預估實付" value="NT$1" alert="餘額不足">
        <p>手續費</p>
      </SummaryBlock>,
    );
    expect(desk.container.querySelector('.fm-summary-extra')!.lastElementChild).toBe(screen.getByRole('alert'));
  });
});

describe('誤觸不會丟掉填到一半的內容', () => {
  const overlay = () => document.querySelector('.overlay')!;
  const tap = () => {
    fireEvent.pointerDown(overlay(), { button: 0, pointerType: 'mouse' });
    fireEvent.pointerUp(overlay(), { button: 0, pointerType: 'mouse' });
    fireEvent.click(overlay());
  };
  const shell = (props: { dirty?: boolean; busy?: boolean }, onClose = vi.fn()) => {
    render(
      <Modal title="記一筆" footer={<button type="button">儲存</button>} onClose={onClose} {...props}>
        <input aria-label="項目" />
      </Modal>,
    );
    return onClose;
  };
  const settle = () => new Promise((r) => setTimeout(r, 20));

  it('有改過：點遮罩不關，操作列問要不要捨棄；繼續填寫就回來', async () => {
    const onClose = shell({ dirty: true });
    await settle();
    tap();
    fireEvent.click(await screen.findByRole('button', { name: '繼續填寫' }));
    expect(screen.getByRole('button', { name: '儲存' })).toBeInTheDocument();
    tap();
    fireEvent.click(await screen.findByRole('button', { name: '捨棄' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('沒改過：點遮罩直接關；桌機就算改過也直接關', async () => {
    const first = shell({});
    await settle();
    tap();
    await waitFor(() => expect(first).toHaveBeenCalledTimes(1));
    cleanup();
    mockViewport('desktop');
    const second = shell({ dirty: true });
    await settle();
    tap();
    await waitFor(() => expect(second).toHaveBeenCalledTimes(1));
  });

  it('送出中：×、遮罩、Esc 都不關', async () => {
    const onClose = shell({ busy: true });
    await settle();
    expect(screen.getByRole('button', { name: '關閉' })).toBeDisabled();
    tap();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await settle();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});

const usd: CashRow = { id: 'usd', institution: '玉山外幣', currency: 'USD', amount: 5000, rate: 30.6, twdValue: 153_000, note: '' };
const sgd: CashRow = { id: 'sgd', institution: '星展', currency: 'SGD', amount: 800, rate: 1, twdValue: 800, note: '' };
const twd: CashRow = { id: 'twd', institution: '台新', currency: 'TWD', amount: 268_400, rate: 1, twdValue: 268_400, note: '' };

describe('匯率沒讀到時不編數字', () => {
  it('帳戶：約合台幣寫「—」，講沒有匯率', () => {
    render(<CashModal row={sgd} rates={{ TWD: 1, USD: 30.6 }} onClose={vi.fn()} onSave={vi.fn()} />);
    const block = screen.getByText('約合台幣').closest('.fm-summary')!;
    expect(block).toHaveTextContent('目前沒有 SGD 匯率');
    expect(block).not.toHaveTextContent('NT$');
  });

  it('換匯：缺匯率沒有「粗估」；有匯率時照轉入幣別取位', async () => {
    const user = userEvent.setup();
    render(<FxModal cash={[usd, sgd, twd]} rates={{ TWD: 1, USD: 30.615 }} onClose={vi.fn()} onSave={vi.fn()} />);
    const pick = (group: string, name: string) => user.click(within(screen.getByRole('radiogroup', { name: group })).getByRole('radio', { name }));
    await pick('轉出帳戶', '玉山外幣 USD');
    await pick('轉入帳戶', '星展 SGD');
    expect(screen.queryByRole('button', { name: /粗估/ })).toBeNull();
    expect(screen.getByText('目前沒有 SGD 匯率，請填實際成交金額')).toBeInTheDocument();
    await pick('轉入帳戶', '台新 TWD');
    await user.type(screen.getByLabelText(/轉出金額/), '1234.56');
    await user.click(screen.getByRole('button', { name: /粗估/ }));
    expect(screen.getByLabelText(/轉入金額/)).toHaveValue('37,796');
  });
});

describe('編輯持股：移除一批', () => {
  const row = {
    id: 's', symbol: '2330', name: '台積電', market: 'TSE', dividends: 0,
    lots: [
      { id: 'a', shares: 400, cost: 1062.5, broker: '' },
      { id: 'b', shares: 100, cost: 1150, broker: 'sinopac' },
    ],
  } as unknown as StockRow;

  it('原位留一列可以復原，焦點在「復原」；加一批後直接可以打股數', async () => {
    const user = userEvent.setup();
    render(<StockModal row={row} onClose={vi.fn()} onSave={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: '移除第 1 批' }));
    expect(screen.getByLabelText('第 1 批 股數')).toHaveValue('100');
    const undo = screen.getByRole('button', { name: '復原' });
    expect(undo).toHaveFocus();
    await user.click(undo);
    expect(screen.getByLabelText('第 1 批 股數')).toHaveValue('400');
    expect(screen.getByLabelText('第 2 批 股數')).toHaveValue('100');
    await user.click(screen.getByRole('button', { name: '＋ 加一批' }));
    expect(screen.getByLabelText('第 3 批 股數')).toHaveFocus();
  });
});

describe('刷卡明細', () => {
  const liability = { id: 'lia-1', kind: 'card', institution: '玉山銀行信用卡', currency: 'TWD', balance: 100 } as Liability;
  const tx = (id: string, over: Partial<CardTransaction> = {}): CardTransaction => ({
    id, date: '2026-01-05', time: null, postingDate: null, merchant: `店${id}`, amount: 100, currency: 'TWD',
    foreignAmount: null, foreignCurrency: null, card: '1204', status: 'posted', ...over,
  });
  const base = { ok: true, linked: true, source: 'esun' as const, label: '玉山', supported: true, fetchedAt: 1, categories: ['其他'] };

  it('整列都能點；匯入到一半失敗：沒寫進去的留著勾，原因在操作列', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'cardTransactions').mockResolvedValue({ ...base, partial: false, items: [tx('a'), tx('b')] });
    vi.spyOn(api, 'importCardTransactions').mockResolvedValue({
      ok: false, imported: 1, skipped: 0, remaining: 1, error: '磁碟已滿', fetchedAt: 1, partial: false, items: [tx('a', { imported: true }), tx('b')],
    });
    render(<CardTransactionsModal liability={liability} onClose={vi.fn()} onOpenCashSync={vi.fn()} />);
    await user.click(await screen.findByText('店a'));
    await user.click(screen.getByText('店b'));
    await user.click(screen.getByRole('button', { name: '匯入 2 筆到收支' }));
    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('磁碟已滿');
    expect(notice.closest('.modal-actions')).not.toBeNull();
    expect(screen.getByRole('button', { name: '匯入 1 筆到收支' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '匯入 01/05 店b' })).toBeChecked();
  });

  it('未入帳那段沒抓到時寫「—」，不是 NT$0；月份小計講明不含外幣', async () => {
    vi.spyOn(api, 'cardTransactions').mockResolvedValue({ ...base, partial: true, items: [tx('a'), tx('b', { currency: 'USD', amount: 19.99 })] });
    render(<CardTransactionsModal liability={liability} onClose={vi.fn()} onOpenCashSync={vi.fn()} />);
    await screen.findByText('店a');
    expect(screen.getByText('這次沒抓到').closest('dd')).toHaveTextContent('—');
    expect(screen.getByText(/2 筆 · 不含外幣/)).toBeInTheDocument();
  });
});

