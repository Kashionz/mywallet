import { useRef } from 'react';

/**
 * 表單打開之後有沒有被改過（跟第一次 render 的值比）。給 `Modal` 的 `dirty`：手機誤觸遮罩
 * 或往下甩一下，填到一半的東西不能就這樣消失。只放打字打出來的欄位 —— 點一下就能重選的
 * （分類、日期、帳戶）不值得為它攔人。
 */
export function useDirty(values: readonly unknown[]): boolean {
  const now = JSON.stringify(values);
  const first = useRef(now);
  return now !== first.current;
}
