import '@testing-library/jest-dom/vitest';
import { installMatchMedia } from './viewport';

// jsdom 沒有 matchMedia，任何用到 useIsMobile() 的元件一 render 就會丟
// TypeError。預設當桌機：目前所有 media query 都是 max-width，一律不成立。
// 要測手機版面用 `mockViewport('mobile')`（src/test/viewport.ts）。
if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  installMatchMedia('desktop');
}
