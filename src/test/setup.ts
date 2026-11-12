import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { installMatchMedia } from './viewport';

// jsdom 沒有 matchMedia，任何用到 useIsMobile() 的元件一 render 就會丟
// TypeError。預設當桌機：目前所有 media query 都是 max-width，一律不成立。
// 要測手機版面用 `mockViewport('mobile')`（src/test/viewport.ts）。
if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  installMatchMedia('desktop');
}

// Radix FocusScope（Dialog／AlertDialog）卸載時會排一個 setTimeout(0) 去
// dispatch `new CustomEvent(...)`。若測試檔最後一個測試結束時視窗還開著，
// cleanup() 卸載後那個計時器可能在 vitest 拆掉 jsdom 環境之後才觸發，這時
// 全域 CustomEvent 已換回 Node 的版本，jsdom 拒收 → Uncaught TypeError，
// 測試全過但 vitest 仍 exit 1。每個測試結束都先卸載、再讓出一個 macrotask
// 把這類計時器沖掉（同為 0ms 的 Node 計時器依排程順序觸發）。
// vitest 預設 hooks 依 stack 順序執行，這裡會在各測試檔自己的 afterEach 之後跑。
// 開著假計時器時 Radix 的 setTimeout 也是假的，不會在環境拆掉後觸發，不必等。
// 回歸測試：src/test/radixTeardown.test.tsx。
afterEach(async () => {
  cleanup();
  if (!vi.isFakeTimers()) await new Promise((resolve) => setTimeout(resolve, 0));
});
