import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useLedger } from '../useLedger';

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
});
