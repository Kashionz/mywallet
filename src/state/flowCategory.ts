import { createStore } from './createStore';

/**
 * 收支 › 流水目前選中的分類篩選。
 * 桌機左側情境側欄（本月分類）與右側分類佔比卡共用，點任一邊皆會同步篩選。
 */
const store = createStore<string | null>(null);

export const setFlowCategory = (cat: string | null) => store.set(cat);

export const toggleFlowCategory = (cat: string) => store.set(store.get() === cat ? null : cat);

export function useFlowCategory(): [string | null, (cat: string | null) => void] {
  const value = store.use();
  return [value, setFlowCategory];
}
