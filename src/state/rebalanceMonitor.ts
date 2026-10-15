import { useCallback, useSyncExternalStore } from 'react';
import { RISK_KEYS, type CapRule, type MonitorConfig } from '../selectors/rebalanceMonitor';

/**
 * 再平衡監控的設定（底線、類別目標、警戒上限、分幾個月）。
 *
 * 跟主題、密度一樣是這台電腦的顯示偏好，存 localStorage；不寫進後端的目標配置
 * （那一套含現金 %、會影響「投資 › 目標配置」與後端的再平衡建議，刻度不同）。
 * 沒存過 = null，由畫面用「後端目標換算 / 預設值」補。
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

/** 讀回來的東西逐欄檢查；壞掉（手改、舊版）就當沒存過，不讓畫面拿到 NaN */
export function parseMonitor(raw: string | null): MonitorConfig | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    const t = o.targets as Record<string, unknown> | undefined;
    const targets = t ? Object.fromEntries(RISK_KEYS.map((k) => [k, num(t[k], 0, 100)])) : null;
    const stockCap = cap(o.stockCap);
    const cryptoCap = cap(o.cryptoCap);
    const driftBand = num(o.driftBand, 0, 100);
    const dcaMonths = num(o.dcaMonths, 1, 60);
    const reserveFloor = o.reserveFloor === null ? null : num(o.reserveFloor, 0, 1e12);
    if (!targets || RISK_KEYS.some((k) => targets[k] == null) || !stockCap || !cryptoCap) return null;
    if (driftBand == null || dcaMonths == null || (o.reserveFloor !== null && reserveFloor == null)) return null;
    return {
      reserveFloor,
      targets: targets as MonitorConfig['targets'],
      stockCap,
      cryptoCap,
      driftBand,
      dcaMonths,
    };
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
