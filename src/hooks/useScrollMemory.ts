import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * 記住每個子頁各自捲到哪裡。
 *
 * 手機只有一個捲動容器（`.m-content`），換子頁時裡面的內容整個換掉但容器是同一個
 * —— 不處理的話捲動位置會留在上一頁的數字上：從持股捲到第 12 檔、切去交易再切
 * 回來，看到的是清單中間，而且不知道自己在哪。全部歸零也不對（交易紀錄往下翻了
 * 一頁、去看一眼目標再回來，又要重翻）。
 *
 * **位置要當下就記，不能等到換頁才讀。** 新頁的內容一掛進 DOM，瀏覽器就把
 * `scrollTop` 夾回新的可捲範圍（短頁面＝ 0），那時候再讀永遠讀到 0。所以捲動
 * 位置是用 scroll 事件持續記的，換頁的那個 effect 只負責放回去。
 *
 * 只活在這次使用中（不進 localStorage）—— 跟持股排序（`holdSort`）同一個取捨：
 * 重開 App 從頭開始是對的。
 *
 * 回傳的是 **callback ref**，不是 `useRef` 的物件 —— 跟 `useSheetViewport` 同一
 * 個理由的另一種版本。`.m-content` 只存在於手機殼層，轉一次向（越過 720px 再轉
 * 回來）整個殼層會重新掛載，React 把 ref 指到**另一個節點**上。監聽器那個
 * effect 的相依是 `[]`，抓的是掛載當下那一個 element，之後永遠不會再跑 ——
 * 症狀是轉向一次之後捲動位置再也不被記錄，換子頁還會放回轉向前的舊值。
 * 節點進 state、列進相依，換節點就重新接。
 */
export function useScrollMemory<T extends HTMLElement>(key: string) {
  const [node, setNode] = useState<T | null>(null);
  // `seen` / `live` 用 ref：它們住在不會被換掉的那一層（App），每個子頁記到哪裡
  // 要跨過殼層重新掛載這件事活下來。
  const seen = useRef(new Map<string, number>());
  /** 現在畫面上是哪一頁（scroll 事件要記到誰頭上） */
  const live = useRef(key);

  useEffect(() => {
    const el = node;
    if (!el) return;
    const save = () => seen.current.set(live.current, el.scrollTop);
    el.addEventListener('scroll', save, { passive: true });
    return () => el.removeEventListener('scroll', save);
  }, [node]);

  useLayoutEffect(() => {
    live.current = key;
    const el = node;
    if (!el) return;
    const want = seen.current.get(key) ?? 0;
    el.scrollTop = want;
    if (want <= 0) return;
    // 分頁是 lazy 的：第一次進來這一格還是 Suspense 的空殼，scrollTop 會被夾成 0。
    // 等內容掛上去之後再放一次（使用者已經自己捲過就不搶）。
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (el.isConnected && el.scrollTop === 0) el.scrollTop = want;
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [key, node]);

  return setNode;
}
