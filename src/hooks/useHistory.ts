import { useEffect, useState } from 'react';
import { api, isAbortError } from '../api';
import type { History } from '../types';

export interface HistoryState {
  /** 最近一次成功的回應。換區間時先留著舊的，新的回來才換（圖不會閃成空白） */
  data: History | null;
  /** 空字串 = 沒事 */
  error: string;
}

/**
 * 抓 `GET /api/history?days=N`。
 *
 * @param days     0 = 全部
 * @param revision 報價或歷史有意義地變化時才換（App 的 `historyRevision`），
 *                 輪詢換 snapshot 不會每次重抓
 * @param enabled  還沒有 snapshot 之類的時候先不抓
 *
 * 換參數或卸載時會 abort 上一個請求，慢的舊回應不會蓋掉新的。
 */
export function useHistory(days: number, revision: string, enabled = true): HistoryState {
  const [data, setData] = useState<History | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const next = await api.history(days, controller.signal);
        if (controller.signal.aborted) return;
        setData(next);
        setError('');
      } catch (e) {
        if (controller.signal.aborted || isAbortError(e)) return;
        setError(e instanceof Error ? e.message : '讀取歷史失敗');
      }
    })();
    return () => controller.abort();
  }, [days, revision, enabled]);

  return { data, error };
}
