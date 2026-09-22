import { useEffect, useRef, useState } from 'react';
import { isAbortError } from '../../api';

export interface PreviewState<T> {
  /**
   * **這一份 body 的**試算結果。body 變了而新的結果還沒回來時是 `null` ——
   * 上一次的數字不能留在畫面上：買進切到賣出的那一刻，會出現買進的金額配上
   * 賣出的正負號與 0 稅。
   */
  pv: T | null;
  /** 試算失敗的訊息（空字串 = 沒有失敗） */
  pvErr: string;
  /** 有一筆試算在路上（可以顯示「試算中…」而不是看起來像壞了的 `—`） */
  pending: boolean;
}

/**
 * 防抖的後端試算（`/api/trades/preview`、`/api/fx-transfers/preview`、
 * `/api/repayments/preview`）。三個表單共用同一套行為：
 *
 * - `body` 是 `null`（還湊不成一筆試算）→ 清空結果與錯誤。
 * - `body` 變了 → 取消上一筆（`AbortController`，不是只把結果丟掉）、重新防抖。
 * - 失敗 → `pvErr` 有值，呼叫端負責講出來。**不要安靜地變成 `—`**，否則畫面會叫
 *   使用者去填他已經填好的欄位。
 *
 * 結果跟著產生它的那份 body 一起記（JSON 相等才採用）。呼叫端的 body 請用
 * `useMemo` 組，而且**不要**放進不影響試算的欄位（例如備註），否則打字就會重送。
 */
export function usePreview<T>(
  body: Record<string, unknown> | null,
  fetcher: (body: Record<string, unknown>, signal: AbortSignal) => Promise<T>,
  delayMs = 220,
): PreviewState<T> {
  const key = body ? JSON.stringify(body) : '';
  // 送出的是最新的那份；effect 只靠 key 決定「要不要重送」
  const latest = useRef<Record<string, unknown> | null>(body);
  latest.current = body;
  const fetch = useRef(fetcher);
  fetch.current = fetcher;

  const [state, setState] = useState<{ key: string; pv: T | null; err: string }>({
    key: '',
    pv: null,
    err: '',
  });

  useEffect(() => {
    if (!key) {
      setState({ key: '', pv: null, err: '' });
      return;
    }
    let alive = true;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      const sent = latest.current;
      if (!sent) return;
      void fetch
        .current(sent, ctrl.signal)
        .then((r) => {
          if (alive) setState({ key, pv: r, err: '' });
        })
        .catch((e: unknown) => {
          // 自己取消的那一筆不是錯誤
          if (!alive || isAbortError(e)) return;
          setState({ key, pv: null, err: e instanceof Error && e.message ? e.message : '試算失敗' });
        });
    }, delayMs);
    return () => {
      alive = false;
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, [key, delayMs]);

  const fresh = Boolean(key) && state.key === key;
  return {
    pv: fresh ? state.pv : null,
    pvErr: fresh ? state.err : '',
    pending: Boolean(key) && !fresh,
  };
}
