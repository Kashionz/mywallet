import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import TargetsSplit, { goalText, TargetBar, targetHint } from '../../../components/wb/TargetsSplit';
import type { Rebalance } from '../../../types';

afterEach(cleanup);

const rebalance = (over: Partial<Rebalance> = {}): Rebalance => ({
  enabled: true,
  band: 2,
  targets: { stock: 70, cash: 30 },
  balanced: false,
  rows: [
    { key: 'stock', label: '台股', current: 1_395_600, currentPct: 73.62, targetPct: 70, targetValue: 1_326_920, drift: 68_680, driftPct: 3.62, action: 'reduce', amount: 68_680 },
    { key: 'cash', label: '現金', current: 500_000, currentPct: 26.38, targetPct: 30, targetValue: 568_680, drift: -68_680, driftPct: -3.62, action: 'add', amount: 68_680 },
  ],
  ...over,
});

describe('TargetsSplit（投資 › 目標配置的調整）', () => {
  it('showStatus=false 不放需調整徽章；預設照舊放', () => {
    const { unmount } = render(<TargetsSplit rebalance={rebalance()} title="類別配置" showStatus={false} />);
    expect(screen.queryByText('需調整')).not.toBeInTheDocument();
    unmount();
    render(<TargetsSplit rebalance={rebalance()} title="目標偏離" />);
    expect(screen.getByText('需調整')).toBeInTheDocument();
  });

  it('建議句子：偏離與金額加粗、金額等寬；字串版不變', () => {
    const { container } = render(<TargetsSplit rebalance={rebalance()} title="類別配置" />);
    const hint = container.querySelector('.tg-hint')!;
    expect(hint).toHaveTextContent(targetHint(rebalance()));
    const bold = [...hint.querySelectorAll('b')].map((b) => [b.textContent, b.className]);
    expect(bold).toEqual([
      ['3.6pp', ''],
      ['68,680', 'num'],
    ]);
  });

  it('現金超配：寫「投入台股」而不是「賣出」', () => {
    const r = rebalance();
    render(<TargetBar row={{ ...r.rows[1]!, driftPct: 3.62, action: 'reduce' }} />);
    expect(screen.getByText('超配 +3.6pp · 投入台股 68,680')).toBeInTheDocument();
  });

  it('目標比例文字', () => {
    expect(goalText(rebalance())).toBe('70 / 30');
  });
});
