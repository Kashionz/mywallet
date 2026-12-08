import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { designData } from '../../../../e2e/fixtures/design-data';
import { sliceHistory } from '../../../../e2e/fixtures/backend-logic';
import { OverviewSkeleton, SkeletonRows } from '../../../components/wb/Skeleton';
import { resetHoldingAmountsHiddenForTests, setHoldingAmountsHidden } from '../../../privacy';
import { rangeDef, trendSeries } from '../../../selectors/history';
import TrendChart from '../TrendChart';
import type { TrendState } from '../useTrend';

const series = trendSeries(sliceHistory(designData.history.points, rangeDef('90D').days).points, '90D');
const trend: TrendState = { range: '90D', setRange: vi.fn(), series, seriesRange: '90D', error: '' };
const trades = designData.trades!.trades;

afterEach(() => resetHoldingAmountsHiddenForTests());

describe('走勢圖的交易標註', () => {
  it('區間內的交易各一個點；沒給交易（或還沒讀到）就不畫', () => {
    const { container, rerender } = render(<TrendChart variant="hero" trend={trend} trades={trades} />);
    expect(container.querySelectorAll('.ov-mark')).toHaveLength(7);
    expect(container.querySelectorAll('.ov-mark.sell')).toHaveLength(1);
    // 點只是裝飾，內容由讀數講
    expect(container.querySelector('.ov-marks')).toHaveAttribute('aria-hidden', 'true');
    rerender(<TrendChart variant="hero" trend={trend} trades={null} />);
    expect(container.querySelectorAll('.ov-mark')).toHaveLength(0);
  });

  it('方向鍵停在有交易的那天：讀數（role=status）寫出記錄了什麼，用詞是「記錄」', () => {
    const { container } = render(<TrendChart variant="hero" trend={trend} trades={trades} />);
    const plot = container.querySelector('.ov-plot') as HTMLElement;
    // 最後一天 9/22 → 9/21 → 9/18（買進台積電）
    fireEvent.keyDown(plot, { key: 'ArrowLeft' });
    expect(screen.getByRole('status')).not.toHaveTextContent('記錄');
    fireEvent.keyDown(plot, { key: 'ArrowLeft' });
    expect(screen.getByRole('status')).toHaveTextContent('9/18 記錄買進 2330 台積電 100 股');
    expect(container.querySelector('.ov-mark.on')).not.toBeNull();
  });

  it('持股只看 %：不寫股數', () => {
    setHoldingAmountsHidden(true);
    const { container } = render(<TrendChart variant="hero" trend={trend} trades={trades} />);
    const plot = container.querySelector('.ov-plot') as HTMLElement;
    fireEvent.keyDown(plot, { key: 'ArrowLeft' });
    fireEvent.keyDown(plot, { key: 'ArrowLeft' });
    expect(screen.getByRole('status').querySelector('.ov-tip-trade')).toHaveTextContent(/^9\/18 記錄買進 2330 台積電$/);
  });
});

describe('骨架載入', () => {
  it('外層 role=status aria-busy，螢幕閱讀器只聽到一句；灰塊 aria-hidden', () => {
    render(<OverviewSkeleton />);
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(status).toHaveTextContent(/^載入中…$/);
    expect(status.querySelectorAll('.sk').length).toBeGreaterThan(3);
    expect([...status.querySelectorAll('.sk')].every((el) => el.getAttribute('aria-hidden') === 'true')).toBe(true);
  });

  it('表格列：預設 4 列、說「讀取中…」', () => {
    const { container } = render(<SkeletonRows />);
    expect(screen.getByRole('status')).toHaveTextContent(/^讀取中…$/);
    expect(container.querySelectorAll('.sk-row')).toHaveLength(4);
  });
});
