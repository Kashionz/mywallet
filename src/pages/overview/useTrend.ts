import { useMemo, useRef, useSyncExternalStore } from 'react';
import { useHistory, type HistoryState } from '../../hooks/useHistory';
import { DEFAULT_RANGE, rangeDef, trendSeries, type RangeId, type TrendSeries } from '../../selectors/history';
import type { History } from '../../types';

/*
 * 走勢圖選的區間。放在模組層的小 store 而不是元件 state：
 * 總覽 › 全部 ⇄ 淨值走勢 是兩個不同的畫面（各自掛一個圖），切過去要記得剛剛選的
 * 區間；hero 的第二個 KPI 也跟著這個區間走（設計稿 1Y 時寫「1 年 +19.02%」）。
 * 不進 localStorage —— 重開 App 回到預設 90D 是刻意的。
 */

let current: RangeId = DEFAULT_RANGE;
const listeners = new Set<() => void>();

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export function setTrendRange(next: RangeId): void {
  if (next === current) return;
  current = next;
  for (const fn of listeners) fn();
}

/** 測試用：回到預設 */
export function resetTrendRange(): void {
  setTrendRange(DEFAULT_RANGE);
}

export function useTrendRange(): [RangeId, (next: RangeId) => void] {
  const range = useSyncExternalStore(subscribe, () => current, () => current);
  return [range, setTrendRange];
}

export interface TrendState {
  range: RangeId;
  setRange: (next: RangeId) => void;
  /** 目前畫的那一段；還沒抓到 → null */
  series: TrendSeries | null;
  /**
   * `series` 屬於哪個區間。換區間時新資料還沒回來，先留著舊的那段（圖不會閃成空白），
   * 刻度與「{區間}變化」要照舊資料的區間講，不然會把 1 年的數字標成 30 天。
   */
  seriesRange: RangeId;
  error: string;
}

interface Sources {
  historyRevision: string;
  /** App 已經在抓的 90 天（hero 與側欄共用），90D 時直接用，不重抓 */
  history90: HistoryState;
  trend90: TrendSeries | null;
  enabled: boolean;
}

/**
 * 目前區間的走勢。90D 用 App 已經抓好的那份；其他區間自己抓
 * （`useHistory(days, historyRevision)`，換區間或卸載會 abort 上一個請求）。
 */
export function useTrend({ historyRevision, history90, trend90, enabled }: Sources): TrendState {
  const [range, setRange] = useTrendRange();
  const own = useHistory(rangeDef(range).days, historyRevision, enabled && range !== '90D');

  // own.data 換了的那一刻，就是目前這個區間的回應（舊請求在換區間時已經 abort）
  const tagged = useRef<{ data: History | null; range: RangeId }>({ data: null, range });
  if (own.data !== tagged.current.data) tagged.current = { data: own.data, range };
  const { data, range: dataRange } = tagged.current;

  const ownSeries = useMemo(() => (data ? trendSeries(data.points, dataRange) : null), [data, dataRange]);

  if (range === '90D') {
    return { range, setRange, series: trend90, seriesRange: '90D', error: history90.error };
  }
  if (ownSeries) return { range, setRange, series: ownSeries, seriesRange: dataRange, error: own.error };
  // 第一次換到這個區間、還沒回來：先留著 90 天那段（標著 90D），圖不會閃成空白。
  // 抓失敗就不要拿 90 天的冒充，讓圖講出錯誤。
  if (own.error) return { range, setRange, series: null, seriesRange: range, error: own.error };
  return { range, setRange, series: trend90, seriesRange: '90D', error: '' };
}
