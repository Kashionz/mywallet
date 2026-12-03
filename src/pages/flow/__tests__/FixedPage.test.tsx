import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { designData } from '../../../../e2e/fixtures/design-data';
import type { IncomesResponse, RecurringExpensesResponse } from '../../../types';
import FixedPage from '../FixedPage';
import { NOW, designLedgers, pageProps } from './fixtures';

const api = vi.hoisted(() => ({
  archiveRecurringExpense: vi.fn().mockResolvedValue({}),
  archiveRecurringIncome: vi.fn().mockResolvedValue({}),
  skipIncome: vi.fn().mockResolvedValue({}),
  skipRecurringExpense: vi.fn().mockResolvedValue({}),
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
});

function setup(over: Record<string, unknown> = {}) {
  const props = { ...pageProps(), ledgers: designLedgers(), ...over };
  render(<FixedPage {...(props as Parameters<typeof FixedPage>[0])} />);
  return props;
}

const ruleRows = () => [...document.querySelectorAll('.fl-fbody .fl-frow')] as HTMLElement[];
const rowOf = (name: string) => ruleRows().find((r) => r.querySelector('.n')?.textContent === name)!;

/** 薪資 9 月還沒確認、房租 9 月還沒付 */
function withDue() {
  const incomes: IncomesResponse = {
    ...designData.incomes!,
    occurrences: designData.incomes!.occurrences.filter((o) => o.period !== '2026-09'),
    due: [{ recurringIncomeId: designData.incomes!.rules[0]!.id, period: '2026-09', dueDate: '2026-09-05', state: 'overdue' }],
  };
  const rent = designData.recurringExpenses!.rules.find((r) => r.name === '房租')!;
  const recurringExpenses: RecurringExpensesResponse = {
    ...designData.recurringExpenses!,
    occurrences: designData.recurringExpenses!.occurrences.filter(
      (o) => !(o.recurringExpenseId === rent.id && o.period === '2026-09'),
    ),
    due: [{ recurringExpenseId: rent.id, period: '2026-09', dueDate: '2026-09-01', state: 'overdue' }],
  };
  return designLedgers({ incomes, recurringExpenses });
}

describe('收支 › 固定收支（桌機）', () => {
  it('摘要列：每月固定淨額 +49,610，固定收入 68,000、固定支出 18,390（不含學貸月付）、待確認筆數', () => {
    setup();
    expect(screen.getByRole('region', { name: '每月固定淨額' })).toBeInTheDocument();
    expect(screen.queryByText(/收支 › 固定收支/)).toBeNull();
    expect(document.querySelector('.ps-value')).toHaveTextContent('+NT$49,610');
    const stats = [...document.querySelectorAll('.ps-stat')].map((k) => k.textContent);
    expect(stats).toEqual(['固定收入NT$68,000', '固定支出NT$18,390', '待確認0 筆']);
  });

  it('表格：名稱／類型／金額／週期／下次／狀態，順序與設計稿一致', () => {
    setup();
    expect(ruleRows().map((r) => [...r.children].map((c) => c.textContent))).toEqual([
      ['薪資', '收入', '+NT$68,000', '每月 5 日', '10/05', '啟用'],
      ['房租', '支出', '−NT$18,000', '每月 1 日', '10/01', '啟用'],
      ['學貸', '還款', '−NT$1,500', '每月 10 日', '10/10', '來自負債'],
      ['Netflix', '支出', '−NT$390', '每月 20 日', '10/20', '啟用'],
      ['健身房', '支出', '−NT$899', '每月 15 日', '—', '停用'],
    ]);
    expect(rowOf('健身房')).toHaveClass('off');
    expect(within(rowOf('學貸')).getByText('還款')).toHaveClass('wb-badge', 'warn');
    expect(within(rowOf('薪資')).getByText('收入')).toHaveClass('accent2');
    const foot = document.querySelector('.fl-fixed .fl-foot')!;
    expect(foot).toHaveTextContent('啟用中 4 條 · 停用 1 條');
    expect(foot).toHaveTextContent('+NT$49,610 / 月');
    // 停用的規則在自己的「已停用」區塊（不能刪除，只能看）
    const archived = screen.getByRole('region', { name: '已停用' });
    expect(within(archived).getByText('健身房')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: '固定收支' })).queryByText('健身房')).toBeNull();
    expect(screen.queryByRole('button', { name: /刪除/ })).toBeNull();
  });

  it('本期：這個月已經收到／付了的期別，修改開跟流水同一個視窗', async () => {
    const user = userEvent.setup();
    const props = setup();
    const done = screen.getByRole('rowgroup', { name: '本期已處理' });
    const rows = within(done).getAllByRole('row');
    expect(rows.map((r) => r.querySelector('.n')!.firstChild!.textContent)).toEqual(['薪資', '健身房', '房租', 'Netflix']);
    expect(rows[0]).toHaveTextContent('已收到 09/05');
    expect(rows[2]).toHaveTextContent('已支付 09/18');
    await user.click(within(rows[0]!).getByRole('button', { name: '修改' }));
    expect(props.open).toHaveBeenCalledWith({ kind: 'incomeReceive', row: expect.objectContaining({ period: '2026-09' }) });
    await user.click(within(rows[2]!).getByRole('button', { name: '修改' }));
    expect(props.open).toHaveBeenCalledWith({ kind: 'expensePay', row: expect.objectContaining({ itemName: '房租' }) });
  });

  it('開關 on → off：先確認，說清楚停用後不能再開；確定才打停用端點', async () => {
    const user = userEvent.setup();
    const props = setup();
    await user.click(screen.getByRole('switch', { name: '房租 啟用狀態' }));
    // 開關在可以點的列裡：只開確認框，不會順便開編輯視窗
    expect(props.open).toHaveBeenCalledTimes(1);
    const { title, body, run, confirmLabel } = props.open.mock.calls[0]![0];
    expect(title).toBe('停用固定支出');
    expect(confirmLabel).toBe('停用');
    expect(body).toContain('不能重新啟用');
    expect(api.archiveRecurringExpense).not.toHaveBeenCalled();
    await run();
    expect(api.archiveRecurringExpense).toHaveBeenCalledWith(
      designData.recurringExpenses!.rules.find((r) => r.name === '房租')!.id,
    );
    expect(props.ledgers.recurringExpenses.setNotice).toHaveBeenCalledWith('已停用固定支出。');
  });

  it('停用的開關不能再打開（有說明）；還款列的開關唯讀', () => {
    setup();
    const gym = screen.getByRole('switch', { name: '健身房 啟用狀態' });
    expect(gym).toBeDisabled();
    expect(gym).toHaveAttribute('title', expect.stringContaining('不能重新啟用'));
    const loan = screen.getByRole('switch', { name: '學貸 啟用狀態' });
    expect(loan).toBeDisabled();
    expect(loan).toHaveAttribute('data-readonly');
  });

  it('點一列：規則開編輯視窗、還款列去負債頁、停用的不動', async () => {
    const user = userEvent.setup();
    const props = setup();
    await user.click(rowOf('房租').querySelector('.n')!);
    expect(props.open).toHaveBeenCalledWith({ kind: 'expenseRule', row: expect.objectContaining({ name: '房租' }) });
    await user.click(rowOf('薪資').querySelector('.n')!);
    expect(props.open).toHaveBeenCalledWith({ kind: 'incomeRule', row: expect.objectContaining({ name: '薪資' }) });
    await user.click(rowOf('學貸').querySelector('.n')!);
    expect(props.goto).toHaveBeenCalledWith({ group: 'funds', sub: 'liabilities' });
    props.open.mockClear();
    await user.click(rowOf('健身房').querySelector('.n')!);
    expect(props.open).not.toHaveBeenCalled();
    // 鍵盤也可以
    rowOf('Netflix').focus();
    await user.keyboard('{Enter}');
    expect(props.open).toHaveBeenCalledWith({ kind: 'expenseRule', row: expect.objectContaining({ name: 'Netflix' }) });
  });

  it('待確認：沒有就不顯示', () => {
    setup();
    expect(screen.queryByRole('rowgroup', { name: '待確認' })).toBeNull();
  });

  it('待確認：確認收到／確認支付開既有的視窗；略過先確認再打略過端點', async () => {
    const user = userEvent.setup();
    const ledgers = withDue();
    const props = setup({ ledgers });
    const strip = screen.getByRole('rowgroup', { name: '待確認' });
    expect(strip).toHaveTextContent('待確認 · 2 筆');
    const dueStat = document.querySelectorAll('.ps-stat')[2]!;
    expect(dueStat).toHaveTextContent('待確認2 筆');
    expect(dueStat.querySelector('dd')).toHaveClass('warn');
    const [rent, salary] = within(strip).getAllByRole('row');
    expect(rent).toHaveTextContent('房租');
    expect(rent).toHaveTextContent('逾期');
    expect(salary).toHaveTextContent('+NT$68,000');

    await user.click(within(salary!).getByRole('button', { name: '確認' }));
    expect(props.open).toHaveBeenCalledWith({
      kind: 'incomeReceive',
      rule: expect.objectContaining({ name: '薪資' }),
      period: '2026-09',
    });
    await user.click(within(rent!).getByRole('button', { name: '確認' }));
    expect(props.open).toHaveBeenCalledWith({
      kind: 'expensePay',
      rule: expect.objectContaining({ name: '房租' }),
      period: '2026-09',
    });

    await user.click(within(salary!).getByRole('button', { name: '略過' }));
    const { kind, title, body, run, confirmLabel } = props.open.mock.lastCall![0];
    expect(kind).toBe('confirm');
    expect(confirmLabel).toBe('略過這一期');
    expect(title).toBe('略過本期');
    expect(body).toContain('不會計入收入');
    await run();
    expect(api.skipIncome).toHaveBeenCalledWith(designData.incomes!.rules[0]!.id, '2026-09');
    expect(ledgers.incomes.reload).toHaveBeenCalled();

    // 下次：薪資 9 月還沒確認 → 下次就是 09/05（逾期）
    expect(rowOf('薪資').querySelector('.x')).toHaveClass('overdue');
    expect(rowOf('薪資').querySelector('.x')).toHaveTextContent('09/05');
  });

  it('唯讀：開關只顯示、列不能點（還款列除外）、待確認沒有按鈕、沒有新增規則', async () => {
    const user = userEvent.setup();
    const props = setup({ canEdit: false, ledgers: withDue() });
    expect(screen.getByRole('switch', { name: '房租 啟用狀態' })).toHaveAttribute('data-readonly');
    expect(screen.queryByRole('button', { name: '確認' })).toBeNull();
    expect(screen.queryByRole('button', { name: '修改' })).toBeNull();
    expect(screen.queryByRole('button', { name: '新增規則' })).toBeNull();
    await user.click(rowOf('房租').querySelector('.n')!);
    expect(props.open).not.toHaveBeenCalled();
    await user.click(rowOf('學貸').querySelector('.n')!);
    expect(props.goto).toHaveBeenCalled();
  });

  it('規則還沒載入：摘要與合計是「—」，不先列出一半的規則', () => {
    setup({ ledgers: designLedgers({ incomes: null }) });
    expect(document.querySelector('.ps-value')).toHaveTextContent('—');
    expect(document.querySelector('.fl-fixed .fl-foot')).toHaveTextContent('啟用中 — 條 · 停用 — 條');
    expect(ruleRows()).toHaveLength(0);
    expect(screen.getByText('讀取中…')).toBeInTheDocument();
  });

  it('一條規則都沒有：一列說明（能改時帶新增的入口），不是空的表格', () => {
    const incomes: IncomesResponse = { ...designData.incomes!, rules: [], occurrences: [], due: [] };
    const recurringExpenses: RecurringExpensesResponse = { ...designData.recurringExpenses!, rules: [], occurrences: [], due: [] };
    const snap = { ...designData.snapshot, liabilities: [] };
    setup({ snap, ledgers: designLedgers({ incomes, recurringExpenses }) });
    expect(ruleRows()).toHaveLength(0);
    expect(screen.getByText('還沒有固定收支。按右上「新增規則」建立每月的薪資、房租、訂閱。')).toBeInTheDocument();
    cleanup();
    setup({ snap, canEdit: false, ledgers: designLedgers({ incomes, recurringExpenses }) });
    expect(screen.getByText('還沒有固定收支。')).toBeInTheDocument();
  });

  it('規則讀不到：說讀取失敗，錯誤在卡片上方', () => {
    const ledgers = designLedgers({ incomes: null });
    ledgers.incomes.error = '讀不到固定收入';
    setup({ ledgers });
    expect(screen.getByText('讀取失敗，見上方訊息。')).toBeInTheDocument();
    expect(screen.getByText('讀不到固定收入').closest('.wb-inline-notice')).toHaveClass('err');
  });
});
