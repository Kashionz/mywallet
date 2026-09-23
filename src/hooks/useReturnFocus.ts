import { useCallback, useState } from 'react';

const DIALOG = '[role="dialog"], [role="alertdialog"]';

/**
 * 一串對話框（個股明細 → 記一筆、交易明細 → 刪除確認）最早是哪顆鈕打開的。
 *
 * 從對話框裡轉開另一個時，轉開它的那顆鈕（明細裡的「賣出」）會跟著舊對話框一起
 * 不見；新的那個關掉時，焦點該回到最早打開這一串的地方（持股列），而不是 body。
 */
let chainOrigin: HTMLElement | null = null;
let chainOriginKey: string | null = null;

/** 打開對話框那一刻記下的：先回 `primary`，它不在了才回 `fallback` */
export interface FocusOrigin {
  primary: HTMLElement | null;
  fallback: HTMLElement | null;
  /**
   * 起點的穩定名字（`data-focus-key`，例如 `stock:<id>`、`record`）。跨過 720px 時
   * 整個殼層會換掉，原本那顆鈕跟著卸掉 —— 用名字在新殼層裡找「同一個」起點。
   */
  key: string | null;
}

const FOCUS_KEY = '[data-focus-key]';
const keyOf = (el: Element | null): string | null => el?.closest(FOCUS_KEY)?.getAttribute('data-focus-key') ?? null;

/** 用名字在目前畫面上找起點；找不到就回記一筆的入口（FAB／窄軌 ＋），再不行回內容區 */
function byKey(key: string | null): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const find = (k: string) =>
    Array.from(document.querySelectorAll<HTMLElement>(FOCUS_KEY)).find((el) => el.getAttribute('data-focus-key') === k) ??
    null;
  return (key ? find(key) : null) ?? find('record') ?? document.querySelector<HTMLElement>('main[tabindex]');
}

/**
 * 打開對話框之前焦點在哪裡（關閉時要回去的地方）。
 *
 * - 一般按鈕：就是它（同時記成這一串的起點）。
 * - 「⋯」選單裡的項目：選單關掉那一刻項目就不見了，改回選單的觸發鈕
 *   （Radix 的選單內容用 `aria-labelledby` 指向觸發鈕）。
 * - 另一個對話框裡的按鈕，有兩種情況，關閉時才分得出來：
 *   - **巢狀**（同步視窗上再開確認框）：那顆鈕還在 → 回它。
 *   - **轉開**（個股明細換成記一筆）：那顆鈕跟著舊對話框不見了 → 回這一串的起點。
 * - 焦點在 body（例如程式直接開的）：都是 null，交給 Radix 的預設行為。
 */
export function focusOrigin(): FocusOrigin {
  const none = { primary: null, fallback: null, key: null };
  if (typeof document === 'undefined') return none;
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || el === document.body) return none;
  if (el.closest(DIALOG)) {
    const fallback = chainOrigin?.isConnected ? chainOrigin : null;
    return { primary: el, fallback, key: chainOriginKey };
  }
  const menu = el.closest('[role="menu"]');
  const triggerId = menu?.getAttribute('aria-labelledby');
  const trigger = triggerId ? document.getElementById(triggerId) : null;
  chainOrigin = trigger ?? el;
  chainOriginKey = keyOf(chainOrigin);
  return { primary: chainOrigin, fallback: null, key: chainOriginKey };
}

/** 關掉的這個之外，畫面上還開著的對話框 */
function otherDialogs(closing: EventTarget | null): Element[] {
  return Array.from(document.querySelectorAll(DIALOG)).filter(
    (el) => el !== closing && !(closing instanceof Node && el.contains(closing)),
  );
}

/**
 * 給 Radix `Dialog.Content` / `AlertDialog.Content` 的 `onCloseAutoFocus`：關閉後
 * 焦點回到打開它的那顆鈕。
 *
 * Radix 只會回到 `Dialog.Trigger`，而這個 App 的對話框都是由狀態（`Pending`）
 * 打開、沒有 Trigger —— 不處理的話鍵盤使用者按 Esc 之後焦點掉到 body，要從頁首
 * 重新 Tab 過來。觸發鈕已經不在畫面上（例如刪掉的那一列）時照 Radix 的預設。
 *
 * 還有別的對話框開著時：
 * - 要回去的鈕就在那個對話框裡（巢狀的確認框關掉）→ 回去，焦點留在還開著的那個裡面。
 * - 否則（轉開：舊的關掉、新的已經掛上）**不要**把焦點搶回背景的觸發鈕 —— 那會把
 *   焦點拉到新對話框外面，新對話框的焦點鎖也拉不回來。
 */
export function useReturnFocus(): (event: Event) => void {
  // 第一次 render 時焦點還在觸發鈕上（Radix 的焦點鎖在 effect 裡才搬進對話框）
  const [origin] = useState(focusOrigin);
  return useCallback(
    (event: Event) => {
      // 原本那顆鈕不在了（刪掉的那一列、或跨過 720px 整個殼層換掉）：用名字找新殼層裡
      // 同一個起點；有記名字才找（程式直接開的、焦點本來在 body 的，照 Radix 的預設）
      const target = origin.primary?.isConnected
        ? origin.primary
        : origin.fallback?.isConnected
          ? origin.fallback
          : origin.key
            ? byKey(origin.key)
            : null;
      const others = otherDialogs(event.target);
      if (others.length > 0) {
        event.preventDefault();
        if (target && others.some((d) => d.contains(target))) target.focus();
        return;
      }
      if (target) {
        event.preventDefault();
        target.focus();
      }
    },
    [origin],
  );
}
