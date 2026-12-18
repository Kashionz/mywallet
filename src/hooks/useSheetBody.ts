import { useEffect, useRef, useState } from 'react';

/** 往下拉超過這麼多（px）才算「拖面板」，之前都可能只是手抖 */
const PULL_SLOP = 8;

/** 從這些東西上往下拉不算拖面板：輸入框在選字，清單自己會捲 */
const KEEP = 'input, textarea, select, [contenteditable], .rec-stock-list';

/**
 * 底部彈出的內容區，兩件事：
 *
 * 1. **捲動邊緣**：上面／下面還有內容時在卡片寫 `data-top`／`data-more`，樣式才畫淡出。
 *    一直畫著的話，沒得捲的短內容（確認框、新增帳戶）最後一張卡會蒙一層灰。
 * 2. **拉下來關**：內容已經在最頂端時往下拉，接手成拖面板（原生 App 的手感）。瀏覽器在
 *    第一個 touchmove 就決定這一趟是不是捲動，所以要用非被動的監聽把它擋下來，
 *    之後的 pointermove 才會繼續送給拖曳。
 *
 * 回傳 callback ref（理由同 `useSheetViewport`：節點在 Portal 裡，第二輪才掛上）。
 */
export function useSheetBody(enabled: boolean, onPull: (e: PointerEvent) => void, startsElsewhere: (target: EventTarget | null) => boolean) {
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const latest = useRef({ onPull, startsElsewhere });
  latest.current = { onPull, startsElsewhere };

  useEffect(() => {
    const card = node?.parentElement;
    if (!enabled || !node || !card) return;

    const edges = () => {
      card.toggleAttribute('data-top', node.scrollTop > 1);
      card.toggleAttribute('data-more', node.scrollHeight - node.clientHeight - node.scrollTop > 1);
    };
    edges();
    node.addEventListener('scroll', edges, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(edges);
    const watch = () => {
      ro?.disconnect();
      ro?.observe(node);
      for (const child of node.children) ro?.observe(child);
    };
    watch();
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(watch);
    mo?.observe(node, { childList: true });

    let pull: { x: number; y: number; started: boolean } | null = null;
    let pointer: PointerEvent | null = null;
    const onPointer = (e: PointerEvent) => {
      pointer = e;
    };
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      const target = e.target as Element;
      pull =
        t && e.touches.length === 1 && node.scrollTop <= 0 && !target.closest(KEEP) && !latest.current.startsElsewhere(target)
          ? { x: t.clientX, y: t.clientY, started: false }
          : null;
    };
    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!pull || !t) return;
      const dx = t.clientX - pull.x;
      const dy = t.clientY - pull.y;
      if (!pull.started && (dy <= 0 || Math.abs(dx) > dy || !e.cancelable)) {
        pull = null;
        return;
      }
      e.preventDefault();
      if (!pull.started && dy > PULL_SLOP && pointer) {
        pull.started = true;
        latest.current.onPull(pointer);
      }
    };
    const onEnd = () => {
      pull = null;
    };
    node.addEventListener('pointermove', onPointer, { passive: true });
    node.addEventListener('touchstart', onStart, { passive: true });
    node.addEventListener('touchmove', onMove, { passive: false });
    node.addEventListener('touchend', onEnd);
    node.addEventListener('touchcancel', onEnd);

    return () => {
      node.removeEventListener('scroll', edges);
      ro?.disconnect();
      mo?.disconnect();
      node.removeEventListener('pointermove', onPointer);
      node.removeEventListener('touchstart', onStart);
      node.removeEventListener('touchmove', onMove);
      node.removeEventListener('touchend', onEnd);
      node.removeEventListener('touchcancel', onEnd);
      card.removeAttribute('data-top');
      card.removeAttribute('data-more');
    };
  }, [enabled, node]);

  return setNode;
}

/**
 * 送出被擋下來時，把第一個出錯的欄位帶到眼前並給它焦點。錯誤畫在欄位旁邊，捲在下面按
 * 「儲存」的人看不到，會以為按了沒反應。
 */
export function revealFirstError(body: HTMLElement) {
  const bad = Array.from(body.querySelectorAll<HTMLElement>('[aria-invalid="true"]')).find((el) => el.getClientRects().length > 0);
  if (!bad) return;
  const target = bad.getAttribute('role') === 'radiogroup' ? (bad.querySelector<HTMLElement>('[role="radio"][tabindex="0"]') ?? bad) : bad;
  target.focus({ preventScroll: true });
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // 焦點進來時 useSheetViewport 會先捲一次（nearest）；排在它後面才不會被蓋掉
  requestAnimationFrame(() => requestAnimationFrame(() => (bad.closest('.fm-field') ?? bad).scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' })));
}
