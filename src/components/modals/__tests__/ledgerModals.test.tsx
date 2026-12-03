/**
 * 2026-12 改版：負債與收支類彈窗的版面規則 —— 次要欄位收進「更多」、會動到金額的表單
 * 在操作列上方先講結果、錯誤講怎麼修。送出的 payload 在 restyledModals.test.tsx 驗。
 */
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../../api';
import { designData, DESIGN_IDS } from '../../../../e2e/fixtures/design-data';
import type { Liability, RepaymentPreview } from '../../../types';
import ExpensePayModal from '../../ExpensePayModal';
import IncomeReceiveModal from '../../IncomeReceiveModal';
import LiabilityModal from '../../LiabilityModal';
import RecurringIncomeModal from '../../RecurringIncomeModal';
import RepaymentModal from '../../RepaymentModal';

const snap = designData.snapshot;
const user = () => userEvent.setup();
const summary = (label: string) => screen.getByText(label).closest('.fm-summary') as HTMLElement;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('LiabilityModal', () => {
  const card = snap.liabilities.find((l) => l.id === DESIGN_IDS.card)!;

  it('信用卡：剩餘期數／年利率／月付收在「更多」；貸款：直接攤開', async () => {
    const u = user();
    const bare: Liability = { ...card, rate: 0, monthlyPayment: 0, termMonths: 0, note: '' };
    render(<LiabilityModal row={bare} liabilities={snap.liabilities} cash={snap.cash} rates={snap.fx.rates} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(screen.getByLabelText('年利率 %')).not.toBeVisible();
    expect(screen.getByRole('button', { name: /更多/ })).toHaveTextContent('利率與月付 · 備註');

    await u.click(within(screen.getByRole('radiogroup', { name: '種類' })).getByRole('radio', { name: '貸款' }));
    expect(screen.getByLabelText('年利率 %')).toBeVisible();
    expect(screen.getByRole('button', { name: /更多/ })).not.toHaveTextContent('利率與月付');
  });

  it('貸款填了金額、期數、年利率：彙總塊講每月還款與預估總利息', async () => {
    const u = user();
    render(<LiabilityModal row={null} liabilities={snap.liabilities} cash={snap.cash} rates={snap.fx.rates} onClose={vi.fn()} onSave={vi.fn()} />);
    await u.click(within(screen.getByRole('radiogroup', { name: '種類' })).getByRole('radio', { name: '貸款' }));
    await u.type(screen.getByLabelText('剩餘本金'), '120000');
    await u.type(screen.getByLabelText('剩餘期數（月）'), '12');
    await u.type(screen.getByLabelText('年利率 %'), '0');
    expect(summary('每月還款')).toHaveTextContent('10,000');
    expect(summary('每月還款')).toHaveTextContent('共 12 期');
    // 零利率沒有利息列
    expect(screen.queryByText('預估總利息')).toBeNull();

    await u.clear(screen.getByLabelText('年利率 %'));
    await u.type(screen.getByLabelText('年利率 %'), '6');
    expect(summary('每月還款')).toHaveTextContent('預估總利息');
  });

  it('剩餘期數超出範圍：信用卡的「更多」自己打開，錯誤講怎麼修', async () => {
    const u = user();
    const bare: Liability = { ...card, rate: 0, monthlyPayment: 0, termMonths: 0, note: '' };
    const onSave = vi.fn();
    render(<LiabilityModal row={bare} liabilities={snap.liabilities} cash={snap.cash} rates={snap.fx.rates} onClose={vi.fn()} onSave={onSave} />);
    await u.click(screen.getByRole('button', { name: /更多/ }));
    await u.type(screen.getByLabelText('剩餘期數（月）'), '999');
    await u.click(screen.getByRole('button', { name: /更多/ }));
    await u.click(screen.getByRole('button', { name: '儲存' }));
    expect(screen.getByLabelText('剩餘期數（月）')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('剩餘期數要在 1–600 個月之間');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('沒填名稱：錯誤落在名稱欄、舉例怎麼寫', async () => {
    const u = user();
    render(<LiabilityModal row={null} liabilities={snap.liabilities} cash={snap.cash} rates={snap.fx.rates} onClose={vi.fn()} onSave={vi.fn()} />);
    await u.click(screen.getByRole('button', { name: '儲存' }));
    expect(screen.getByLabelText('名稱')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('例如「國泰 CUBE 卡」');
  });
});

describe('RepaymentModal', () => {
  it('編輯有利息的舊紀錄：彙總塊拆成本金與利息', async () => {
    const row = { ...designData.repayments!.repayments.find((x) => x.liabilityId === DESIGN_IDS.loan && x.interest > 0)!, amount: 1500 };
    const preview: RepaymentPreview = {
      date: row.date, liabilityId: row.liabilityId, liabilityName: '學貸', cashId: row.cashId, cashInstitution: '台新銀行',
      currency: 'TWD', amount: 1500, interest: row.interest, principal: 1500 - row.interest, balanceBefore: 10_500,
      balanceAfter: 10_500 - (1500 - row.interest), cashBefore: 268_400, cashAfter: 266_900, warning: '', note: '',
    };
    vi.spyOn(api, 'previewRepayment').mockResolvedValue(preview);
    render(<RepaymentModal liabilities={snap.liabilities} cash={snap.cash} editing={row} onClose={vi.fn()} onSave={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('本金（減負債）')).toBeInTheDocument());
    const block = summary('還款後負債餘額');
    expect(block).toHaveTextContent(`目前 10,500，這次減少 ${(1500 - row.interest).toLocaleString('en-US')}`);
    expect(block).toHaveTextContent('其中利息（沿用原紀錄，只有本金減負債）');
  });

  it('沒選負債就記錄：錯誤講要點哪裡', async () => {
    const u = user();
    vi.spyOn(api, 'previewRepayment');
    render(<RepaymentModal liabilities={snap.liabilities} cash={snap.cash} onClose={vi.fn()} onSave={vi.fn()} />);
    await u.click(screen.getByRole('button', { name: '記錄' }));
    expect(screen.getByRole('alert')).toHaveTextContent('還沒選負債');
  });
});

describe('確認支付／收到：彙總塊', () => {
  it('支付：跟每月預期比多少；收款對象收進「更多」但摘要看得到', async () => {
    const u = user();
    const rule = designData.recurringExpenses!.rules.find((r) => r.name === '房租')!;
    render(<ExpensePayModal rule={rule} period="2026-09" onClose={vi.fn()} onSave={vi.fn()} />);
    expect(summary('記入本期支出')).toHaveTextContent('跟每月預期一樣');
    expect(summary('記入本期支出')).toHaveTextContent('現金帳戶餘額不變');
    expect(screen.getByRole('button', { name: /更多/ })).toHaveTextContent(`收款對象 ${rule.merchant}`);

    await u.clear(screen.getByLabelText('實際金額'));
    await u.type(screen.getByLabelText('實際金額'), String(rule.expectedAmount + 500));
    expect(summary('記入本期支出')).toHaveTextContent(`多 500`);
  });

  it('收到：金額清空時彙總塊是破折號，送出的錯誤落在金額欄', async () => {
    const u = user();
    const onSave = vi.fn();
    const rule = designData.incomes!.rules[0]!;
    render(<IncomeReceiveModal rule={rule} period="2026-09" onClose={vi.fn()} onSave={onSave} />);
    await u.clear(screen.getByLabelText('實際金額'));
    expect(summary('記入本期收入')).toHaveTextContent('—');
    await u.click(screen.getByRole('button', { name: '確認收到' }));
    expect(screen.getByLabelText('實際金額')).toHaveAttribute('aria-invalid', 'true');
    expect(onSave).not.toHaveBeenCalled();
  });
});

describe('固定收支規則：執行期間的錯誤', () => {
  it('結束早於開始：錯誤畫在期間下面、講怎麼修，不送出', async () => {
    const u = user();
    const onSave = vi.fn();
    const rule = { ...designData.incomes!.rules[0]!, startMonth: '2026-07', endMonth: '2027-06' };
    render(<RecurringIncomeModal row={rule} categories={designData.incomes!.categories} onClose={vi.fn()} onSave={onSave} />);
    await u.selectOptions(screen.getByLabelText('結束月份年份'), '2025');
    await u.click(screen.getByRole('button', { name: '儲存' }));
    expect(screen.getByRole('alert')).toHaveTextContent('把結束月份往後調，或勾「無期限」');
    expect(screen.getByLabelText('結束月份年份')).toHaveAttribute('aria-invalid', 'true');
    expect(onSave).not.toHaveBeenCalled();

    await u.click(screen.getByRole('checkbox', { name: '無期限' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
