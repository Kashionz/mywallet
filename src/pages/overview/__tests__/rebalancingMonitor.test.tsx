import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_MONITOR } from '../../../selectors/rebalanceMonitor';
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

/** 後端設了目標：台股 20、海外股 30、加密 5、現金 45（佔總資產） */
const withTargets = (): Snapshot => ({
  ...snap(),
  rebalance: { enabled: true, band: 5, targets: { stock: 20, usStock: 30, crypto: 5, cash: 45 }, rows: [] },
});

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

  it('沒有自己的類別目標與偏離表：只有停利建議與閒置資金', () => {
    render(<RebalancingMonitor snap={snap()} fixedMonthlyExpense={0} />);
    expect(screen.getByRole('heading', { name: '再平衡監控' })).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText(/類別偏離/)).toBeNull();
  });

  it('沒設目標配置：閒置資金照樣算，但不分配，指到投資 › 目標配置', () => {
    render(<RebalancingMonitor snap={snap()} fixedMonthlyExpense={0} />);
    expect(screen.getByText('尚未設定目標配置')).toBeInTheDocument();
    expect(screen.getByText('尚可投入').nextElementSibling).toHaveTextContent('NT$500,000');
    expect(screen.queryByLabelText('分幾個月投入')).toBeNull();
    expect(screen.getByText(/到「投資 › 目標配置」設定後/)).toBeInTheDocument();
  });

  it('閒置資金照後端目標分：只補到目標，其餘留在現金', () => {
    render(<RebalancingMonitor snap={withTargets()} fixedMonthlyExpense={0} />);
    expect(screen.getByText(/^依目標配置 海外股／全球部位 30% · 台股部位 20% · 加密貨幣 5%$/)).toBeInTheDocument();
    expect(screen.getByLabelText('分幾個月投入')).toHaveValue('6');
    // 台股目標 20% = 200k，現值 150k → 缺 50k；VT 剛好、BTC 剛好 → 共投入 50k，剩 450k
    expect(screen.getByText(/剩下 NT\$450,000 留在現金/)).toBeInTheDocument();
  });

  it('舊版存的設定（含類別目標）讀得回來：底線照用，目標改用後端的', () => {
    localStorage.setItem(
      'mywallet.rebalanceMonitor',
      JSON.stringify({
        ...DEFAULT_MONITOR,
        basis: 'risk',
        targets: { us_equity: 60, tw_equity: 33, crypto: 7 },
        driftBand: 5,
        reserveFloor: 100_000,
      }),
    );
    resetMonitorConfigForTests();
    render(<RebalancingMonitor snap={withTargets()} fixedMonthlyExpense={0} />);
    expect(screen.getByText('尚可投入').nextElementSibling).toHaveTextContent('NT$400,000');
    expect(screen.getByText(/^依目標配置 海外股／全球部位 30%/)).toBeInTheDocument();
  });

  it('設定：沒有類別目標欄位；賣回到高於上限擋下；改底線後存進 localStorage', async () => {
    const user = userEvent.setup();
    render(<RebalancingMonitor snap={withTargets()} fixedMonthlyExpense={0} />);
    await user.click(screen.getByRole('button', { name: '監控設定' }));
    const form = screen.getByRole('form', { name: '再平衡監控設定' });
    expect(within(form).queryByLabelText(/海外股／全球部位/)).toBeNull();
    const restore = within(form).getByLabelText(/個股賣回到/);
    await user.clear(restore);
    await user.type(restore, '20');
    expect(within(form).getByRole('alert')).toHaveTextContent('不能高於警戒上限');
    await user.click(within(form).getByRole('button', { name: '儲存' }));
    expect(localStorage.getItem('mywallet.rebalanceMonitor')).toBeNull();

    await user.clear(restore);
    await user.type(restore, '10');
    await user.type(within(form).getByLabelText(/底線金額/), '487257');
    await user.click(within(form).getByRole('button', { name: '儲存' }));
    const stored = JSON.parse(localStorage.getItem('mywallet.rebalanceMonitor')!);
    expect(stored.reserveFloor).toBe(487_257);
    expect(stored).not.toHaveProperty('targets');
    expect(screen.getByText('尚可投入').nextElementSibling).toHaveTextContent('NT$12,743');
  });
});
