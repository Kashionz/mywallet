import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LedgerPage from '../LedgerPage';
import { resetFlowMonth } from '../../../state/flowMonth';
import { setFlowCategory } from '../../../state/flowCategory';
import { NOW, designFlow, designLedgers, pageProps } from './fixtures';
import type { IncomesResponse } from '../../../types';
import { designData } from '../../../../e2e/fixtures/design-data';
import { flowRows } from '../../../selectors/cashflow';

const api = vi.hoisted(() => ({
  deleteExpense: vi.fn().mockResolvedValue({ ok: true }),
  deleteIncomeOccurrence: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock('../../../api', () => ({ api }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  resetFlowMonth();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  act(() => {
    resetFlowMonth();
    setFlowCategory(null);
  });
});

function setup(over: Record<string, unknown> = {}) {
  const props = { ...pageProps(), flow: designFlow(), ledgers: designLedgers(), ...over };
  render(<LedgerPage {...(props as Parameters<typeof LedgerPage>[0])} />);
  return props;
}

const rows = () => screen.getAllByRole('row').filter((r) => r.classList.contains('fl-row'));
const foot = () => document.querySelector('.fl-ledger .fl-foot') as HTMLElement;
const summary = () => screen.getByRole('region', { name: /淨流入$/ });
const bigValue = () => document.querySelector('.ps-value') as HTMLElement;
const stats = () => [...document.querySelectorAll('.ps-stat')].map((k) => k.textContent);

describe('收支 › 流水（桌機）', () => {
  it('摘要列：選中月份的淨流入（帶號、中性色）與收入／支出／還款；沒有頁內小標題', () => {
    setup();
    expect(summary()).toHaveAccessibleName('9 月淨流入');
    expect(screen.queryByText(/收支 › 流水/)).toBeNull();
    expect(bigValue()).toHaveTextContent('+NT$20,220');
    expect(bigValue().className).not.toMatch(/up|down/);
    expect(stats()).toEqual(['收入NT$68,000', '支出NT$41,280', '還款NT$6,500']);
  });

  it('表格：9 月 24 筆，對象是商家／負債；收入用次色；表尾是本月支出合計', () => {
    setup();
    expect(rows()).toHaveLength(24);
    const lunch = rows().find((r) => r.textContent?.includes('午餐'))!;
    expect(within(lunch).getByText('自助餐')).toBeInTheDocument();
    expect(within(lunch).getByText('餐飲')).toHaveClass('chip');
    const salary = rows().find((r) => r.textContent?.includes('薪資'))!;
    expect(within(salary).getByText('+NT$68,000')).toHaveClass('amt', 'in');
    const loan = rows().find((r) => r.textContent?.includes('學貸還款'))!;
    expect(within(loan).getByText('學貸')).toHaveClass('acc');
    expect(foot()).toHaveTextContent('顯示 24 / 24 筆');
    expect(foot()).toHaveTextContent('支出 −NT$41,280');
    expect(screen.getByText('相較 8 月').nextSibling).toHaveTextContent('−NT$3,140');
    // 分類只有表裡那一欄：沒有另外一欄重複的分類清單
    expect(document.querySelectorAll('.fl-head [role="columnheader"]')).toHaveLength(6);
  });

  it('全部／支出／收入 篩選，筆數跟著變', async () => {
    const user = userEvent.setup();
    setup();
    const seg = screen.getByRole('group', { name: '篩選收支' });
    await user.click(within(seg).getByRole('button', { name: '收入' }));
    expect(rows()).toHaveLength(1);
    expect(foot()).toHaveTextContent('顯示 1 / 24 筆');
    await user.click(within(seg).getByRole('button', { name: '支出' }));
    expect(rows()).toHaveLength(23);
  });

  it('搜尋（項目、分類、對象、備註）', async () => {
    const user = userEvent.setup();
    setup();
    await user.type(screen.getByRole('searchbox', { name: '搜尋流水' }), 'netflix');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent('Netflix');
  });

  it('‹ › 換月：摘要、表格、分類、相較都跟著換；本月不能再往後', async () => {
    const user = userEvent.setup();
    setup();
    expect(screen.getByRole('button', { name: '下個月' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: '上個月' }));
    expect(summary()).toHaveAccessibleName('8 月淨流入');
    expect(screen.getByText('相較 7 月')).toBeInTheDocument();
    expect(rows().every((r) => r.textContent?.startsWith('08/'))).toBe(true);
    await user.click(screen.getByRole('button', { name: '上個月' }));
    // 最早的紀錄在 7 月
    expect(screen.getByRole('button', { name: '上個月' })).toBeDisabled();
  });

  it('點支出分類的圖例 = 只看這個分類；篩選列的 chip 取消', async () => {
    const user = userEvent.setup();
    setup();
    const legend = screen.getByRole('region', { name: '支出分類' });
    expect([...legend.querySelectorAll('.fl-share-item .n')].map((n) => n.textContent)).toEqual([
      '居住',
      '生活',
      '餐飲',
      '交通',
      '其他',
      '訂閱',
    ]);
    await user.click(within(legend).getByRole('button', { name: /餐飲.*6,100/ }));
    expect(within(legend).getByRole('button', { name: /餐飲/ })).toHaveAttribute('aria-pressed', 'true');
    expect(rows()).toHaveLength(6);
    expect(foot()).toHaveTextContent('顯示 6 / 24 筆');
    await user.click(screen.getByRole('button', { name: '取消分類篩選 餐飲' }));
    expect(rows()).toHaveLength(24);
  });

  it('列工具：消費 → 編輯視窗；刪除要確認，而且講清楚現金不會變', async () => {
    const user = userEvent.setup();
    const props = setup();
    await user.click(screen.getByRole('button', { name: '編輯 午餐' }));
    expect(props.open).toHaveBeenCalledWith({ kind: 'expense', row: expect.objectContaining({ title: '午餐' }) });
    await user.click(screen.getByRole('button', { name: '刪除 午餐' }));
    const [title, body, run] = props.ask.mock.calls[0]!;
    expect(title).toBe('刪除支出');
    expect(body).toContain('現金與淨資產都不會變動');
    await run();
    expect(api.deleteExpense).toHaveBeenCalledOnce();
    expect(props.ledgers.expenses.reload).toHaveBeenCalled();
  });

  it('列工具：固定收支的確認紀錄開確認視窗；還款只能到負債頁', async () => {
    const user = userEvent.setup();
    const props = setup();
    await user.click(screen.getByRole('button', { name: '編輯 薪資' }));
    expect(props.open).toHaveBeenCalledWith({ kind: 'incomeReceive', row: expect.objectContaining({ period: '2026-09' }) });
    await user.click(screen.getByRole('button', { name: '編輯 房租' }));
    expect(props.open).toHaveBeenCalledWith({ kind: 'expensePay', row: expect.objectContaining({ itemName: '房租' }) });
    expect(screen.queryByRole('button', { name: '編輯 學貸還款' })).toBeNull();
    expect(screen.queryByRole('button', { name: '刪除 學貸還款' })).toBeNull();
    await user.click(screen.getAllByRole('button', { name: '到負債' })[0]!);
    expect(props.goto).toHaveBeenCalledWith({ group: 'funds', sub: 'liabilities' });
  });

  it('略過的那一期：淡掉、金額寫「略過」、只能刪除（刪了回到待確認）', async () => {
    const user = userEvent.setup();
    const incomes: IncomesResponse = {
      ...designData.incomes!,
      occurrences: [
        {
          ...designData.incomes!.occurrences[0]!,
          id: 'inc-skip',
          status: 'skipped',
          receivedDate: '',
          amount: 0,
        },
      ],
    };
    const books = { ...designData, incomes };
    const flow = flowRows(
      { expenses: books.expenses, incomes, recurringExpenses: books.recurringExpenses, repayments: books.repayments },
      designData.snapshot.fx.rates,
    );
    const props = setup({ flow, ledgers: designLedgers({ incomes }) });
    const row = rows().find((r) => r.classList.contains('skipped'))!;
    expect(row).toHaveTextContent('略過');
    expect(within(row).queryByRole('button', { name: /編輯/ })).toBeNull();
    await user.click(within(row).getByRole('button', { name: '刪除 薪資' }));
    const [title, body, run] = props.ask.mock.calls[0]!;
    expect(title).toBe('刪除略過紀錄');
    expect(body).toContain('重新出現在待確認');
    await run();
    expect(api.deleteIncomeOccurrence).toHaveBeenCalledWith('inc-skip');
    // 摘要的收入不算略過的那一期
    expect(document.querySelector('.ps-stat')).toHaveTextContent('收入NT$0');
  });

  it('記一筆、⋯、管理分類', async () => {
    const user = userEvent.setup();
    const props = setup();
    await user.click(screen.getByRole('button', { name: '記一筆' }));
    expect(props.open).toHaveBeenLastCalledWith({ kind: 'record', tab: 'expense' });
    await user.click(screen.getByRole('button', { name: '管理分類' }));
    expect(props.open).toHaveBeenLastCalledWith({ kind: 'expenseCategories' });
    expect(screen.getByRole('button', { name: '更多動作' })).toBeInTheDocument();
  });

  it('唯讀（雲端不能寫）：沒有記一筆、⋯、管理分類、編輯刪除；到負債頁還在', () => {
    setup({ canEdit: false });
    expect(screen.queryByRole('button', { name: '記一筆' })).toBeNull();
    expect(screen.queryByRole('button', { name: '更多動作' })).toBeNull();
    expect(screen.queryByRole('button', { name: '管理分類' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^編輯 / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^刪除 / })).toBeNull();
    expect(screen.getAllByRole('button', { name: '到負債' })).toHaveLength(2);
  });

  it('流水帳還沒回來：數字是「—」，不是少算一本的合計', () => {
    setup({ flow: null });
    expect(bigValue()).toHaveTextContent('—');
    expect(screen.getAllByText('讀取中…').length).toBeGreaterThan(0);
  });

  it('有一本讀不到：不是一直「讀取中…」，而是說讀取失敗', () => {
    const ledgers = designLedgers({ repayments: null });
    ledgers.repayments.error = '讀不到還款紀錄';
    setup({ flow: null, ledgers });
    expect(screen.queryByText('讀取中…')).toBeNull();
    expect(screen.getAllByText('讀取失敗，見上方訊息。')).toHaveLength(2);
    expect(screen.getByText('讀不到還款紀錄').closest('.wb-inline-notice')).toHaveClass('err');
  });

  it('四本帳同一個錯誤（後端掛了）：合成一行、講是哪幾本帳，旁邊一顆重試只重抓失敗的', async () => {
    const ledgers = designLedgers({ expenses: null, incomes: null, recurringExpenses: null, repayments: null });
    for (const l of Object.values(ledgers)) l.error = '無法連線到後端，請確認後端已啟動';
    setup({ flow: null, ledgers });
    const errs = document.querySelectorAll('.wb-inline-notice.err');
    expect(errs).toHaveLength(1);
    expect(errs[0]).toHaveTextContent('支出流水、固定收入、固定支出、還款紀錄讀取失敗：無法連線到後端，請確認後端已啟動');
    expect(errs[0]).toHaveAttribute('role', 'alert');
    screen.getByRole('button', { name: '重試' }).click();
    for (const l of Object.values(ledgers)) expect(l.reload).toHaveBeenCalled();
  });

  it('同一句提示只講一次', () => {
    const ledgers = designLedgers();
    ledgers.incomes.notice = '已刪除紀錄，2026-09 回到待確認。';
    ledgers.recurringExpenses.notice = '已刪除紀錄，2026-09 回到待確認。';
    setup({ ledgers });
    expect(screen.getAllByText('已刪除紀錄，2026-09 回到待確認。')).toHaveLength(1);
  });

  it('提示與錯誤：每一本帳的都講出來', () => {
    const ledgers = designLedgers();
    ledgers.expenses.notice = '已新增支出；現金餘額未變更。';
    ledgers.repayments.error = '讀不到還款紀錄';
    setup({ ledgers });
    expect(screen.getByText('已新增支出；現金餘額未變更。')).toHaveClass('wb-inline-notice');
    expect(screen.getByText('讀不到還款紀錄').closest('.wb-inline-notice')).toHaveClass('err');
  });
});
