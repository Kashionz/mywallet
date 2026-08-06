import { useEffect, useState } from 'react';

/** 手機版面斷點。CSS 必須用同一值，禁止漂移。 */
export const MOBILE_QUERY = '(max-width: 720px)';

/**
 * 訂閱 `matchMedia`。
 *
 * 首幀固定 `false`（當桌面），避免 SSR／水合與「先 flash 成手機再變桌面」。
 * 真正結果在 effect 裡同步。
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia(query);
    const sync = () => setMatches(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, [query]);

  return matches;
}

export function useIsMobile(): boolean {
  return useMediaQuery(MOBILE_QUERY);
}
