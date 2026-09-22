import { useSyncExternalStore } from 'react';
import { isoMonth } from '../../../selectors/dates';

/**
 * 收支群組正在看哪個月。流水（桌機左卡＋右卡、手機「流水」）與手機「分類」
 * 共用同一份：在流水翻到 8 月再切到分類，看到的是 8 月的分類。
 *
 * 放在模組層而不是 App：只有收支群組用得到，App 不需要知道有這回事
 * （跟圓環檢視不同，那個是跨群組的）。不存 localStorage —— 重開 App
 * 回到本月是刻意的。
 *
 * 存的是「使用者選的月」；null = 本月。翻回本月時存回 null，所以 App 開著
 * 跨過月底時，沒動過的人會自動跟到新的一個月。
 */
let picked: string | null = null;
const listeners = new Set<() => void>();

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

const snapshot = () => picked;

export function setFlowMonth(month: string | null, current: string = isoMonth(new Date())): void {
  const next = month === current ? null : month;
  if (next === picked) return;
  picked = next;
  for (const fn of listeners) fn();
}

/** 測試用：回到「本月」 */
export function resetFlowMonth(): void {
  setFlowMonth(null);
}

/** `[正在看的月, 本月, 換月]` */
export function useFlowMonth(now: Date = new Date()): [string, string, (month: string) => void] {
  const current = isoMonth(now);
  const value = useSyncExternalStore(subscribe, snapshot, snapshot);
  return [value ?? current, current, (month: string) => setFlowMonth(month, current)];
}
