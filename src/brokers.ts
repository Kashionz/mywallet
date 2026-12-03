import { useEffect, useState } from 'react';
import { api } from './api';
import type { BrokerOption } from './types';

/**
 * 券商代碼 → 顯示名稱。
 *
 * 清單由後端 /api/brokers 提供（正規化與別名都在 backend/brokers.py），
 * 前端不重複維護一份對照表。抓過就存在模組層快取，多個元件共用同一次請求。
 */

type Info = { label: string; hasApi: boolean };
type InfoMap = Record<string, Info>;
type BrokerCache = { map: InfoMap; options: BrokerOption[] };

let cache: BrokerCache | null = null;
let inflight: Promise<BrokerCache> | null = null;

function fetchBrokers(): Promise<BrokerCache> {
  if (cache) return Promise.resolve(cache);
  if (!inflight) {
    inflight = api
      .brokers()
      .then((r) => {
        const map: InfoMap = {};
        for (const b of r.suggestions) map[b.code] = { label: b.label, hasApi: b.hasApi };
        const loaded: BrokerCache = { map, options: r.suggestions };
        cache = loaded;
        return loaded;
      })
      .catch(() => ({ map: {}, options: [] }) as BrokerCache)
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

function useBrokerMap(): InfoMap {
  const [map, setMap] = useState<InfoMap>(cache?.map ?? {});

  useEffect(() => {
    let alive = true;
    void fetchBrokers().then((c) => {
      if (alive) setMap(c.map);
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

/**
 * 建議清單（`/api/brokers` 的 `suggestions`）原樣回傳，給需要 code＋label＋hasApi
 * 的表單（記一筆的券商 chips、編輯持股的 datalist）。抓不到時是空陣列。
 * 與 `useBrokerMap()` 共用同一次請求與模組層快取，避免每次開表單重打 `/api/brokers`。
 */
export function useBrokerOptions(): BrokerOption[] {
  const [options, setOptions] = useState<BrokerOption[]>(cache?.options ?? []);

  useEffect(() => {
    let alive = true;
    void fetchBrokers().then((c) => {
      if (alive) setOptions(c.options);
    });
    return () => {
      alive = false;
    };
  }, []);

  return options;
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
