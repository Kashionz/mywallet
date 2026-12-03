import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

/** 側欄寬度（px）。拖到比 COLLAPSE_AT 窄就收成只剩圖示的窄軌 */
export const SIDEBAR_DEFAULT = 232;
export const SIDEBAR_MIN = 180;
export const SIDEBAR_MAX = 320;
export const SIDEBAR_COMPACT = 68;
const COLLAPSE_AT = 140;
/** 拖曳中寬度連續變化；窄到這裡以下就先用窄軌的排版（只剩圖示），放手再吸附 */
const COMPACT_LAYOUT_AT = 124;
const KEY = 'mywallet.sidebarWidth';

const clamp = (w: number) => Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, w)));

/** 存下來的寬度；壞值或讀不到就用預設 */
function load(): number {
  try {
    const n = Number(localStorage.getItem(KEY));
    if (n === SIDEBAR_COMPACT) return n;
    if (Number.isFinite(n) && n > 0) return clamp(n);
  } catch {
    /* 停用儲存時用預設 */
  }
  return SIDEBAR_DEFAULT;
}

function save(w: number): void {
  try {
    localStorage.setItem(KEY, String(w));
  } catch {
    /* 忽略 */
  }
}

/**
 * 可拖曳的側欄寬度。寬度寫在 `:root` 的 `--sb-w`（殼層 grid 的第一欄讀它）。
 *
 * - 拖曳：拉側欄右緣；放手時比 COLLAPSE_AT 窄就收成窄軌，否則夾在 MIN～MAX。
 * - 鍵盤：分隔線可聚焦，←／→ 每次 16px，Home 收成窄軌，End 最寬，Enter 回預設。
 * - 雙擊分隔線：回預設寬度。
 */
export function useSidebarWidth() {
  const [width, setWidth] = useState(load);
  const drag = useRef<{ x: number; w: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    document.documentElement.style.setProperty('--sb-w', `${width}px`);
  }, [width]);

  // 拖曳中關掉殼層的寬度過渡（要跟手）；放手後過渡回來
  useEffect(() => {
    const root = document.documentElement;
    if (dragging) root.dataset.sbResizing = '';
    else delete root.dataset.sbResizing;
  }, [dragging]);

  const commit = useCallback((w: number) => {
    const next = w < COLLAPSE_AT ? SIDEBAR_COMPACT : clamp(w);
    setWidth(next);
    save(next);
  }, []);

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, w: width };
    setDragging(true);
  };

  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    const raw = d.w + (e.clientX - d.x);
    // 拖動中連續跟手（不跳格）；放手時 commit 再吸附到窄軌或 MIN～MAX，那一段有過渡
    setWidth(Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_COMPACT, raw))));
  };

  const onPointerUp = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setDragging(false);
    e.currentTarget.releasePointerCapture(e.pointerId);
    commit(d.w + (e.clientX - d.x));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const base = width === SIDEBAR_COMPACT ? SIDEBAR_MIN - 16 : width;
    if (e.key === 'ArrowLeft') commit(width === SIDEBAR_COMPACT ? SIDEBAR_COMPACT : base - 16 < SIDEBAR_MIN ? SIDEBAR_COMPACT : base - 16);
    else if (e.key === 'ArrowRight') commit(base + 16);
    else if (e.key === 'Home') commit(SIDEBAR_COMPACT);
    else if (e.key === 'End') commit(SIDEBAR_MAX);
    else if (e.key === 'Enter') commit(SIDEBAR_DEFAULT);
    else return;
    e.preventDefault();
  };

  return {
    width,
    compact: width <= COMPACT_LAYOUT_AT,
    dragging,
    handleProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
      onKeyDown,
      onDoubleClick: () => commit(SIDEBAR_DEFAULT),
    },
  };
}
