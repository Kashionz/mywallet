import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resetHoldingAmountsHiddenForTests,
  resetTotalsHiddenForTests,
  setHoldingAmountsHidden,
  setTotalsHidden,
} from '../../privacy';
import AnimatedNumber, { DELTA_HOLD_MS } from '../AnimatedNumber';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetTotalsHiddenForTests();
  resetHoldingAmountsHiddenForTests();
});

const delta = () => screen.queryByTestId('amount-delta');

describe('AnimatedNumber 變化標籤', () => {
  it('預設關閉：值變了也不畫標籤，DOM 跟以前一樣只有一個 span', () => {
    const { container, rerender } = render(<AnimatedNumber value={1000} />);
    rerender(<AnimatedNumber value={2000} />);
    expect(delta()).toBeNull();
    expect(container.querySelectorAll('span')).toHaveLength(1);
  });

  it('首次渲染沒有標籤；值變了才淡入差額，幾秒後收掉', () => {
    const { container, rerender } = render(<AnimatedNumber value={1000} delta />);
    expect(delta()).toBeNull();

    rerender(<AnimatedNumber value={2234} delta />);
    expect(delta()).toHaveAttribute('data-delta', '+NT$1,234');
    // 標籤的字不進數字的 textContent（讀總額文字的地方只拿到金額）
    expect(container.textContent).not.toContain('+');
    expect(delta()).toHaveClass('neutral');
    expect(delta()).toHaveAttribute('aria-hidden', 'true');

    act(() => {
      vi.advanceTimersByTime(DELTA_HOLD_MS + 10);
    });
    expect(delta()).toBeNull();
  });

  it('標籤還在時又變：差額從這一波開始前的值累計，並重新計時', () => {
    const { rerender } = render(<AnimatedNumber value={1000} delta />);
    rerender(<AnimatedNumber value={1500} delta />);
    act(() => {
      vi.advanceTimersByTime(DELTA_HOLD_MS - 500);
    });
    rerender(<AnimatedNumber value={800} delta />);
    expect(delta()).toHaveAttribute('data-delta', '−NT$200');

    act(() => {
      vi.advanceTimersByTime(DELTA_HOLD_MS - 500);
    });
    expect(delta()).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(delta()).toBeNull();
  });

  it('key 重掛（換成另一個量）不算變動', () => {
    const { rerender } = render(<AnimatedNumber key="a" value={1000} delta />);
    rerender(<AnimatedNumber key="b" value={9000} delta />);
    expect(delta()).toBeNull();
  });

  it('pnl 用漲跌色，其他量中性', () => {
    const { rerender } = render(<AnimatedNumber value={1000} delta deltaTone="pnl" />);
    rerender(<AnimatedNumber value={900} delta deltaTone="pnl" />);
    expect(delta()).toHaveClass('down');
  });

  it('隱藏總資產或持股只看 % 開著時，標籤絕不畫出金額', () => {
    const { rerender } = render(<AnimatedNumber value={1000} delta />);
    act(() => setTotalsHidden(true));
    rerender(<AnimatedNumber value={5000} delta />);
    expect(delta()).toBeNull();
    expect(document.body).not.toHaveTextContent('NT$4,000');

    act(() => setTotalsHidden(false));
    act(() => setHoldingAmountsHidden(true));
    rerender(<AnimatedNumber value={6000} delta />);
    expect(delta()).toBeNull();
  });
});
