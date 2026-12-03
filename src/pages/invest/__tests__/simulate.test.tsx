import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { setTotalsHidden } from '../../../privacy';
import type { Snapshot } from '../../../types';
import { WealthSimulationWidget } from '../SimulatePage';

afterEach(cleanup);

const snap = (): Snapshot =>
  ({
    stocks: [
      { id: 'a', symbol: '009816', name: '凱基台灣TOP50', market: 'TSE', category: 'stock', currency: 'TWD', isEtf: true, shares: 1000, avgCost: 10.5, marketValue: 300_000, unrealized: 12_000, unrealizedPct: 4.17, hasLivePrice: true, lots: [] },
      { id: 'b', symbol: 'VT', name: 'Vanguard Total World', market: 'US', category: 'usStock', currency: 'USD', isEtf: true, shares: 20, avgCost: 110, marketValue: 250_000, unrealized: -3_000, unrealizedPct: -1.2, hasLivePrice: true, lots: [] },
    ],
    cash: [{ id: 'x', institution: '永豐', currency: 'TWD', amount: 400_000, rate: 1, twdValue: 400_000, note: '' }],
    liabilities: [{ id: 'l', kind: 'loan', monthlyPayment: 4903, termMonths: 46, fxRate: 1 }],
    totals: { total: 950_000, stockMarketValue: 550_000 },
    fx: { rates: {} },
  }) as unknown as Snapshot;

describe('投資 › 模擬（桌機）', () => {
  it('期末預估是頁面摘要列的主數字，四個次要數字；沒有舊的 KPI 方塊', () => {
    render(<WealthSimulationWidget snap={snap()} fixedMonthlyExpense={10_000} fixedLoaded />);
    const summary = screen.getByRole('region', { name: '10 年後預估總市值' });
    expect(summary.querySelector('.ps-value')).toHaveTextContent(/^NT\$[\d,]+$/);
    const captions = [...summary.querySelectorAll('.ps-stat dt')].map((dt) => dt.textContent);
    expect(captions).toEqual(['累積投入本金', expect.stringMatching(/^複利淨獲利 /), '較維持現狀多創造', '複利黃金交叉']);
    expect(document.querySelector('.sim-kpi')).toBeNull();
    expect(screen.getByRole('group', { name: '成長曲線' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '假設' })).toBeInTheDocument();
  });

  it('動過滑桿才有「重設為現況」，按下去回到現況', () => {
    render(<WealthSimulationWidget snap={snap()} fixedMonthlyExpense={10_000} fixedLoaded />);
    expect(screen.queryByRole('button', { name: '重設為現況' })).toBeNull();
    fireEvent.change(screen.getByLabelText('模擬年數'), { target: { value: '20' } });
    expect(screen.getByRole('region', { name: '20 年後預估總市值' })).toBeInTheDocument();
    fireEvent.click(within(document.querySelector<HTMLElement>('.ps-actions')!).getByRole('button', { name: '重設為現況' }));
    expect(screen.getByRole('region', { name: '10 年後預估總市值' })).toBeInTheDocument();
  });

  it('隱藏總資產：主數字與金額類的次要數字都遮住', () => {
    setTotalsHidden(true);
    try {
      render(<WealthSimulationWidget snap={snap()} fixedMonthlyExpense={10_000} fixedLoaded />);
      const summary = screen.getByRole('region', { name: '10 年後預估總市值' });
      expect(summary.querySelector('.ps-value')).not.toHaveTextContent(/\d/);
      expect(summary.querySelectorAll('.ps-stat dd')[0]).not.toHaveTextContent(/\d/);
    } finally {
      setTotalsHidden(false);
    }
  });
});
