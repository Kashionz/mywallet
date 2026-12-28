import { useEffect, useState } from 'react';

/**
 * 底部彈出跟螢幕鍵盤的相處。
 *
 * 手機鍵盤推上來時 `window.innerHeight` **不會變**（那是 layout viewport），
 * 變的是 `visualViewport.height`。什麼都不做的話鍵盤會蓋住面板下半截 ——
 * 正在打字的欄位與「儲存」都在那一截裡。
 *
 * 做法是把定位層的底往上推到鍵盤上緣（`--sheet-kb`），面板高度上限也改成
 * 看得到的那一塊（`--sheet-max`）—— 鍵盤開著時不再留上面那截空白，不然剩下的
 * 一小條裝不下「欄位＋操作列」。
 */

/** 面板最多佔可見區的比例：上面留一小截，看得出還在原本那一頁 */
export const SHEET_RATIO = 0.92;

/**
 * 鍵盤算「開著」的門檻（px）。行動瀏覽器的網址列縮放也會動到 visualViewport，
 * 那種幾十 px 的變化不該讓面板換一種高度。
 */
export const KEYBOARD_MIN = 60;

export interface SheetVars {
  /** 定位層要離開底部多少（＝鍵盤高度） */
  keyboard: number;
  /** 面板的高度上限 */
  maxHeight: number;
}

/**
 * 純算式，方便單獨測：由視窗高與 visualViewport 推出這兩個值。
 *
 * `safeTop` 是瀏海／狀態列的高度（`env(safe-area-inset-top)`）。鍵盤沒開時
 * 面板只佔九成二，上面那截空白讓得過瀏海；**鍵盤開著時上限變成看得到的
 * 那一整塊**，內容夠長的話面板就會頂到 y=0，把手與標題會被瀏海蓋掉。所以鍵盤
 * 那一支要先把安全區扣掉。沒有瀏海的裝置 `safeTop` 是 0，算出來跟以前一樣。
 */
export function sheetViewportVars(
  innerHeight: number,
  viewportHeight: number,
  offsetTop: number,
  safeTop = 0,
): SheetVars {
  const keyboard = Math.max(0, Math.round(innerHeight - viewportHeight - offsetTop));
  const open = keyboard >= KEYBOARD_MIN;
  const maxHeight = open ? viewportHeight - Math.max(0, safeTop) : viewportHeight * SHEET_RATIO;
  return { keyboard, maxHeight: Math.max(0, Math.round(maxHeight)) };
}

/** 看得到的高度一次少了這麼多（px）才算「變矮了」（網址列縮放那種幾十 px 不算） */
export const SHRINK_MIN = 40;

/**
 * 要不要把焦點所在的欄位捲回看得到的地方：
 * - 鍵盤剛推上來（visualViewport 變矮、innerHeight 不變）；
 * - **整個視窗變矮**（分割畫面、拉視窗、把 layout viewport 縮起來讓給鍵盤的 WebView）
 *   —— 這時算出來的鍵盤高度一直是 0，只看鍵盤的話欄位就留在釘住的操作列底下。
 * 其他 resize 不捲，不然會把使用者自己捲到的位置搶走。
 */
export function shouldRevealFocus(
  prev: { keyboard: number; visible: number },
  next: { keyboard: number; visible: number },
): boolean {
  return next.keyboard > prev.keyboard + KEYBOARD_MIN || prev.visible - next.visible > SHRINK_MIN;
}

/**
 * 安全區的上緣。CSS 那邊把 `env(safe-area-inset-top)` 存進 `--sheet-safe-top`
 * （env() 在 JS 裡讀不到，只能經過一個自訂屬性轉手）。讀不出數字（舊瀏覽器不把
 * env() 代換進自訂屬性）就當 0 —— 退回原本的行為，不會比現在差。
 */
function safeAreaTop(el: HTMLElement): number {
  const raw = getComputedStyle(el).getPropertyValue('--sheet-safe-top').trim();
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? n : 0;
}

/**
 * 把上面兩個值寫成定位層的 CSS 變數，並在鍵盤推上來之後把焦點所在的欄位捲回
 * 看得到的地方。
 *
 * 回傳的是 **callback ref**，不是 `useRef` 的物件。物件 ref 在這裡永遠是 null：
 * 定位層住在 `Dialog.Portal` 裡，而 Radix 的 Portal 第一輪 render 回 `null`
 * （它用 `useState(false)` ＋ layout effect 才決定 container），真正掛上去是
 * 第二輪 —— 那時候這個 effect 的相依沒變，不會再跑一次，於是整段鍵盤處理從來
 * 沒有生效過。callback ref 是「節點掛上去的當下」被呼叫的，沒有這個時序問題。
 *
 * `enabled=false`（桌機的置中卡片）時什麼都不做，變數不存在、CSS 用預設值。
 */
export function useSheetViewport(enabled: boolean) {
  const [node, setNode] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = node;
    const vv = typeof window === 'undefined' ? null : window.visualViewport;
    if (!enabled || !el || !vv) return;

    let last = { keyboard: -1, visible: vv.height };
    const sync = () => {
      const { keyboard, maxHeight } = sheetViewportVars(window.innerHeight, vv.height, vv.offsetTop, safeAreaTop(el));
      el.style.setProperty('--sheet-kb', `${keyboard}px`);
      el.style.setProperty('--sheet-max', `${maxHeight}px`);
      // 樣式靠這個把說明文字讓掉：鍵盤開著時剩下的高度只夠放欄位與主鈕
      el.toggleAttribute('data-keyboard', keyboard >= KEYBOARD_MIN);
      // 只在鍵盤剛推上來、或看得到的高度明顯變矮的那一次捲（shouldRevealFocus）
      const next = { keyboard, visible: vv.height };
      if (shouldRevealFocus(last, next)) keepFocusVisible(el);
      last = next;
    };
    // 點到下一個欄位時鍵盤已經開著（不會再 resize），照樣要把它捲出來
    const onFocusIn = () => keepFocusVisible(el);

    sync();
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    // 有些引擎視窗變矮時只發 window 的 resize
    window.addEventListener('resize', sync);
    el.addEventListener('focusin', onFocusIn);
    return () => {
      vv.removeEventListener('resize', sync);
      vv.removeEventListener('scroll', sync);
      window.removeEventListener('resize', sync);
      el.removeEventListener('focusin', onFocusIn);
      el.style.removeProperty('--sheet-kb');
      el.style.removeProperty('--sheet-max');
      el.removeAttribute('data-keyboard');
    };
  }, [enabled, node]);

  return setNode;
}

/** 讓焦點所在的欄位留在可見範圍內（操作列是 sticky 的，不會被蓋掉） */
function keepFocusVisible(root: HTMLElement) {
  requestAnimationFrame(() => {
    const el = document.activeElement;
    if (el instanceof HTMLElement && root.contains(el)) el.scrollIntoView({ block: 'nearest' });
  });
}
