/**
 * 畫面上的金額遮罩（只是遮住，不影響任何資料與計算）。UI 偏好，存這台電腦的
 * localStorage（跟主題、密度一樣），重開 App 會記得。
 *
 * - 「隱藏總資產」：在別人看得到螢幕的場合，把總額類的大數字換成「••••••」。
 *   第二欄與手機 hero 的眼睛共用這一份狀態；桌機總覽與持股 hero 也跟著遮罩。
 * - 「持股只看 %」：持股的市值、股數與未實現損益金額遮起來，損益只留報酬率。
 *   在設定 › 持股金額切換。
 */

import { useSyncExternalStore } from 'react';

function flagStore(key: string) {
  const read = (): boolean => {
    try {
      return localStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  };
  let value = read();
  const listeners = new Set<() => void>();
  const set = (next: boolean): void => {
    value = next;
    try {
      if (next) localStorage.setItem(key, '1');
      else localStorage.removeItem(key);
    } catch {
      /* 私密視窗之類存不了：這次開著的期間照樣有效 */
    }
    listeners.forEach((l) => l());
  };
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const use = (): boolean => useSyncExternalStore(subscribe, () => value, () => value);
  return { set, use, get: () => value };
}

const totals = flagStore('mywallet.hideTotals');
const holdingAmounts = flagStore('mywallet.hideHoldingAmounts');

export const setTotalsHidden = totals.set;
export const useTotalsHidden = totals.use;

/** 持股的市值與未實現損益金額是否遮起來（損益只留 %） */
export const setHoldingAmountsHidden = holdingAmounts.set;
export const useHoldingAmountsHidden = holdingAmounts.use;
export const holdingAmountsHidden = holdingAmounts.get;

/** 測試用：回到預設（顯示），並清掉存的值 */
export function resetTotalsHiddenForTests(): void {
  setTotalsHidden(false);
}

export function resetHoldingAmountsHiddenForTests(): void {
  setHoldingAmountsHidden(false);
}
