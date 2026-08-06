import { useCallback, useState } from 'react';

export interface PointerBind {
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onClick: () => void;
}

/**
 * 滑鼠 hover 與觸控 tap 共用的「目前聚焦」狀態。
 *
 * - 桌面：enter 設 focus，leave 清掉
 * - 觸控：沒有可靠 leave，click 切換（同一 key 再點取消）
 */
export function usePointerFocus<T extends string | number>() {
  const [focus, setFocus] = useState<T | null>(null);

  const clear = useCallback(() => setFocus(null), []);

  const bind = useCallback(
    (key: T): PointerBind => ({
      onMouseEnter: () => setFocus(key),
      onMouseLeave: () => setFocus(null),
      onClick: () => setFocus((prev) => (prev === key ? null : key)),
    }),
    [],
  );

  return { focus, setFocus, clear, bind };
}
