import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetMonitorConfigForTests, setMonitorConfig } from '../../../state/rebalanceMonitor';
import type { Snapshot } from '../../../types';
import RebalancingMonitor from '../RebalancingMonitor';

const snap = (): Snapshot =>
  ({
    stocks: [
      { id: 'vt', symbol: 'VT', name: 'Vanguard Total World', market: 'US', category: 'usStock', isEtf: true, shares: 100, marketValue: 300_000, netProceeds: 300_000, hasLivePrice: true },
      { id: '2345', symbol: '2345', name: '智邦', market: 'TSE', category: 'stock', isEtf: false, shares: 100, marketValue: 150_000, netProceeds: 148_500, hasLivePrice: true },
      { id: 'btc', symbol: 'BTC', name: 'Bitcoin', market: 'CRYPTO', category: 'crypto', isEtf: false, shares: 0.05, marketValue: 50_000, netProceeds: 50_000, hasLivePrice: true },
    ],
    cash: [{ id: 'c', institution: '永豐', currency: 'TWD', amount: 500_000, rate: 1, twdValue: 500_000, note: '' }],
    liabilities: [],
    totals: { total: 1_000_000, stockMarketValue: 500_000 },
    rebalance: { enabled: false, band: 5, targets: { stock: 70, cash: 30 }, rows: [] },
    fx: { rates: {} },
  }) as unknown as Snapshot;

beforeEach(() => {
  setMonitorConfig(null);
});

afterEach(() => {
  cleanup();
  setMonitorConfig(null);
  resetMonitorConfigForTests();
});

describe('RebalancingMonitor', () => {
  it('個股超過 10%：停利 badge、建議股數與轉入 VT', () => {
    render(<RebalancingMonitor snap={snap()} fixedMonthlyExpense={0} />);
    const alerts = screen.getByRole('list', { name: '停利建議' });
    const card = within(alerts).getByRole('listitem');
    expect(within(card).getByText('再平衡停利')).toBeInTheDocument();
    expect(card).toHaveTextContent('2345 智邦');
    // 每股 1,500，超出 50,000 → 34 股；實收 50,490 → VT（每股 3,000）16 股
    expect(card).toHaveTextContent('建議賣出 34 股');
    expect(card).toHaveTextContent('轉入 VT 約 16 股');
  });

  it('閒置資金：底線自動（沒有固定支出 = 0）→ 全部可投入，分 6 個月', () => {
    render(<RebalancingMonitor snap={snap()} fixedMonthlyExpense={0} />);
    expect(screen.getByText('尚可投入').nextElementSibling).toHaveTextContent('NT$500,000');
    expect(screen.getByLabelText('分幾個月投入')).toHaveValue('6');
  });

  it('設定：加總不是 100 擋下；改底線後存進 localStorage', async () => {
    const user = userEvent.setup();
    render(<RebalancingMonitor snap={snap()} fixedMonthlyExpense={0} />);
    await user.click(screen.getByRole('button', { name: '監控設定' }));
    const form = screen.getByRole('form', { name: '再平衡監控設定' });
    const us = within(form).getByLabelText(/美股／全球部位/);
    await user.clear(us);
    await user.type(us, '50');
    expect(within(form).getByRole('alert')).toHaveTextContent('加總要是 100');
    await user.click(within(form).getByRole('button', { name: '儲存' }));
    expect(localStorage.getItem('mywallet.rebalanceMonitor')).toBeNull();

    await user.clear(us);
    await user.type(us, '60');
    await user.type(within(form).getByLabelText(/底線金額/), '487257');
    await user.click(within(form).getByRole('button', { name: '儲存' }));
    expect(JSON.parse(localStorage.getItem('mywallet.rebalanceMonitor')!).reserveFloor).toBe(487_257);
    expect(screen.getByText('尚可投入').nextElementSibling).toHaveTextContent('NT$12,743');
  });
});
