import { useCallback, useSyncExternalStore } from 'react';
import type { CapRule, MonitorConfig } from '../selectors/rebalanceMonitor';

/**
 * 再平衡監控的設定（預備金底線、單一標的警戒、分幾個月投入）。
 *
 * 跟主題、密度一樣是這台電腦的顯示偏好，存 localStorage。**類別目標不在這裡** ——
 * 只有後端那一份（投資 › 目標配置）。沒存過 = null，由畫面用預設值補。
 */

const KEY = 'mywallet.rebalanceMonitor';

const num = (v: unknown, min: number, max: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null;

function cap(v: unknown): CapRule | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const trigger = num(o.trigger, 0, 100);
  const restore = num(o.restore, 0, 100);
  return trigger != null && restore != null ? { trigger, restore } : null;
}

/**
 * 讀回來的東西逐欄檢查；壞掉（手改）就當沒存過，不讓畫面拿到 NaN。
 * 舊版還存了 targets／basis／driftBand（這張卡以前有自己的類別目標）：直接忽略，
 * 其他欄位照讀，使用者設過的底線與警戒不會因為改版不見。
 */
export function parseMonitor(raw: string | null): MonitorConfig | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    const stockCap = cap(o.stockCap);
    const cryptoCap = cap(o.cryptoCap);
    const dcaMonths = num(o.dcaMonths, 1, 60);
    const reserveFloor = o.reserveFloor === null ? null : num(o.reserveFloor, 0, 1e12);
    if (!stockCap || !cryptoCap || dcaMonths == null) return null;
    if (o.reserveFloor !== null && reserveFloor == null) return null;
    return { reserveFloor, stockCap, cryptoCap, dcaMonths };
  } catch {
    return null;
  }
}

function read(): MonitorConfig | null {
  try {
    return parseMonitor(localStorage.getItem(KEY));
  } catch {
    return null;
  }
}

let current = read();
const listeners = new Set<() => void>();

export function setMonitorConfig(next: MonitorConfig | null): void {
  current = next;
  try {
    if (next) localStorage.setItem(KEY, JSON.stringify(next));
    else localStorage.removeItem(KEY);
  } catch {
    /* 存不了：這次開著的期間照樣有效 */
  }
  for (const fn of listeners) fn();
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/** `[已存的設定（沒存過 = null）, 存]`；桌機與手機、兩張卡共用同一份 */
export function useMonitorConfig(): [MonitorConfig | null, (next: MonitorConfig | null) => void] {
  const value = useSyncExternalStore(subscribe, () => current);
  return [value, useCallback((next: MonitorConfig | null) => setMonitorConfig(next), [])];
}

/** 測試用 */
export function resetMonitorConfigForTests(): void {
  current = read();
}
