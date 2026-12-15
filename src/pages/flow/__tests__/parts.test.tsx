import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CategoryBars from '../../../components/wb/CategoryBars';
import type { ExpensesResponse } from '../../../types';
import { designData } from '../../../../e2e/fixtures/design-data';
import {
  archiveRule,
  canDelete,
  deleteFlowRow,
  editTarget,
  fixedRowTarget,
  ledgerMenu,
  mobileFlowMenu,
  ruleItems,
  switchTitle,
} from '../actions';
import CategoriesModal from '../parts/CategoriesModal';
import { categoryItems, ledgerCategoryColor } from '../parts/categories';
import { fixedData, ruleDetail } from '../parts/fixed';
import { resetFlowMonth, setFlowMonth, useFlowMonth } from '../../../state/flowMonth';
import { pendingText } from '../../../hooks/ledgerStatus';
import { NOW, designFlow, designLedgers, ledger } from './fixtures';
import type { FixedRow } from '../../../selectors/recurring';

const api = vi.hoisted(() => ({
  createExpenseCategory: vi.fn().mockResolvedValue({ categories: [] }),
  deleteExpenseCategory: vi.fn().mockResolvedValue({ categories: [] }),
  deleteExpenseOccurrence: vi.fn().mockResolvedValue({ ok: true }),
  deleteExpense: vi.fn().mockResolvedValue({ ok: true }),
  archiveRecurringExpense: vi.fn().mockResolvedValue({ rule: {} }),
}));
vi.mock('../../../api', () => ({ api }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  act(() => resetFlowMonth());
});

it('流水沿用當月支出圖例，收入、略過與缺少圖例時用中性色', () => {
  const rows = designFlow();
  const items = categoryItems(rows, '2026-09');
  const row = rows.find((r) => r.kind === 'expense' && r.category === '餐飲')!;
  const color = items.find((item) => item.key === row.category)!.color;
  expect(ledgerCategoryColor(row, items)).toBe(color);
  expect(ledgerCategoryColor({ ...row, kind: 'income' }, items)).toBe('var(--ink-5)');
  expect(ledgerCategoryColor({ ...row, status: 'skipped' }, items)).toBe('var(--ink-5)');
  expect(ledgerCategoryColor(row, [])).toBe('var(--ink-5)');
});

describe('pendingText：還沒有資料時那一行字', () => {
  it('都沒錯 = 讀取中；有一本錯 = 讀取失敗（detail 帶出錯誤本身）', () => {
    expect(pendingText([{ error: '' }, { error: '' }])).toBe('讀取中…');
    expect(pendingText([{ error: '' }, { error: '讀不到還款' }])).toBe('讀取失敗，見上方訊息。');
    expect(pendingText([{ error: '讀不到還款' }], true)).toBe('讀取失敗：讀不到還款');
  });
});

describe('flowMonth：流水與分類共用的月份', () => {
  it('預設本月；換月之後每個訂閱者都看到；換回本月存回 null', () => {
    const a = renderHook(() => useFlowMonth());
    const b = renderHook(() => useFlowMonth());
    expect(a.result.current[0]).toBe('2026-09');
    act(() => a.result.current[2]('2026-07'));
    expect(b.result.current[0]).toBe('2026-07');
    act(() => b.result.current[2]('2026-09'));
    expect(a.result.current[0]).toBe('2026-09');
  });

  it('沒動過的人跨過月底會跟到新的一個月', () => {
    const { result, rerender } = renderHook(({ now }) => useFlowMonth(now), { initialProps: { now: NOW } });
    expect(result.current[0]).toBe('2026-09');
    rerender({ now: new Date('2026-10-01T09:00:00+08:00') });
    expect(result.current[0]).toBe('2026-10');
    act(() => setFlowMonth('2026-08', '2026-10'));
    rerender({ now: new Date('2026-11-01T09:00:00+08:00') });
    expect(result.current[0]).toBe('2026-08');
  });
});

describe('CategoryBars（收支可以點）', () => {
  const items = [
    { key: '居住', label: '居住', amount: 18_000, share: 0.436 },
    { key: '餐飲', label: '餐飲', amount: 6_100, share: 0.148 },
  ];

  it('沒給 onSelect：純顯示，不是按鈕（總覽用法不變）', () => {
    render(<CategoryBars items={items} />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.getByText('43.6%')).toBeInTheDocument();
  });

  it('給了 onSelect：每列是按鈕，選中的 aria-pressed，其他淡掉', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const { container } = render(<CategoryBars items={items} barHeight={7} gap={11} onSelect={onSelect} selected="餐飲" />);
    expect(screen.getByRole('button', { name: /餐飲/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /居住/ })).toHaveAttribute('aria-pressed', 'false');
    expect(container.querySelector('.wb-cats')).toHaveClass('fl-cats-picking');
    expect((container.querySelector('.track') as HTMLElement).style.height).toBe('7px');
    await user.click(screen.getByRole('button', { name: /居住/ }));
    expect(onSelect).toHaveBeenCalledWith('居住');
  });
});

describe('管理分類', () => {
  const setup = () => {
    const expenses = ledger<ExpensesResponse>(designData.expenses!);
    render(<CategoriesModal expenses={expenses} onClose={vi.fn()} />);
    return expenses;
  };

  it('列出分類；新增後重新載入並留一行提示', async () => {
    const user = userEvent.setup();
    const expenses = setup();
    expect(screen.getByRole('button', { name: '刪除分類 餐飲' })).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: '新增分類' }), '攝影器材{Enter}');
    await waitFor(() => expect(api.createExpenseCategory).toHaveBeenCalledWith('攝影器材'));
    await waitFor(() => expect(expenses.reload).toHaveBeenCalled());
    expect(expenses.setNotice).toHaveBeenCalledWith('已新增分類「攝影器材」。');
  });

  it('重複的名稱直接擋下', async () => {
    const user = userEvent.setup();
    setup();
    await user.type(screen.getByRole('textbox', { name: '新增分類' }), '餐飲');
    await user.click(screen.getByRole('button', { name: '新增' }));
    expect(screen.getByText('已經有「餐飲」這個分類。')).toBeInTheDocument();
    expect(api.createExpenseCategory).not.toHaveBeenCalled();
  });

  it('重複不分大小寫（後端也是這樣比）', async () => {
    const user = userEvent.setup();
    const expenses = ledger<ExpensesResponse>({ ...designData.expenses!, categories: ['Netflix'] });
    render(<CategoriesModal expenses={expenses} onClose={vi.fn()} />);
    await user.type(screen.getByRole('textbox', { name: '新增分類' }), 'netflix{Enter}');
    expect(screen.getByText('已經有「Netflix」這個分類。')).toBeInTheDocument();
    expect(api.createExpenseCategory).not.toHaveBeenCalled();
  });

  it('支出流水帳還沒讀到：數量「—」、講讀取中，不說「目前沒有分類」', () => {
    const expenses = ledger<ExpensesResponse>(null);
    render(<CategoriesModal expenses={expenses} onClose={vi.fn()} />);
    expect(screen.getByText('讀取中…')).toBeInTheDocument();
    expect(screen.queryByText(/目前沒有分類/)).toBeNull();
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('讀取失敗：講錯誤、給重試；新增先擋著（沒有清單就做不了重複檢查）', async () => {
    const user = userEvent.setup();
    const expenses = ledger<ExpensesResponse>(null, { error: 'boom' });
    render(<CategoriesModal expenses={expenses} onClose={vi.fn()} />);
    expect(screen.getByText(/讀取失敗：boom/)).toBeInTheDocument();
    expect(screen.queryByText(/目前沒有分類/)).toBeNull();
    await user.type(screen.getByRole('textbox', { name: '新增分類' }), '餐飲');
    expect(screen.getByRole('button', { name: '新增' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: '重試' }));
    expect(expenses.reload).toHaveBeenCalled();
    expect(api.createExpenseCategory).not.toHaveBeenCalled();
  });

  it('刪除就地確認：講出還有幾筆紀錄、那些紀錄不會變', async () => {
    const user = userEvent.setup();
    const expenses = setup();
    await user.click(screen.getByRole('button', { name: '刪除分類 餐飲' }));
    const alert = screen.getByRole('alert');
    const used = designData.expenses!.expenses.filter((e) => e.category === '餐飲').length;
    expect(alert).toHaveTextContent(`仍有 ${used} 筆紀錄使用這個分類，那些紀錄不會變更`);
    expect(api.deleteExpenseCategory).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '刪除' }));
    await waitFor(() => expect(api.deleteExpenseCategory).toHaveBeenCalledWith('餐飲'));
    await waitFor(() => expect(expenses.reload).toHaveBeenCalled());
  });
});

describe('actions', () => {
  const ctx = (canEdit = true) => ({
    canEdit,
    open: vi.fn(),
    ask: vi.fn(),
    handleConflict: vi.fn().mockResolvedValue(false),
  });
  const flow = designFlow();

  it('手機 ⋯：流水／固定／分類／現金流各自的入口；唯讀沒有', () => {
    const labels = (sub: string, c = ctx()) => mobileFlowMenu(c, sub).map((i) => i.label);
    expect(labels('ledger')).toEqual(['記一筆收支', '新增固定收入', '新增固定支出', '管理分類']);
    expect(labels('recurring')).toEqual(['新增固定收入', '新增固定支出', '記一筆收支']);
    expect(labels('categories')).toEqual(['管理分類', '記一筆收支']);
    expect(labels('cashflow')).toEqual(['記一筆收支', '管理分類']);
    expect(labels('ledger', ctx(false))).toEqual([]);
    expect(ledgerMenu(ctx(false))).toEqual([]);
    expect(ruleItems(ctx(false))).toEqual([]);
  });

  it('新增規則的兩個選項開各自的視窗', () => {
    const c = ctx();
    const [inc, exp] = ruleItems(c);
    inc!.onSelect();
    exp!.onSelect();
    expect(c.open.mock.calls).toEqual([[{ kind: 'incomeRule' }], [{ kind: 'expenseRule' }]]);
  });

  it('editTarget / canDelete：還款兩者都沒有', () => {
    const rep = flow.find((r) => r.kind === 'repayment')!;
    expect(editTarget(rep)).toBeNull();
    expect(canDelete(rep)).toBe(false);
    const rent = flow.find((r) => r.title === '房租')!;
    expect(editTarget(rent)).toEqual({ kind: 'expensePay', row: rent.expenseOccurrence });
    expect(canDelete(rent)).toBe(true);
  });

  it('刪除固定支出的確認紀錄：那一期回到待確認、現金不變', async () => {
    const c = ctx();
    const ledgers = designLedgers();
    const rent = flow.find((r) => r.title === '房租')!;
    deleteFlowRow(c, ledgers, rent);
    const [title, body, run] = c.ask.mock.calls[0]!;
    expect(title).toBe('刪除固定支出紀錄');
    expect(body).toContain('支付 −NT$18,000');
    // 金額跟後面的字之間有空格（「支付 −18,000 紀錄」，不是「−18,000紀錄」）
    expect(body).toContain('的支付 −NT$18,000 紀錄？');
    expect(body).toContain('會重新出現在待確認清單');
    expect(body).toContain('現金餘額不會變動');
    await run();
    expect(api.deleteExpenseOccurrence).toHaveBeenCalledWith(rent.expenseOccurrence!.id);
    expect(ledgers.recurringExpenses.setNotice).toHaveBeenCalledWith(`已刪除紀錄，${rent.expenseOccurrence!.period} 回到待確認。`);
  });

  it('409：交給 handleConflict、不再往上丟；其他錯誤照舊丟出（確認框留著可以再按）', async () => {
    const c = ctx();
    const ledgers = designLedgers();
    const conflict = new Error('409');
    const other = new Error('找不到這筆固定支出');

    // 停用（自訂確認框）
    const rent = fixedData({ snap: designData.snapshot, ledgers }, NOW).rows.find((r) => r.name === '房租')!;
    archiveRule(c, ledgers, rent);
    const pending = c.open.mock.calls[0]![0] as { kind: string; confirmLabel: string; run: () => Promise<void> };
    expect(pending).toMatchObject({ kind: 'confirm', confirmLabel: '停用' });
    api.archiveRecurringExpense.mockRejectedValueOnce(conflict);
    c.handleConflict.mockResolvedValueOnce(true);
    await expect(pending.run()).resolves.toBeUndefined();
    expect(c.handleConflict).toHaveBeenCalledWith(conflict);
    expect(ledgers.recurringExpenses.reload).not.toHaveBeenCalled();
    api.archiveRecurringExpense.mockRejectedValueOnce(other);
    await expect(pending.run()).rejects.toBe(other);

    // 刪除（共用的 ask）
    const lunch = flow.find((r) => r.expense)!;
    deleteFlowRow(c, ledgers, lunch);
    const run = c.ask.mock.calls[0]![2] as () => Promise<void>;
    api.deleteExpense.mockRejectedValueOnce(conflict);
    c.handleConflict.mockResolvedValueOnce(true);
    await expect(run()).resolves.toBeUndefined();
    expect(ledgers.expenses.reload).not.toHaveBeenCalled();
  });

  it('刪除收入的確認紀錄：金額後面有空格', () => {
    const c = ctx();
    const salary = flow.find((r) => r.incomeOccurrence && r.status !== 'skipped')!;
    deleteFlowRow(c, designLedgers(), salary);
    const body = c.ask.mock.calls[0]![1] as string;
    expect(body).toMatch(/的收到 \+NT\$[\d,]+ 紀錄？/);
  });

  it('ruleDetail：名稱格的說明帶分類、對象、期間、備註', () => {
    const rows = fixedData({ snap: designData.snapshot, ledgers: designLedgers() }, NOW).rows;
    expect(ruleDetail(rows.find((r) => r.name === '房租')!)).toBe('居住 · 房東 · 2026/07 起 · 台新 0021 轉帳');
    expect(ruleDetail(rows.find((r) => r.name === '健身房')!)).toContain('2026/07 起，至 2026/09');
    expect(ruleDetail(rows.find((r) => r.name === '學貸')!)).toContain('負債月付金');
  });

  it('固定收支的列：還款去負債頁、停用的不能開、開關說明', () => {
    const base = { key: 'k', name: 'x', amount: -1, currency: 'TWD', dayOfMonth: 1, next: null, nextState: null } as const;
    const off: FixedRow = { ...base, kind: 'expense', status: 'off', expense: designData.recurringExpenses!.rules[0]! };
    const ended: FixedRow = { ...off, status: 'ended' };
    const loan: FixedRow = { ...base, kind: 'repayment', status: 'on', liability: designData.snapshot.liabilities[1]! };
    expect(fixedRowTarget(off)).toBeNull();
    expect(fixedRowTarget(ended)).toEqual({ kind: 'expenseRule', row: off.expense });
    expect(fixedRowTarget(loan)).toBe('liabilities');
    expect(switchTitle(off, true)).toContain('不能重新啟用');
    expect(switchTitle(ended, true)).toContain('結束月份');
    expect(switchTitle(loan, true)).toContain('負債');
  });
});
