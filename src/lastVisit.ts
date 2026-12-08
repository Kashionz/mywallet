/**
 * 「自上次查看」的紀錄：這台裝置上一次看總覽時的淨資產（UI 偏好一樣存 localStorage，
 * 不進後端、不跨裝置）。
 *
 * 比較的對象是**上一次**造訪留下的值，不是這次剛寫進去的值 —— 否則畫面一寫入，
 * 差額就歸零、那行字自己消失。做法：
 * - 這次開 App 第一次需要時讀一次存的值，當成整個工作階段的「上次」（之後不再讀）；
 * - 看著總覽時記下目前的淨資產：數字變了 5 秒後寫一次、離開總覽（卸載）、視窗切到背景時再寫；
 * - 視窗在背景放了 30 分鐘以上再回來，算是新的一次查看：「上次」換成切到背景時寫下的值。
 */

import { useEffect, useSyncExternalStore } from 'react';
import { parseVisitRecord, type VisitRecord } from './selectors/sinceLastVisit';

const KEY = 'mywallet.lastVisit';
/** 淨資產變了之後多久寫進去（輪詢每 15 秒一次，不用每次都寫） */
const WRITE_DELAY_MS = 5_000;
/** 背景放多久回來算「新的一次查看」 */
const RESUME_MS = 30 * 60_000;

function read(): VisitRecord | null {
  try {
    return parseVisitRecord(localStorage.getItem(KEY));
  } catch {
    return null;
  }
}

function write(netWorth: number): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ netWorth, at: new Date().toISOString() } satisfies VisitRecord));
  } catch {
    /* 私密視窗之類存不了：這次照樣顯示，下次就沒有「上次」 */
  }
}

/** undefined = 這個工作階段還沒讀過 */
let baseline: VisitRecord | null | undefined;
/** 總覽目前顯示的淨資產（沒在看總覽 → null，不寫） */
let latest: number | null = null;
let mounted = 0;
let hiddenAt: number | null = null;
let listening = false;
const listeners = new Set<() => void>();

const getBaseline = (): VisitRecord | null => {
  if (baseline === undefined) baseline = read();
  return baseline;
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function flush(): void {
  if (latest !== null) write(latest);
}

function onVisibility(): void {
  if (document.visibilityState === 'hidden') {
    if (mounted > 0) flush();
    hiddenAt = Date.now();
    return;
  }
  if (hiddenAt !== null && Date.now() - hiddenAt >= RESUME_MS && mounted > 0) {
    baseline = read();
    listeners.forEach((l) => l());
  }
  hiddenAt = null;
}

function listen(): void {
  if (listening || typeof document === 'undefined') return;
  listening = true;
  document.addEventListener('visibilitychange', onVisibility);
  // 直接關掉視窗：有些環境不會先送 visibilitychange
  window.addEventListener('pagehide', () => {
    if (mounted > 0) flush();
  });
}

/**
 * 總覽用：回傳上一次造訪的紀錄（整個工作階段固定），同時把目前看到的淨資產記下來。
 * `netWorth` 是 null（snapshot 還沒回來）時不寫 —— 載入中不算「看過」。
 */
export function useLastVisit(netWorth: number | null): VisitRecord | null {
  const prev = useSyncExternalStore(subscribe, getBaseline, getBaseline);

  useEffect(() => {
    listen();
    mounted += 1;
    return () => {
      mounted -= 1;
      flush();
      if (mounted === 0) latest = null;
    };
  }, []);

  useEffect(() => {
    if (netWorth === null || !Number.isFinite(netWorth)) return;
    latest = netWorth;
    const timer = window.setTimeout(flush, WRITE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [netWorth]);

  return prev;
}

/** 測試用：清掉存的值與這個工作階段讀到的「上次」 */
export function resetLastVisitForTests(): void {
  baseline = undefined;
  latest = null;
  hiddenAt = null;
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* 忽略 */
  }
}

export const LAST_VISIT_KEY = KEY;
