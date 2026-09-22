import { useCallback, useState } from 'react';

/**
 * 打開對話框之前焦點在哪裡（關閉時要回去的地方）。
 *
 * - 一般按鈕：就是它。
 * - 「⋯」選單裡的項目：選單關掉那一刻項目就不見了，改回選單的觸發鈕
 *   （Radix 的選單內容用 `aria-labelledby` 指向觸發鈕）。
 * - 焦點在 body（例如程式直接開的）：null，交給 Radix 的預設行為。
 */
export function focusOrigin(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || el === document.body) return null;
  const menu = el.closest('[role="menu"]');
  const triggerId = menu?.getAttribute('aria-labelledby');
  const trigger = triggerId ? document.getElementById(triggerId) : null;
  return trigger ?? el;
}

/**
 * 給 Radix `Dialog.Content` / `AlertDialog.Content` 的 `onCloseAutoFocus`：關閉後
 * 焦點回到打開它的那顆鈕。
 *
 * Radix 只會回到 `Dialog.Trigger`，而這個 App 的對話框都是由狀態（`Pending`）
 * 打開、沒有 Trigger —— 不處理的話鍵盤使用者按 Esc 之後焦點掉到 body，要從頁首
 * 重新 Tab 過來。觸發鈕已經不在畫面上（例如刪掉的那一列）時照 Radix 的預設。
 */
export function useReturnFocus(): (event: Event) => void {
  // 第一次 render 時焦點還在觸發鈕上（Radix 的焦點鎖在 effect 裡才搬進對話框）
  const [origin] = useState(focusOrigin);
  return useCallback(
    (event: Event) => {
      if (origin && origin.isConnected) {
        event.preventDefault();
        origin.focus();
      }
    },
    [origin],
  );
}
