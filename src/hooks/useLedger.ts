import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, isAbortError } from '../api';

/**
 * 一本流水帳的載入狀態（交易／換匯／還款／股息）。
 *
 * 四本帳原本各有一份幾乎一樣的 `useState ×3 + useCallback + useEffect`，
 * 連 404 的提示文字都是複製的。差別只有端點與名稱兩個字。
 *
 * 它們**不跟 snapshot 一起回來**：流水帳是獨立的清單，只有看那一頁時才需要，
 * 塞進 snapshot 會讓每 15 秒的輪詢都多背幾百列。
 */
export interface Ledger<T> {
  /**
   * 最後一次讀到的資料；從來沒讀到過是 null。重抓失敗時**保留上一份**（跟 snapshot
   * 一樣：畫面照舊、上方講錯誤），不把已經顯示的列整批清掉。
   */
  data: T | null;
  /** 已經翻成人話的錯誤訊息。空字串 = 沒事 */
  error: string;
  /**
   * 「記完一筆之後發生了什麼」的提示，由呼叫端寫入。跟殼層的提示一樣
   * {@link NOTICE_MS} 後自己消失；離開用到這本帳的畫面時也清掉 —— 不然
   * 「已記錄換匯」會一直掛在別的帳戶、別的頁上。
   */
  notice: string;
  setNotice: (text: string) => void;
  reload: () => Promise<void>;
}

/**
 * @param label   「交易紀錄」之類的名稱，用在錯誤訊息裡
 * @param fetcher 抓資料的函式
 * @param active  現在看得到這一頁嗎（而且 snapshot 已經回來了）。
 *                用布林而不是 `page === 'trades'`，是為了讓「還要等 snapshot」
 *                這個條件留在呼叫端 —— 這個 hook 不需要知道有分頁這回事。
 */
/** 提示留多久（跟殼層 NoticeToast 同一個長度） */
export const NOTICE_MS = 8_000;

export function useLedger<T>(
  label: string,
  fetcher: (signal?: AbortSignal) => Promise<T>,
  active: boolean,
  /**
   * 給了就把提示轉給殼層的浮動提示（App 傳 `notify`），`notice` 永遠是空字串，
   * 卡片上方不再重複同一句。清除（空字串）不轉：殼層提示有自己的倒數。
   */
  onNotice?: (text: string) => void,
): Ledger<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [notice, setNoticeState] = useState('');
  const noticeTimer = useRef<number | null>(null);
  const onNoticeRef = useRef(onNotice);
  onNoticeRef.current = onNotice;

  const setNotice = useCallback((text: string) => {
    if (onNoticeRef.current) {
      if (text) onNoticeRef.current(text);
      return;
    }
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = null;
    setNoticeState(text);
    if (text) {
      noticeTimer.current = window.setTimeout(() => {
        noticeTimer.current = null;
        setNoticeState('');
      }, NOTICE_MS);
    }
  }, []);

  useEffect(
    () => () => {
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    },
    [],
  );

  // fetcher 每次 render 都是新的閉包。放進 useCallback 的依賴會讓 reload
  // 每次都換一個，effect 就變成無限重跑 —— 用 ref 帶著最新的那份。
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const requestRef = useRef<AbortController | null>(null);

  const reload = useCallback(async () => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    try {
      const next = await fetcherRef.current(controller.signal);
      if (controller.signal.aborted) return;
      setData(next);
      setError('');
    } catch (e) {
      if (controller.signal.aborted || isAbortError(e)) return;
      // 不清掉上一份資料：「立即更新」或衝突重載時後端剛好斷線，已經顯示的列
      // 不該整批變成「—」。還沒讀到過的帳本來就是 null，照樣顯示讀取失敗。
      const msg = e instanceof ApiError ? e.message : `讀取${label}失敗`;
      // 舊後端還沒載入新路由時會 404。Python 不會熱重載，所以提示「重啟」
      // 比顯示 Not Found 有用得多 —— 後者會讓人去找不存在的網路問題。
      setError(
        /not found/i.test(msg)
          ? `${label} API 不存在。請用 npm run app:fresh 重啟本機後端（舊行程不會載入新路由）。`
          : msg,
      );
    } finally {
      if (requestRef.current === controller) requestRef.current = null;
    }
  }, [label]);

  useEffect(() => {
    if (active) {
      void reload();
    } else {
      requestRef.current?.abort();
      // 離開用到這本帳的畫面：上一個動作的提示不再相關
      setNotice('');
    }
    return () => requestRef.current?.abort();
  }, [active, reload, setNotice]);

  return { data, error, notice, setNotice, reload };
}
