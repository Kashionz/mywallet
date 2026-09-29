import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CardTransactionsModal from '../CardTransactionsModal';
import { api } from '../../api';
import type { CardTransaction, CardTransactionsResponse, Liability } from '../../types';

const liability = { id: 'lia-1', kind: 'card', institution: '玉山銀行信用卡', currency: 'TWD' } as Liability;

const tx = (over: Partial<CardTransaction>): CardTransaction => ({
  id: over.id ?? 'x',
  date: '2026-01-05',
  time: null,
  postingDate: '2026-01-07',
  merchant: '全聯福利中心',
  amount: 1280,
  currency: 'TWD',
  foreignAmount: null,
  foreignCurrency: null,
  card: '1204',
  status: 'posted',
  ...over,
});

const response = (over: Partial<CardTransactionsResponse> = {}): CardTransactionsResponse => ({
  ok: true,
  linked: true,
  source: 'esun',
  label: '玉山銀行信用卡',
  supported: true,
  fetchedAt: Date.now() / 1000 - 120,
  partial: false,
  items: [
    tx({ id: 'a', date: '2026-01-20', time: '08:15', postingDate: null, merchant: 'LINEPAY*咖啡', amount: 85, status: 'unposted', blocked: '未入帳，入帳後再匯入' }),
    tx({ id: 'b', date: '2026-01-06', merchant: '退貨', amount: -500, blocked: '退款不匯入' }),
    tx({ id: 'c', possibleDuplicate: true }),
    tx({ id: 'd', date: '2025-12-30', merchant: 'AMAZON', amount: 3200, foreignAmount: 99.5, foreignCurrency: 'USD' }),
  ],
  categories: ['其他', '餐飲聚會'],
  ...over,
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('CardTransactionsModal', () => {
  it('lists transactions by month, filters unposted and searches merchants', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'cardTransactions').mockResolvedValue(response());
    render(<CardTransactionsModal liability={liability} onClose={vi.fn()} onOpenCashSync={vi.fn()} />);

    const jan = await screen.findByRole('region', { name: '2026 年 1 月' });
    expect(within(jan).getAllByRole('listitem')).toHaveLength(3);
    expect(within(jan).getByText('NT$865')).toBeInTheDocument(); // 85 − 500 + 1,280
    expect(within(jan).getByText('未入帳')).toBeInTheDocument();
    expect(screen.getByText('USD 99.50')).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: '未入帳 1' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText(/未入帳合計/)).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: '可匯入 2' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(2);

    await user.click(screen.getByRole('radio', { name: '全部 4' }));
    await user.type(screen.getByRole('searchbox', { name: '搜尋商店' }), 'amazon');
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('AMAZON')).toBeInTheDocument();
  });

  it('imports ticked rows with a category; month tick skips rows that look already recorded', async () => {
    const user = userEvent.setup();
    const onImported = vi.fn();
    vi.spyOn(api, 'cardTransactions').mockResolvedValue(response());
    const imp = vi.spyOn(api, 'importCardTransactions').mockResolvedValue({
      ok: true,
      imported: 1,
      skipped: 0,
      remaining: 0,
      error: null,
      fetchedAt: 1,
      partial: false,
      items: response().items.map((t) => (t.id === 'd' ? { ...t, imported: true } : t)),
    });
    render(<CardTransactionsModal liability={liability} onClose={vi.fn()} onOpenCashSync={vi.fn()} onImported={onImported} />);
    await screen.findByRole('region', { name: '2026 年 1 月' });
    // 未入帳、退款沒有勾選框
    expect(screen.queryByRole('checkbox', { name: /LINEPAY/ })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /退貨/ })).toBeNull();
    // 1 月唯一能匯入的那筆「收支可能已記」：沒有月份全選，要自己勾
    expect(screen.queryByRole('checkbox', { name: '勾選 2026 年 1 月 可匯入的消費' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: /全聯福利中心/ })).not.toBeChecked();
    expect(screen.getByText('收支可能已記')).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: '勾選 2025 年 12 月 可匯入的消費' }));
    expect(screen.getByRole('checkbox', { name: /AMAZON/ })).toBeChecked();
    await user.selectOptions(screen.getByRole('combobox', { name: '匯入的分類' }), '餐飲聚會');
    await user.click(screen.getByRole('button', { name: '匯入 1 筆到收支' }));
    expect(imp).toHaveBeenCalledWith('lia-1', ['d'], '餐飲聚會');
    expect(await screen.findByText(/已匯入 1 筆到收支/)).toBeInTheDocument();
    expect(onImported).toHaveBeenCalledWith(1);
    expect(screen.getByText('已匯入')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /AMAZON/ })).toBeNull();
  });

  it('a half-finished import says how many made it', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'cardTransactions').mockResolvedValue(response());
    vi.spyOn(api, 'importCardTransactions').mockResolvedValue({
      ok: false, imported: 1, skipped: 0, remaining: 1, error: '連不上雲端', fetchedAt: 1, partial: false, items: response().items,
    });
    render(<CardTransactionsModal liability={liability} onClose={vi.fn()} onOpenCashSync={vi.fn()} />);
    await user.click(await screen.findByRole('checkbox', { name: /AMAZON/ }));
    await user.click(screen.getByRole('checkbox', { name: /全聯福利中心/ }));
    await user.click(screen.getByRole('button', { name: '匯入 2 筆到收支' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('已匯入 1 筆，還有 1 筆沒寫進去（連不上雲端）');
  });

  it('explains when nothing has been fetched yet and offers a query', async () => {
    const user = userEvent.setup();
    const openSync = vi.fn();
    vi.spyOn(api, 'cardTransactions').mockResolvedValue(response({ fetchedAt: null, items: [] }));
    render(<CardTransactionsModal liability={liability} onClose={vi.fn()} onOpenCashSync={openSync} />);
    expect(await screen.findByText(/還沒有刷卡明細/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '重新查詢' }));
    expect(openSync).toHaveBeenCalled();
  });

  it('says so when the bank has no transaction feed', async () => {
    vi.spyOn(api, 'cardTransactions').mockResolvedValue(response({ source: 'esun', supported: false, items: [] }));
    render(<CardTransactionsModal liability={liability} onClose={vi.fn()} onOpenCashSync={vi.fn()} />);
    expect(await screen.findByText(/只抓得到帳單金額/)).toBeInTheDocument();
  });

  it('shows a load error as an alert', async () => {
    vi.spyOn(api, 'cardTransactions').mockRejectedValue(new Error('無法連線到後端'));
    render(<CardTransactionsModal liability={liability} onClose={vi.fn()} onOpenCashSync={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('無法連線到後端');
  });
});
