import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOW, designFlow, designLedgers, pageProps } from '../../flow/__tests__/fixtures';
import { resetFlowMonth, setFlowMonth } from '../../../state/flowMonth';
import { mockViewport } from '../../../test/viewport';
import MobileFlowCategories from '../MobileFlowCategories';
import MobileFlowLedger from '../MobileFlowLedger';
import MobileFlowRecurring from '../MobileFlowRecurring';

const api = vi.hoisted(() => ({
  deleteExpense: vi.fn().mockResolvedValue({ ok: true }),
  archiveRecurringExpense: vi.fn().mockResolvedValue({}),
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
  act(() => resetFlowMonth());
});

type LedgerProps = Parameters<typeof MobileFlowLedger>[0];
type RecurringProps = Parameters<typeof MobileFlowRecurring>[0];
type CategoriesProps = Parameters<typeof MobileFlowCategories>[0];

describe('手機 收支 › 流水', () => {
  const setup = (over: Record<string, unknown> = {}) => {
    const props = { ...pageProps(), flow: designFlow(), ledgers: designLedgers(), ...over };
    render(<MobileFlowLedger {...(props as LedgerProps)} />);
    return props;
  };
  const items = () => [...document.querySelectorAll('.fl-m-row')] as HTMLElement[];

  it('日期／項目＋「分類 · 對象」／金額；收入次色；表尾 顯示 n / N 筆 · 本月支出', () => {
    setup();
    expect(items()).toHaveLength(24);
    expect(items()[0]).toHaveTextContent('09/21');
    expect(items()[0]).toHaveTextContent('餐飲 · 自助餐');
    const salary = items().find((r) => r.textContent?.includes('薪資'))!;
    expect(within(salary).getByText('+NT$68,000')).toHaveClass('in');
    const foot = document.querySelector('.fl-m-foot')!;
    expect(foot).toHaveTextContent('顯示 24 / 24 筆');
    expect(foot).toHaveTextContent('−NT$41,280');
  });

  it('篩選收入', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(within(screen.getByRole('group', { name: '篩選收支' })).getByRole('button', { name: '收入' }));
    expect(items()).toHaveLength(1);
    expect(document.querySelector('.fl-m-foot')).toHaveTextContent('顯示 1 / 24 筆');
  });

  it('放大鏡打開搜尋；收起時清掉關鍵字', async () => {
    const user = userEvent.setup();
    setup();
    expect(screen.queryByRole('searchbox')).toBeNull();
    await user.click(screen.getByRole('button', { name: '搜尋流水' }));
    await user.type(screen.getByRole('searchbox', { name: '搜尋關鍵字' }), '房東');
    expect(items()).toHaveLength(1);
    expect(document.querySelector('.fl-m-foot')).toHaveTextContent('顯示 1 / 24 筆');
    await user.click(screen.getByRole('button', { name: '搜尋流水' }));
    expect(items()).toHaveLength(24);
  });

  it('點一列展開：備註、編輯、刪除（刪除要確認）', async () => {
    const user = userEvent.setup();
    const props = setup();
    await user.click(items()[1]!); // 捷運
    expect(items()[1]).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('悠遊卡')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '編輯' }));
    expect(props.open).toHaveBeenCalledWith({ kind: 'expense', row: expect.objectContaining({ title: '捷運' }) });
    await user.click(screen.getByRole('button', { name: '刪除' }));
    expect(props.ask.mock.calls[0]![1]).toContain('現金與淨資產都不會變動');
  });

  it('還款列展開只有「到負債頁」', async () => {
    const user = userEvent.setup();
    const props = setup();
    await user.click(items().find((r) => r.textContent?.includes('學貸還款'))!);
    expect(screen.queryByRole('button', { name: '編輯' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '到負債頁' }));
    expect(props.goto).toHaveBeenCalledWith({ group: 'funds', sub: 'liabilities' });
  });

  it('換月：跟「分類」共用同一個月', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(screen.getByRole('button', { name: '上個月' }));
    expect(items().every((r) => r.textContent?.startsWith('08/'))).toBe(true);
    cleanup();
    render(<MobileFlowCategories {...(({ ...pageProps(), flow: designFlow() }) as unknown as CategoriesProps)} />);
    expect(screen.getByText('分類佔比 · 8 月')).toBeInTheDocument();
    expect(screen.getByText('相較 7 月')).toBeInTheDocument();
  });

  it('唯讀：展開後沒有編輯、刪除', async () => {
    const user = userEvent.setup();
    setup({ canEdit: false });
    await user.click(items()[0]!);
    expect(screen.queryByRole('button', { name: '編輯' })).toBeNull();
    expect(screen.queryByRole('button', { name: '刪除' })).toBeNull();
    expect(screen.getByText('這一列不能修改。')).toBeInTheDocument();
  });

  describe('手機寬度：可以往左滑的列', () => {
    beforeEach(() => mockViewport('mobile'));
    afterEach(() => mockViewport('desktop'));

    it('能編輯／刪除的列包一層滑動外框，還款列（只有「到負債頁」）不包；滑開前後面的按鈕不在 DOM', () => {
      setup();
      const swipeRows = [...document.querySelectorAll('.fx-swipe > .fl-m-row')];
      expect(swipeRows.length).toBeGreaterThan(0);
      const repay = items().find((r) => r.textContent?.includes('學貸還款'))!;
      expect(repay.closest('.fx-swipe')).toBeNull();
      expect(document.querySelector('.fx-swipe-acts')).toBeNull();
    });

    it('點一列照舊展開，明細裡的編輯／刪除只有一份（沒有重複的 Tab 停駐點）', async () => {
      const user = userEvent.setup();
      const props = setup();
      await user.click(items()[1]!); // 捷運
      expect(items()[1]).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getAllByRole('button', { name: '刪除' })).toHaveLength(1);
      await user.click(screen.getByRole('button', { name: '刪除' }));
      expect(props.ask.mock.calls[0]![1]).toContain('現金與淨資產都不會變動');
      await user.click(items()[1]!);
      expect(items()[1]).toHaveAttribute('aria-expanded', 'false');
    });

    it('唯讀：沒有可以滑的列', () => {
      setup({ canEdit: false });
      expect(document.querySelector('.fx-swipe')).toBeNull();
    });
  });
});

describe('手機 收支 › 固定', () => {
  const setup = (over: Record<string, unknown> = {}) => {
    const props = { ...pageProps(), ledgers: designLedgers(), ...over };
    render(<MobileFlowRecurring {...(props as RecurringProps)} />);
    return props;
  };

  it('名稱＋類型＋「週期 · 下次」／金額／開關；表尾 啟用 4 · 停用 1 · +49,610 / 月', () => {
    setup();
    const rows = [...document.querySelectorAll('.fl-m-rrow')] as HTMLElement[];
    expect(rows.map((r) => r.querySelector('.t')?.textContent)).toEqual(['薪資', '房租', '學貸', 'Netflix', '健身房']);
    expect(rows[0]).toHaveTextContent('每月 5 日 · 下次 10/05');
    expect(rows[4]).toHaveTextContent('下次 —');
    expect(rows[4]).toHaveClass('off');
    const foot = document.querySelector('.fl-m-foot')!;
    expect(foot).toHaveTextContent('啟用 4 · 停用 1');
    expect(foot).toHaveTextContent('+NT$49,610 / 月');
  });

  it('點一列開編輯；關開關先確認', async () => {
    const user = userEvent.setup();
    const props = setup();
    const rows = [...document.querySelectorAll('.fl-m-rrow')] as HTMLElement[];
    await user.click(rows[3]!.querySelector('.t')!);
    expect(props.open).toHaveBeenCalledWith({ kind: 'expenseRule', row: expect.objectContaining({ name: 'Netflix' }) });
    await user.click(screen.getByRole('switch', { name: 'Netflix 啟用狀態' }));
    expect(props.open).toHaveBeenCalledTimes(2);
    expect(props.open).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'confirm', title: '停用固定支出', confirmLabel: '停用' }),
    );
  });
});

describe('手機 收支 › 分類', () => {
  it('分類佔比 · 9 月、六條、相較 8 月 −3,140（中性色）、管理分類', async () => {
    const user = userEvent.setup();
    const props = { ...pageProps(), flow: designFlow() };
    render(<MobileFlowCategories {...(props as unknown as CategoriesProps)} />);
    expect(screen.getByText('分類佔比 · 9 月')).toBeInTheDocument();
    expect(document.querySelectorAll('.wb-cat')).toHaveLength(6);
    const v = document.querySelector('.fl-m-cats-foot .v')!;
    expect(v).toHaveTextContent('−NT$3,140');
    expect(v.className).not.toMatch(/up|down/);
    await user.click(screen.getByRole('button', { name: '管理分類' }));
    expect(props.open).toHaveBeenCalledWith({ kind: 'expenseCategories' });
  });

  it('有一本帳讀不到：卡片裡直接講錯誤（這張卡沒有通知列）', () => {
    const ledgers = designLedgers({ incomes: null });
    ledgers.incomes.error = '讀不到固定收入';
    render(<MobileFlowCategories {...(({ ...pageProps(), flow: null, ledgers }) as unknown as CategoriesProps)} />);
    expect(screen.getByText('讀取失敗：讀不到固定收入')).toBeInTheDocument();
    expect(document.querySelector('.fl-m-cats-foot .v')).toHaveTextContent('—');
  });

  it('沒有上個月的紀錄就不比較', () => {
    act(() => setFlowMonth('2026-07', '2026-09'));
    render(<MobileFlowCategories {...(({ ...pageProps(), flow: designFlow() }) as unknown as CategoriesProps)} />);
    expect(document.querySelector('.fl-m-cats-foot .v')).toHaveTextContent('—');
  });
});
