import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api';
import { NOTICE_MS, useLedger } from '../useLedger';

describe('useLedger', () => {
  it('does not commit a request after the ledger becomes inactive', async () => {
    let resolveFirst: ((value: string) => void) | undefined;
    let calls = 0;
    const fetcher = (signal?: AbortSignal) => {
      calls += 1;
      return new Promise<string>((resolve, reject) => {
        resolveFirst = resolve;
        signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    };

    const { result, rerender } = renderHook(
      ({ active }: { active: boolean }) => useLedger('交易紀錄', fetcher, active),
      { initialProps: { active: true } },
    );

    await waitFor(() => expect(calls).toBe(1));
    rerender({ active: false });
    await act(async () => {
      resolveFirst?.('stale');
      await Promise.resolve();
    });

    expect(result.current.data).toBeNull();
  });

  it('重抓失敗時保留上一份資料，只多一個錯誤（不把已經顯示的列清掉）', async () => {
    let fail = false;
    const fetcher = async () => {
      if (fail) throw new ApiError('無法連線到後端，請確認後端已啟動');
      return { rows: [1, 2, 3] };
    };
    const { result } = renderHook(() => useLedger('支出流水', fetcher, true));
    await waitFor(() => expect(result.current.data).toEqual({ rows: [1, 2, 3] }));
    fail = true;
    await act(async () => {
      await result.current.reload();
    });
    expect(result.current.data).toEqual({ rows: [1, 2, 3] });
    expect(result.current.error).toBe('無法連線到後端，請確認後端已啟動');
    fail = false;
    await act(async () => {
      await result.current.reload();
    });
    expect(result.current.error).toBe('');
  });

  describe('提示', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('幾秒後自己消失；換一句會重新計時', () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useLedger('交易紀錄', async () => 'x', false));
      act(() => result.current.setNotice('已刪除紀錄（持股與現金未還原）。'));
      expect(result.current.notice).toBe('已刪除紀錄（持股與現金未還原）。');
      act(() => vi.advanceTimersByTime(NOTICE_MS - 1_000));
      act(() => result.current.setNotice('已記錄換匯／轉帳，現金餘額已更新。'));
      act(() => vi.advanceTimersByTime(NOTICE_MS - 1_000));
      expect(result.current.notice).toBe('已記錄換匯／轉帳，現金餘額已更新。');
      act(() => vi.advanceTimersByTime(1_000));
      expect(result.current.notice).toBe('');
    });

    it('離開用到這本帳的畫面（active → false）就清掉', async () => {
      const { result, rerender } = renderHook(({ active }: { active: boolean }) => useLedger('交易紀錄', async () => 'x', active), {
        initialProps: { active: true },
      });
      await waitFor(() => expect(result.current.data).toBe('x'));
      act(() => result.current.setNotice('已刪除紀錄（持股與現金未還原）。'));
      rerender({ active: false });
      expect(result.current.notice).toBe('');
      rerender({ active: true });
      expect(result.current.notice).toBe('');
    });
  });
});
