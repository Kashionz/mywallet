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

/**
 * 各區間最近一次成功的回應，連同當時的 `historyRevision`。跟區間一樣放在模組層：
 * 總覽每換一個子分頁，整個畫面（連同 `useTrend`）會重新掛載 —— 沒有這份的話，
 * 選著 1Y 時每切一次子分頁就重抓一次 365 天，而且回來之前 hero 與圖會先閃回
 * 90 天的數字（1Y 鈕還按著）。報價更新（revision 換了）才重抓，重抓期間先畫這份。
 */
const fetched = new Map<RangeId, { revision: string; data: History }>();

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

/** 測試用：回到預設（連同抓過的區間） */
export function resetTrendRange(): void {
  fetched.clear();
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
 * （`useHistory(days, historyRevision)`，換區間或卸載會 abort 上一個請求），
 * 抓過而且報價沒變過的區間直接用上次的回應（見 {@link fetched}）。
 */
export function useTrend({ historyRevision, history90, trend90, enabled }: Sources): TrendState {
  const [range, setRange] = useTrendRange();
  const upToDate = range !== '90D' && fetched.get(range)?.revision === historyRevision;
  const own = useHistory(rangeDef(range).days, historyRevision, enabled && range !== '90D' && !upToDate);

  // own.data 換了的那一刻，就是目前這個區間（與 revision）的回應 —— 舊請求在換
  // 參數時已經 abort。記下來給重新掛載時用（同一個值重算一次也一樣，可以放在 render）。
  const tagged = useRef<{ data: History | null; range: RangeId }>({ data: null, range });
  if (own.data !== tagged.current.data) {
    tagged.current = { data: own.data, range };
    if (own.data) fetched.set(range, { revision: historyRevision, data: own.data });
  }
  // 這個區間抓過的那份優先；沒有的話先留著上一個區間的（標著它自己的區間）
  const cached = range === '90D' ? undefined : fetched.get(range);
  const data = cached ? cached.data : tagged.current.data;
  const dataRange = cached ? range : tagged.current.range;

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
