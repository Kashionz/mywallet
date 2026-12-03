/**
 * 記錄使用者「最後是用滑鼠／觸控還是鍵盤」：`<html data-input="pointer|keyboard">`。
 *
 * 用滑鼠點按鈕、分頁、分段時，不要留下焦點外框（使用者要求：點完不要有選取框）；
 * 用鍵盤（Tab、方向鍵…）時一定要看得到焦點在哪 —— 樣式在 20-motion.css。
 * 輸入框不受影響：點進去照樣有主色光圈，知道正在打哪一格。
 */
const NAV_KEYS = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Enter', ' ', 'Escape']);

export function trackInputModality(): void {
  if (typeof window === 'undefined') return;
  const root = document.documentElement;
  const set = (v: 'pointer' | 'keyboard') => {
    if (root.dataset.input !== v) root.dataset.input = v;
  };
  window.addEventListener('pointerdown', () => set('pointer'), true);
  window.addEventListener(
    'keydown',
    (e) => {
      if (NAV_KEYS.has(e.key)) set('keyboard');
    },
    true,
  );
}
