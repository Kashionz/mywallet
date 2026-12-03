import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { WealthSimulationWidget } from '../../invest/SimulatePage';
import type { Snapshot } from '../../../types';
import AllocationWidget from '../AllocationWidget';
import { setTotalsHidden } from '../../../privacy';

afterEach(cleanup);

const snap = (): Snapshot =>
  ({
    stocks: [
      { id: 'a', symbol: '009816', name: '凱基台灣TOP50', market: 'TSE', category: 'stock', currency: 'TWD', isEtf: true, shares: 1000, avgCost: 10.5, marketValue: 300_000, unrealized: 12_000, unrealizedPct: 4.17, hasLivePrice: true, lots: [] },
      { id: 'b', symbol: 'VT', name: 'Vanguard Total World', market: 'US', category: 'usStock', currency: 'USD', isEtf: true, shares: 20, avgCost: 110, marketValue: 250_000, unrealized: -3_000, unrealizedPct: -1.2, hasLivePrice: true, lots: [] },
    ],
    cash: [
      { id: 'x', institution: '永豐', currency: 'TWD', amount: 400_000, rate: 1, twdValue: 400_000, note: '' },
      { id: 'y', institution: '永豐', currency: 'JPY', amount: 230_000, rate: 0.217, twdValue: 50_000, note: '' },
    ],
    liabilities: [{ id: 'l', kind: 'loan', monthlyPayment: 4903, termMonths: 46, fxRate: 1 }],
    totals: { total: 1_000_000, stockMarketValue: 550_000 },
    fx: { rates: {} },
  }) as unknown as Snapshot;

describe('AllocationWidget', () => {
  it('預設展開比例最大的類別；點圖例換類別，再點一次收起回到總資產', async () => {
    const user = userEvent.setup();
    render(<AllocationWidget snap={snap()} />);
    const donut = screen.getByRole('img', { name: /資產配置：/ });
    // 台幣現金 400,000 是最大的一類
    expect(within(donut).getByText('台幣現金', { selector: '.alloc-c-k' })).toBeInTheDocument();
    expect(within(donut).getByText('NT$400,000')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: '台幣現金' })).toBeInTheDocument();

    const legend = screen.getByRole('list', { name: '類別' });
    await user.click(within(legend).getByRole('button', { name: /外幣現金/ }));
    expect(within(donut).getByText('外幣現金', { selector: '.alloc-c-k' })).toBeInTheDocument();
    expect(await screen.findByText('JPY 230,000.00')).toBeInTheDocument();

    await user.click(within(legend).getByRole('button', { name: /外幣現金/ }));
    expect(within(donut).getByText('總資產', { selector: '.alloc-c-k' })).toBeInTheDocument();
    expect(within(donut).getByText('NT$1,000,000')).toBeInTheDocument();
  });

  it('不套「隱藏總資產」', () => {
    setTotalsHidden(true);
    try {
      render(<AllocationWidget snap={snap()} />);
      expect(screen.queryByText('••••••')).toBeNull();
      expect(within(screen.getByRole('list', { name: '類別' })).getByText('NT$400,000')).toBeInTheDocument();
    } finally {
      setTotalsHidden(false);
    }
  });

  it('切換視角後回到預設（最大的類別）', async () => {
    const user = userEvent.setup();
    render(<AllocationWidget snap={snap()} />);
    await user.click(screen.getByRole('button', { name: '已投資' }));
    const donut = screen.getByRole('img', { name: /資產配置：/ });
    expect(within(donut).getByText('台股部位', { selector: '.alloc-c-k' })).toBeInTheDocument();
  });

  it('已投資：現金類別消失，權重以持股為 100%', async () => {
    const user = userEvent.setup();
    render(<AllocationWidget snap={snap()} />);
    await user.click(screen.getByRole('button', { name: '已投資' }));
    const legend = screen.getByRole('list', { name: '類別' });
    expect(within(legend).queryByRole('button', { name: /現金/ })).toBeNull();
    expect(within(legend).getByRole('button', { name: /台股部位/ })).toHaveTextContent('54.5%');
  });
});

describe('WealthSimulationWidget', () => {
  it('帶入現況預設值，四張 KPI 都有數字；學貸接力開關可用', () => {
    render(<WealthSimulationWidget mobile snap={snap()} fixedMonthlyExpense={10_000} fixedLoaded />);
    expect(screen.getByText('期末預估總市值', { selector: '.sim-kpi-k' })).toBeInTheDocument();
    expect(screen.getByText('累積投入本金', { selector: '.sim-kpi-k' })).toBeInTheDocument();
    expect(screen.getByText('較維持現狀多創造', { selector: '.sim-kpi-k' })).toBeInTheDocument();
    expect(screen.getByText('複利黃金交叉年', { selector: '.sim-kpi-k' })).toBeInTheDocument();
    // 400,000 − 6 ×（10,000 + 4,903）= 310,582 → 310,000
    expect(screen.getByLabelText('閒置資金投入')).toHaveValue('310000');
    expect(screen.getByText(/第 47 個月起/)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: '貸款結清現金流接力' })).toBeEnabled();
  });
});
