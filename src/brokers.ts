import { useEffect, useState } from 'react';
import { api } from './api';

/**
 * 券商代碼 → 顯示名稱。
 *
 * 清單由後端 /api/brokers 提供（正規化與別名都在 backend/brokers.py），
 * 前端不重複維護一份對照表。抓過就存在模組層快取，多個元件共用同一次請求。
 */

type Info = { label: string; hasApi: boolean };
type InfoMap = Record<string, Info>;

let cache: InfoMap | null = null;
let inflight: Promise<InfoMap> | null = null;

function fetchInfo(): Promise<InfoMap> {
  if (cache) return Promise.resolve(cache);
  if (!inflight) {
    inflight = api
      .brokers()
      .then((r) => {
        const map: InfoMap = {};
        for (const b of r.suggestions) map[b.code] = { label: b.label, hasApi: b.hasApi };
        cache = map;
        return map;
      })
      .catch(() => ({}) as InfoMap)
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

function useBrokerMap(): InfoMap {
  const [map, setMap] = useState<InfoMap>(cache ?? {});

  useEffect(() => {
    let alive = true;
    void fetchInfo().then((m) => {
      if (alive) setMap(m);
    });
    return () => {
      alive = false;
    };
  }, []);

  return map;
}

/** 回傳一個把代碼轉成顯示名稱的函式。認不出來的代碼原樣顯示。 */
export function useBrokerLabel(): (code?: string) => string {
  const map = useBrokerMap();
  return (code) => {
    const key = (code ?? '').trim();
    if (!key) return '未指定';
    return map[key]?.label ?? key;
  };
}

/** 名稱與「有沒有 API」一起拿。認不出來的代碼一律當成沒有 API。 */
export function useBrokerInfo(): (code?: string) => Info {
  const map = useBrokerMap();
  return (code) => {
    const key = (code ?? '').trim();
    if (!key) return { label: '未指定', hasApi: false };
    return map[key] ?? { label: key, hasApi: false };
  };
}
