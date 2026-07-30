import { useEffect, useState } from 'react';
import { api } from './api';

/**
 * 券商代碼 → 顯示名稱。
 *
 * 清單由後端 /api/brokers 提供（正規化與別名都在 backend/brokers.py），
 * 前端不重複維護一份對照表。抓過就存在模組層快取，多個元件共用同一次請求。
 */

type LabelMap = Record<string, string>;

let cache: LabelMap | null = null;
let inflight: Promise<LabelMap> | null = null;

function fetchLabels(): Promise<LabelMap> {
  if (cache) return Promise.resolve(cache);
  if (!inflight) {
    inflight = api
      .brokers()
      .then((r) => {
        const map: LabelMap = {};
        for (const b of r.suggestions) map[b.code] = b.label;
        cache = map;
        return map;
      })
      .catch(() => ({}) as LabelMap)
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

/** 回傳一個把代碼轉成顯示名稱的函式。認不出來的代碼原樣顯示。 */
export function useBrokerLabel(): (code?: string) => string {
  const [map, setMap] = useState<LabelMap>(cache ?? {});

  useEffect(() => {
    let alive = true;
    void fetchLabels().then((m) => {
      if (alive) setMap(m);
    });
    return () => {
      alive = false;
    };
  }, []);

  return (code) => {
    const key = (code ?? '').trim();
    if (!key) return '未指定';
    return map[key] ?? key;
  };
}
