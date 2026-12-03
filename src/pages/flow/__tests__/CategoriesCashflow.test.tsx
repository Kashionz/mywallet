import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { designData } from '../../../../e2e/fixtures/design-data';
import type { FlowRow } from '../../../selectors/cashflow';
import { setFlowCategory } from '../../../state/flowCategory';
import { resetFlowMonth } from '../../../state/flowMonth';
import type { ExpenseOccurrence, IncomeOccurrence } from '../../../types';
import MobileFlowCashflow from '../../mobile/MobileFlowCashflow';
import MobileFlowCategories from '../../mobile/MobileFlowCategories';
import MobileFlowLedger from '../../mobile/MobileFlowLedger';
import CashflowPage from '../CashflowPage';
import CategoriesPage from '../CategoriesPage';
import LedgerPage from '../LedgerPage';
import { monthSeries, savingsRate } from '../parts/cashflow';
import { categoryCompare } from '../parts/categories';
import { doneLabel, periodDone } from '../parts/fixed';
import { NOW, designFlow, designLedgers, pageProps } from './fixtures';

type Props = Parameters<typeof CategoriesPage>[0];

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

const props = (over: Record<string, unknown> = {}) =>
  ({ ...pageProps(), flow: designFlow(), ledgers: designLedgers(), ...over }) as unknown as Props;

describe('收支 › 分類（桌機）', () => {
  it('摘要列：9 月支出、相較 8 月、最大分類、分類數（中性色）', () => {
    render(<CategoriesPage {...props()} />);
    expect(screen.getByRole('region', { name: '9 月支出' })).toBeInTheDocument();
    expect(document.querySelector('.ps-value')).toHaveTextContent('NT$41,280');
    const stats = [...document.querySelectorAll('.ps-stat')].map((s) => s.textContent);
    expect(stats).toEqual(['相較 8 月−NT$3,140', '最大分類居住 43.6%', '分類6 個']);
    for (const dd of document.querySelectorAll('.ps-stat dd')) expect(dd.className).not.toMatch(/up|down/);
  });

  it('明細：每個分類的筆數、本月、上月、增減；點一列到流水只看這個分類', async () => {
    const user = userEvent.setup();
    const p = props();
    render(<CategoriesPage {...p} />);
    const table = screen.getByRole('table', { name: '9 月支出分類' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.querySelector('.n')!.textContent)).toEqual(['居住', '生活', '餐飲', '交通', '其他', '訂閱']);
    expect([...rows[1]!.children].map((c) => c.textContent)).toEqual([
      '生活',
      '22.8%',
      '6',
      'NT$9,400',
      'NT$10,539',
      '−NT$1,139',
    ]);
    await user.click(rows[2]!);
    expect(p.goto).toHaveBeenCalledWith({ group: 'flow', sub: 'ledger' });
    // 到流水：同一個月、只看餐飲
    cleanup();
    render(<LedgerPage {...props()} />);
    expect(screen.getByRole('button', { name: '取消分類篩選 餐飲' })).toBeInTheDocument();
    expect(document.querySelectorAll('.fl-row')).toHaveLength(6);
  });

  it('鍵盤也能點進去；管理分類是主要動作；唯讀沒有', async () => {
    const user = userEvent.setup();
    const p = props();
    render(<CategoriesPage {...p} />);
    const first = screen.getByRole('row', { name: '居住：看這個分類的流水' });
    first.focus();
    await user.keyboard('{Enter}');
    expect(p.goto).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: '管理分類' }));
    expect(p.open).toHaveBeenCalledWith({ kind: 'expenseCategories' });
    cleanup();
    render(<CategoriesPage {...props({ canEdit: false })} />);
    expect(screen.queryByRole('button', { name: '管理分類' })).toBeNull();
  });

  it('流水帳還沒回來：數字是「—」，表裡講讀取中', () => {
    render(<CategoriesPage {...props({ flow: null })} />);
    expect(document.querySelector('.ps-value')).toHaveTextContent('—');
    expect(screen.getByText('讀取中…')).toBeInTheDocument();
  });
});

describe('收支 › 現金流（桌機）', () => {
  it('摘要列：淨流入、收入／支出／還款、儲蓄率；本月現金流與分類佔比；近 6 個月新到舊', () => {
    render(<CashflowPage {...props()} />);
    expect(screen.getByRole('region', { name: '9 月淨流入' })).toBeInTheDocument();
    expect(document.querySelector('.ps-value')).toHaveTextContent('+NT$20,220');
    const stats = [...document.querySelectorAll('.ps-stat')].map((s) => s.textContent);
    expect(stats).toEqual(['收入NT$68,000', '支出NT$41,280', '還款NT$6,500', '儲蓄率29.7%']);
    expect(screen.getByRole('region', { name: '本月現金流' })).toHaveTextContent('+NT$20,220');
    expect(screen.getByRole('region', { name: '分類佔比' })).toHaveTextContent('相較 8 月−NT$3,140');
    const table = screen.getByRole('table', { name: '近 6 個月收支' });
    const rows = within(table).getAllByRole('row').slice(1);
    // 最早的紀錄在 7 月：不畫還沒開始記的月份
    expect(rows.map((r) => r.firstChild!.textContent)).toEqual(['9 月', '8 月', '7 月']);
    expect(rows[1]).toHaveTextContent('−NT$760');
  });

  it('點分類佔比的一列：到流水只看這個分類', async () => {
    const user = userEvent.setup();
    const p = props();
    render(<CashflowPage {...p} />);
    await user.click(screen.getByRole('button', { name: /交通/ }));
    expect(p.goto).toHaveBeenCalledWith({ group: 'flow', sub: 'ledger' });
  });
});

describe('手機 收支 › 流水的分類篩選 ／ 分類 ／ 現金流', () => {
  it('流水：點支出分類的圖例只看那個分類，chip 取消', async () => {
    const user = userEvent.setup();
    render(<MobileFlowLedger {...props()} />);
    const legend = screen.getByRole('region', { name: '支出分類' });
    await user.click(within(legend).getByRole('button', { name: /餐飲/ }));
    expect(document.querySelectorAll('.fl-m-row')).toHaveLength(6);
    await user.click(screen.getByRole('button', { name: '取消分類篩選 餐飲' }));
    expect(document.querySelectorAll('.fl-m-row')).toHaveLength(24);
  });

  it('分類：每個分類一列（佔比、筆數、較上月），點了到流水', async () => {
    const user = userEvent.setup();
    const p = props();
    render(<MobileFlowCategories {...p} />);
    const live = screen.getByRole('button', { name: '生活 NT$9,400：看這個分類的流水' });
    expect(live).toHaveTextContent('22.8% · 6 筆 · 較上月 −NT$1,139');
    await user.click(live);
    expect(p.goto).toHaveBeenCalledWith({ group: 'flow', sub: 'ledger' });
  });

  it('現金流：三條、淨流入與儲蓄率、分類、近 6 個月', () => {
    render(<MobileFlowCashflow {...props()} />);
    expect(screen.getByRole('region', { name: '9 月現金流' })).toHaveTextContent('淨流入 · 儲蓄率 29.7%+NT$20,220');
    expect(document.querySelectorAll('.fl-m-trow')).toHaveLength(3);
    expect(document.querySelector('.fl-m-trow')).toHaveClass('on');
  });
});

describe('收支 parts', () => {
  const row = (date: string, category: string, twd: number, over: Partial<FlowRow> = {}): FlowRow =>
    ({
      key: `${date}-${category}-${twd}`,
      kind: 'expense',
      date,
      ts: 0,
      title: category,
      category,
      counterparty: '',
      account: '',
      note: '',
      currency: 'TWD',
      amount: twd,
      twd,
      status: 'recorded',
      ...over,
    }) as FlowRow;

  it('categoryCompare：上個月有、這個月沒有的分類排最後；上個月沒紀錄就不比較；略過的不算', () => {
    const rows = [
      row('2026-09-02', '餐飲', -300),
      row('2026-09-03', '餐飲', -200),
      row('2026-09-04', '', -100),
      row('2026-09-05', '交通', -999, { status: 'skipped' }),
      row('2026-08-02', '餐飲', -400),
      row('2026-08-03', '旅遊', -5000),
    ];
    const out = categoryCompare(rows, '2026-09');
    expect(out.map((r) => [r.key, r.amount, r.prev, r.delta, r.count])).toEqual([
      ['餐飲', 500, 400, 100, 2],
      ['未分類', 100, 0, 100, 1],
      ['旅遊', 0, 5000, -5000, 0],
    ]);
    expect(categoryCompare(rows, '2026-08').every((r) => r.prev === null && r.delta === null)).toBe(true);
    expect(categoryCompare(null, '2026-09')).toEqual([]);
  });

  it('monthSeries：往回 6 個月但不早於最早的紀錄；savingsRate 沒收入回 null', () => {
    const flow = designFlow();
    expect(monthSeries(flow, '2026-09', '2026-07').map((p) => p.month)).toEqual(['2026-07', '2026-08', '2026-09']);
    expect(monthSeries(flow, '2026-09', '2020-01')).toHaveLength(6);
    expect(savingsRate({ income: 0, net: -10 })).toBeNull();
    expect(savingsRate({ income: 100, net: 25 })).toBe(0.25);
  });

  it('periodDone：只列這一期（依期別不是收付日），收入在前；略過沒有金額也沒有修改', () => {
    const inc = designData.incomes!.occurrences.find((o) => o.period === '2026-09')!;
    const skipped: ExpenseOccurrence = {
      ...designData.recurringExpenses!.occurrences[0]!,
      id: 'x',
      period: '2026-09',
      status: 'skipped',
      paidDate: '',
      itemName: 'A 略過',
    };
    const early: ExpenseOccurrence = { ...skipped, id: 'y', status: 'paid', paidDate: '2026-08-31', amount: 100, itemName: '提早付' };
    const old: IncomeOccurrence = { ...inc, id: 'z', period: '2026-08' };
    const out = periodDone(
      { incomes: { occurrences: [old, inc] }, recurringExpenses: { occurrences: [skipped, early] } },
      '2026-09',
    );
    expect(out.map((d) => d.name)).toEqual([inc.sourceName, '提早付', 'A 略過']);
    expect(out[1]!.amount).toBe(-100);
    expect(doneLabel(out[1]!)).toBe('已支付 08/31');
    expect(out[2]).toMatchObject({ amount: null, edit: null, skipped: true });
    expect(doneLabel(out[2]!)).toBe('略過');
  });
});

