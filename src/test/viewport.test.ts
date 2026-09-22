import { renderHook, act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useIsMobile } from '../hooks/useMediaQuery';
import { evaluateMediaQuery, installMatchMedia, mockViewport } from './viewport';

afterEach(() => installMatchMedia('desktop'));

describe('matchMedia 假件', () => {
  it('setup 預設裝好桌機版，手機 media query 不成立', () => {
    expect(typeof window.matchMedia).toBe('function');
    expect(window.matchMedia('(max-width: 720px)').matches).toBe(false);
    expect(window.matchMedia('(max-width: 1040px)').matches).toBe(false);
  });

  it('只認寬度條件，其他特性一律不成立', () => {
    expect(evaluateMediaQuery('(max-width: 720px)', 390)).toBe(true);
    expect(evaluateMediaQuery('(min-width: 721px) and (max-width: 1040px)', 800)).toBe(true);
    expect(evaluateMediaQuery('(min-width: 721px) and (max-width: 1040px)', 1320)).toBe(false);
    expect(evaluateMediaQuery('(prefers-color-scheme: dark)', 390)).toBe(false);
  });

  it('mockViewport 切換寬度並通知監聽者', () => {
    mockViewport('desktop');
    const mq = window.matchMedia('(max-width: 720px)');
    const listener = vi.fn();
    mq.addEventListener('change', listener);

    expect(mockViewport('mobile')).toEqual({ width: 390, height: 844 });
    expect(window.innerWidth).toBe(390);
    expect(mq.matches).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    mq.removeEventListener('change', listener);
    mockViewport('desktop');
    expect(mq.matches).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('useIsMobile 跟著 mockViewport 走', () => {
    mockViewport('mobile');
    const { result } = renderHook(() => useIsMobile());
    expect(result.current).toBe(true);
    act(() => {
      mockViewport('desktop');
    });
    expect(result.current).toBe(false);
  });

  it('spec 自己塞的 stub 會被 mockViewport 換掉', () => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation(() => ({ matches: false, addEventListener: vi.fn() })),
    });
    mockViewport('mobile');
    expect(window.matchMedia('(max-width: 720px)').matches).toBe(true);
  });
});
