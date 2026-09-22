import { useEffect, useState } from 'react';

/** 手機版面斷點。CSS 必須用同一值，禁止漂移。 */
export const MOBILE_QUERY = '(max-width: 720px)';

function matches(query: string): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(query).matches
    : false;
}

/**
 * 訂閱 `matchMedia`。
 *
 * 首幀就用真正的結果（這個 App 沒有 SSR）：以前固定先當桌面，手機一打開
 * 會先渲染一次桌機殼層再換成手機，第一頁因此掛載兩次、資料抓兩次。
 */
export function useMediaQuery(query: string): boolean {
  const [state, setState] = useState(() => matches(query));

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const sync = () => setState(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, [query]);

  return state;
}

export function useIsMobile(): boolean {
  return useMediaQuery(MOBILE_QUERY);
}
