/**
 * 「隱藏總資產」：在別人看得到螢幕的場合，把總額類的大數字換成「••••••」。
 *
 * 只是畫面上遮住，不影響任何資料與計算。UI 偏好，存這台電腦的 localStorage
 * （跟主題、密度一樣），重開 App 會記得。第二欄、總覽 hero、手機 hero 各有
 * 一顆眼睛，共用這一份狀態 —— 按哪一顆都一起變。
 */

import { useSyncExternalStore } from 'react';

const KEY = 'mywallet.hideTotals';

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

let hidden = read();
const listeners = new Set<() => void>();

export function setTotalsHidden(next: boolean): void {
  hidden = next;
  try {
    if (next) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    /* 私密視窗之類存不了：這次開著的期間照樣有效 */
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTotalsHidden(): boolean {
  return useSyncExternalStore(subscribe, () => hidden, () => hidden);
}

/** 測試用：回到預設（顯示），並清掉存的值 */
export function resetTotalsHiddenForTests(): void {
  setTotalsHidden(false);
}
