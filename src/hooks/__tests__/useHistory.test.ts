import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import type { History } from '../../types';
import { useHistory } from '../useHistory';

const history = (count: number): History => ({
  points: [],
  count,
  firstDate: null,
  lastDate: null,
  change: null,
  changePct: null,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useHistory', () => {
  it('依天數抓，revision 變了才重抓', async () => {
    const spy = vi.spyOn(api, 'history').mockImplementation(async (days = 0) => history(days));
    const { result, rerender } = renderHook(({ days, rev }) => useHistory(days, rev), {
      initialProps: { days: 90, rev: 'a' },
    });
    await waitFor(() => expect(result.current.data?.count).toBe(90));
    expect(spy).toHaveBeenLastCalledWith(90, expect.any(AbortSignal));

    rerender({ days: 90, rev: 'a' });
    expect(spy).toHaveBeenCalledTimes(1);

    rerender({ days: 90, rev: 'b' });
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    rerender({ days: 30, rev: 'b' });
    await waitFor(() => expect(result.current.data?.count).toBe(30));
  });

  it('換區間時 abort 舊的請求，慢回來的舊資料不會蓋掉新的', async () => {
    const signals: AbortSignal[] = [];
    const resolvers: ((h: History) => void)[] = [];
    vi.spyOn(api, 'history').mockImplementation(
      (_days, signal) =>
        new Promise<History>((resolve) => {
          signals.push(signal!);
          resolvers.push(resolve);
        }),
    );
    const { result, rerender } = renderHook(({ days }) => useHistory(days, ''), { initialProps: { days: 90 } });
    await waitFor(() => expect(signals).toHaveLength(1));
    rerender({ days: 30 });
    await waitFor(() => expect(signals).toHaveLength(2));
    expect(signals[0]!.aborted).toBe(true);

    resolvers[1]!(history(30));
    await waitFor(() => expect(result.current.data?.count).toBe(30));
    resolvers[0]!(history(90));
    await Promise.resolve();
    expect(result.current.data?.count).toBe(30);
  });

  it('enabled=false 時不抓', () => {
    const spy = vi.spyOn(api, 'history').mockResolvedValue(history(1));
    renderHook(() => useHistory(90, '', false));
    expect(spy).not.toHaveBeenCalled();
  });

  it('失敗時給錯誤訊息，保留上一次的資料', async () => {
    const spy = vi.spyOn(api, 'history').mockResolvedValueOnce(history(90));
    const { result, rerender } = renderHook(({ rev }) => useHistory(90, rev), { initialProps: { rev: 'a' } });
    await waitFor(() => expect(result.current.data?.count).toBe(90));
    spy.mockRejectedValueOnce(new Error('連不上後端'));
    rerender({ rev: 'b' });
    await waitFor(() => expect(result.current.error).toBe('連不上後端'));
    expect(result.current.data?.count).toBe(90);
  });
});
