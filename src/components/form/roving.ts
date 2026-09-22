import type { KeyboardEvent } from 'react';

/**
 * radiogroup 的方向鍵：左／上 = 上一個、右／下 = 下一個、Home／End，
 * 循環、略過 disabled，移動焦點的同時選取（WAI-ARIA radio group 的行為）。
 *
 * 只處理事件；誰是 tabIndex=0 由呼叫端決定（選中的那顆，沒有選中就第一顆）。
 */
export function onRadioKey<T extends string>(
  e: KeyboardEvent<HTMLElement>,
  values: readonly T[],
  current: T | '' | null | undefined,
  enabled: (value: T) => boolean,
  select: (value: T) => void,
): void {
  const keys: Record<string, number | 'home' | 'end'> = {
    ArrowLeft: -1,
    ArrowUp: -1,
    ArrowRight: 1,
    ArrowDown: 1,
    Home: 'home',
    End: 'end',
  };
  const move = keys[e.key];
  if (move === undefined) return;
  const usable = values.filter(enabled);
  if (usable.length === 0) return;
  e.preventDefault();

  let next: T;
  if (move === 'home') next = usable[0]!;
  else if (move === 'end') next = usable[usable.length - 1]!;
  else {
    const at = current ? usable.indexOf(current as T) : -1;
    const from = at === -1 ? (move > 0 ? -1 : 0) : at;
    next = usable[(from + move + usable.length) % usable.length]!;
  }
  select(next);
  // 不用 CSS.escape（jsdom 沒有）：值可能是使用者自己打的分類名稱
  const items = e.currentTarget.querySelectorAll<HTMLElement>('[data-value]');
  Array.from(items)
    .find((el) => el.dataset.value === next)
    ?.focus();
}

/** 哪一顆拿 tabIndex=0：選中的；沒有選中（或選中的被停用）就第一顆可用的 */
export function tabStop<T extends string>(
  values: readonly T[],
  current: T | '' | null | undefined,
  enabled: (value: T) => boolean,
): T | undefined {
  if (current && values.includes(current as T) && enabled(current as T)) return current as T;
  return values.find(enabled);
}
