import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, LOGIN_TIMEOUT_MS, READ_TIMEOUT_MS, TDCC_CONNECT_TIMEOUT_MS, TIMEOUT_MESSAGE } from '../api';

/** 永遠不回應、但會照 signal 中止的 fetch（後端卡住） */
function hangingFetch() {
  return vi.fn((_url: string, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      // 瀏覽器的 fetch 被中止時丟的是 name = AbortError 的錯誤
      init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    });
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** 後端位址與「是不是雲端殼」第一次要非同步查（之後有快取）：先用真時鐘跑一次 */
async function warmUp() {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  await api.health();
  vi.unstubAllGlobals();
}

describe('讀取類請求的逾時', () => {
  for (const method of ['binanceStatus', 'binancePlan'] as const) {
    it(`${method}：幣安讀取卡住時結束等待，不自動重試`, async () => {
      await warmUp();
      vi.useFakeTimers();
      const fetch = hangingFetch();
      vi.stubGlobal('fetch', fetch);
      const pending = api[method]();
      const settled = expect(pending).rejects.toThrow(TIMEOUT_MESSAGE);
      await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS + 1);
      await settled;
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  }

  it('後端卡住：過了逾時變成「後端沒有回應」的 ApiError，不會一直等下去', async () => {
    await warmUp();
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    const p = api.snapshot();
    const settled = expect(p).rejects.toThrow(TIMEOUT_MESSAGE);
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS + 1);
    await settled;
    await expect(p).rejects.toBeInstanceOf(ApiError);
  });

  it('呼叫端自己中止（離開頁面）：照舊是 AbortError，不是逾時', async () => {
    await warmUp();
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    const controller = new AbortController();
    const p = api.trades(0, '', controller.signal);
    const settled = expect(p).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    await settled;
  });

  it('準時回來的請求不受影響', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ trades: [], summary: {} }), { status: 200 })),
    );
    await expect(api.trades()).resolves.toMatchObject({ trades: [] });
  });
});

describe('券商登入逾時', () => {
  it('SDK 不返回時，登入請求會結束等待', async () => {
    await warmUp();
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    const pending = api.loginSinopac({});
    const settled = expect(pending).rejects.toThrow(TIMEOUT_MESSAGE);
    await vi.advanceTimersByTimeAsync(LOGIN_TIMEOUT_MS + 1);
    await settled;
  });
});

describe('集保登入逾時', () => {
  it('集保沒有回應時，連線請求會結束等待', async () => {
    await warmUp();
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    const pending = api.tdccConnect('A123456789', 'pw');
    const settled = expect(pending).rejects.toThrow(TIMEOUT_MESSAGE);
    await vi.advanceTimersByTimeAsync(TDCC_CONNECT_TIMEOUT_MS + 1);
    await settled;
  });
});
