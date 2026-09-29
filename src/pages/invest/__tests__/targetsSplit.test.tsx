import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import TargetsSplit, { TargetBar } from '../../../components/wb/TargetsSplit';
import { goalText } from '../../../selectors/rebalance';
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
    expect(hint.textContent).toBe('台股超配 3.6pp。賣出約 NT$68,680 台股轉入現金即可回到 70 / 30。');
    const bold = [...hint.querySelectorAll('b')].map((b) => [b.textContent, b.className]);
    expect(bold).toEqual([
      ['3.6pp', ''],
      ['NT$68,680', 'num'],
    ]);
  });

  it('現金超配：寫「投入台股」而不是「賣出」', () => {
    const r = rebalance();
    render(<TargetBar row={{ ...r.rows[1]!, driftPct: 3.62, action: 'reduce' }} current="26.4%" />);
    expect(screen.getByText('超配 +3.6pp · 投入台股 NT$68,680')).toBeInTheDocument();
  });

  it('偏離 3.65：hero、目標條、建議句子都寫 3.7pp；兩條的比重加起來 100%', () => {
    const r = rebalance();
    // 台股 73.65% 的邊界：以前目標條 toFixed 成 +3.6pp、hero 寫 +3.7pp，比重 73.7% + 26.4%
    r.rows[0] = { ...r.rows[0]!, current: 736_500, currentPct: 73.65, driftPct: 3.65 };
    r.rows[1] = { ...r.rows[1]!, current: 263_500, currentPct: 26.35, driftPct: -3.65 };
    const { container } = render(<TargetsSplit rebalance={r} title="目標偏離" />);
    const gaps = [...container.querySelectorAll('.tg-row .g')].map((g) => g.textContent);
    expect(gaps[0]).toBe('超配 +3.7pp · 賣出 NT$68,680');
    expect(gaps[1]).toBe('低配 −3.7pp');
    expect(container.querySelector('.tg-hint b')!.textContent).toBe('3.7pp');
    const pcts = [...container.querySelectorAll('.tg-row .p')].map((p) => p.firstChild!.textContent!.trim());
    expect(pcts).toEqual(['73.7%', '26.3%']);
  });

  it('目標比例文字', () => {
    expect(goalText(rebalance())).toBe('70 / 30');
  });
});
