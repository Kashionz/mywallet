import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAST_VISIT_KEY, resetLastVisitForTests } from '../../../lastVisit';
import { resetTotalsHiddenForTests, setTotalsHidden } from '../../../privacy';
import SinceLastVisit from '../parts/SinceLastVisit';

const AT = new Date(2026, 11, 7, 21, 30).toISOString();
const seed = (netWorth: number, at = AT) => localStorage.setItem(LAST_VISIT_KEY, JSON.stringify({ netWorth, at }));
const stored = () => JSON.parse(localStorage.getItem(LAST_VISIT_KEY) ?? 'null') as { netWorth: number } | null;

describe('SinceLastVisit：自上次查看', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 9, 0));
    resetLastVisitForTests();
    resetTotalsHiddenForTests();
  });
  afterEach(() => {
    vi.useRealTimers();
    resetLastVisitForTests();
    resetTotalsHiddenForTests();
  });

  it('跟上次的值比；畫面上的「上次」整個工作階段不變（寫入不影響）', () => {
    seed(1_000_000);
    const { container, rerender } = render(<SinceLastVisit netWorth={1_012_345} />);
    expect(container.querySelector('.slv')).toHaveTextContent('自上次查看 +NT$12,345 · 12/07 21:30');

    // 5 秒後寫入目前的值
    act(() => vi.advanceTimersByTime(5_000));
    expect(stored()?.netWorth).toBe(1_012_345);

    // 輪詢換了數字：比較的對象仍是上次（不是剛寫進去的值）
    rerender(<SinceLastVisit netWorth={1_020_000} />);
    expect(container.querySelector('.slv')).toHaveTextContent('自上次查看 +NT$20,000');
  });

  it('卸載（離開總覽）時立刻寫入', () => {
    seed(1_000_000);
    const { unmount } = render(<SinceLastVisit netWorth={1_000_500} />);
    unmount();
    expect(stored()?.netWorth).toBe(1_000_500);
  });

  it('還沒有淨資產（載入中）不寫、不顯示', () => {
    seed(1_000_000);
    const { container, unmount } = render(<SinceLastVisit netWorth={null} />);
    expect(container.querySelector('.slv')).toBeNull();
    act(() => vi.advanceTimersByTime(10_000));
    unmount();
    expect(stored()?.netWorth).toBe(1_000_000);
  });

  it('沒有上次紀錄 → 不顯示', () => {
    const { container } = render(<SinceLastVisit netWorth={1_000_000} />);
    expect(container.querySelector('.slv')).toBeNull();
  });

  it('隱藏總資產 → 不顯示', () => {
    seed(1_000_000);
    setTotalsHidden(true);
    render(<SinceLastVisit netWorth={1_012_345} />);
    expect(screen.queryByText(/自上次查看/)).toBeNull();
  });

  it('差額四捨五入是 0 → 不顯示', () => {
    seed(1_000_000);
    const { container } = render(<SinceLastVisit netWorth={1_000_000.3} />);
    expect(container.querySelector('.slv')).toBeNull();
  });
});
