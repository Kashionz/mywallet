import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { springUi, tweenFade } from '../../motion';
import { durationOf, stackHeight, stackLayout, visibleNotices, type Notice } from './noticeQueue';

export { noticeDuration } from './noticeQueue';

interface Props {
  /** 佇列（舊 → 新），由 App 的 notify 用 pushNotice 推進來 */
  notices: readonly Notice[];
  /** 收掉一則（點了、或時間到） */
  onDismiss: (id: number) => void;
  mobile: boolean;
  /**
   * 有 modal 開著：一般提示先不顯示、也不開始倒數，關掉之後才出來；
   * 標記為 `urgent` 的提示（如 409 樂觀鎖衝突）改置頂顯示，不擋欄位也不阻斷畫面。
   */
  suspended?: boolean;
}

/** 收合時藏字的淡出、展開時字回來 */
const peekFade = { duration: 0.16, ease: 'easeOut' } as const;

/**
 * 每一則自己的倒數。展開（滑過／點開）時全部暫停，收起來從剩下的時間接著算
 * （至少再給 1 秒，免得滑鼠一離開就消失）。被 modal 收起來的提示不倒數，
 * 下次出來重新算整段 —— 使用者可能根本還沒看到。
 */
function useNoticeTimers(shown: readonly Notice[], paused: boolean, onExpire: (id: number) => void) {
  const timers = useRef(new Map<number, { remaining: number; started: number; handle: number | null }>());
  const expire = useRef(onExpire);
  useEffect(() => {
    expire.current = onExpire;
  });
  const key = shown.map((n) => n.id).join(',');

  useEffect(() => {
    const map = timers.current;
    const ids = new Set(shown.map((n) => n.id));
    for (const [id, t] of map) {
      if (ids.has(id)) continue;
      if (t.handle !== null) window.clearTimeout(t.handle);
      map.delete(id);
    }
    for (const n of shown) {
      let t = map.get(n.id);
      if (!t) {
        t = { remaining: durationOf(n), started: 0, handle: null };
        map.set(n.id, t);
      }
      if (paused && t.handle !== null) {
        window.clearTimeout(t.handle);
        t.handle = null;
        t.remaining = Math.max(1_000, t.remaining - (Date.now() - t.started));
      } else if (!paused && t.handle === null) {
        const entry = t;
        entry.started = Date.now();
        entry.handle = window.setTimeout(() => {
          map.delete(n.id);
          expire.current(n.id);
        }, entry.remaining);
      }
    }
    // shown 的內容由 key 代表（只看 id 的組成），不用每次 render 都重排計時
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, paused]);

  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const t of map.values()) if (t.handle !== null) window.clearTimeout(t.handle);
      map.clear();
    };
  }, []);
}

/**
 * 殼層的提示：記完一筆、刪掉一列、略過一期之後「發生了什麼」，不管是從哪一頁
 * 做的都在同一個地方講 —— 內容區底部正中央的膠囊。各本流水帳的 `setNotice`
 * 也轉到這裡（`useLedger` 的 `onNotice`），卡片上方只留讀取錯誤。
 *
 * 一疊最多三則（UI Stacks toast-stack）：最新的在前面，舊的在後面縮小一點、露出上緣；
 * 滑鼠移上去（手機點一下）整疊往上攤開、全部暫停倒數，移開再收回去。
 * 每一則點了就收，不點也會依自己的字數收。
 *
 * 只有最前面那張是 `.wb-toast`（e2e 與報讀器讀的「那一則」）；後面露邊的是
 * `.wb-toast-peek`，長得一樣（`26-fx-feedback.css`）。
 *
 * 不放 ×：點膠囊任何地方都會收掉。減少動態效果：不縮放、不彈，直接排成一列，只淡入淡出。
 */
export default function NoticeToast({ notices, onDismiss, mobile, suspended = false }: Props) {
  const reduce = Boolean(useReducedMotion());
  const shown = visibleNotices(notices, suspended);
  const urgentTop = suspended && shown.length > 0;
  const anchor = urgentTop ? 'top' : 'bottom';

  const [hover, setHover] = useState(false);
  const [tapOpen, setTapOpen] = useState(false);
  const many = shown.length > 1;
  /** 使用者攤開的（滑過／點開）：暫停倒數、整疊變成感應區 */
  const opened = (hover || tapOpen) && shown.length > 0;
  // 減少動態效果時一直是攤開的（不做收合／攤開的移動），但不擋底下的點擊
  const expanded = reduce || opened;
  useNoticeTimers(shown, opened, onDismiss);

  // 全部收完就回到收合（下一則進來不會是攤開的）
  useEffect(() => {
    if (shown.length === 0) {
      setHover(false);
      setTapOpen(false);
    }
  }, [shown.length]);

  // 量每張膠囊的高度（字多的會折兩行），攤開時才排得剛好
  const pills = useRef(new Map<number, HTMLDivElement>());
  const [heights, setHeights] = useState<Record<number, number>>({});
  useLayoutEffect(() => {
    let changed = false;
    const next: Record<number, number> = {};
    for (const n of shown) {
      const h = pills.current.get(n.id)?.offsetHeight ?? 0;
      next[n.id] = h;
      if (heights[n.id] !== h) changed = true;
    }
    if (changed || Object.keys(heights).length !== shown.length) setHeights(next);
  });
  const hs = shown.map((n) => heights[n.id] ?? 0);
  const slots = stackLayout(hs, expanded, anchor);

  // 手機：點一下先攤開（不收掉），攤開之後點哪一張收哪一張；點疊外面收回去
  const stackRef = useRef<HTMLDivElement>(null);
  const swallowClick = useRef(false);
  useEffect(() => {
    if (!tapOpen) return;
    const close = (e: PointerEvent) => {
      if (!stackRef.current?.contains(e.target as Node)) setTapOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [tapOpen]);

  const onPointerDown = (e: ReactPointerEvent) => {
    swallowClick.current = false;
    if (e.pointerType === 'mouse' || expanded || !many) return;
    setTapOpen(true);
    swallowClick.current = true;
  };

  const wrapCls = ['wb-toast-wrap', mobile ? 'mobile' : '', urgentTop ? 'urgent' : ''].filter(Boolean).join(' ');
  const enterY = reduce ? 0 : anchor === 'bottom' ? 8 : -8;

  return (
    <div className={wrapCls} aria-live={shown[0]?.urgent ? 'assertive' : 'polite'}>
      <div
        ref={stackRef}
        className={['wb-toast-stack', anchor === 'top' ? 'is-top' : '', opened && many ? 'is-expanded' : ''].filter(Boolean).join(' ')}
        style={opened && many ? { height: stackHeight(hs, true) } : undefined}
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse') setHover(true);
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') setHover(false);
        }}
        onPointerDown={onPointerDown}
      >
        <AnimatePresence>
          {shown.map((n, i) => {
            const slot = slots[i]!;
            const front = i === 0;
            return (
              <motion.div
                key={n.id}
                className={`wb-toast-slot${slot.peek ? ' is-peek' : ''}`}
                // 縮小以底邊（置頂時頂邊）為準：後面那張的上緣才露得出來
                style={{ zIndex: shown.length - i, originY: anchor === 'bottom' ? 1 : 0 }}
                initial={{ opacity: 0, y: reduce ? slot.y : slot.y + enterY, scale: slot.scale }}
                animate={{ opacity: 1, y: slot.y, scale: slot.scale }}
                exit={{
                  opacity: 0,
                  y: reduce ? slot.y : slot.y + enterY,
                  transition: tweenFade,
                }}
                transition={reduce ? { duration: 0, opacity: tweenFade } : { ...springUi, opacity: tweenFade }}
              >
                <div
                  ref={(el) => {
                    if (el) pills.current.set(n.id, el);
                    else pills.current.delete(n.id);
                  }}
                  className={`${front ? 'wb-toast' : 'wb-toast-peek'}${n.urgent ? ' urgent' : ''}`}
                  role={n.urgent ? 'alert' : 'status'}
                  onClick={() => {
                    if (swallowClick.current) {
                      swallowClick.current = false;
                      return;
                    }
                    onDismiss(n.id);
                  }}
                >
                  <motion.svg
                    className="i"
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                    initial={false}
                    animate={{ opacity: slot.peek ? 0 : 1 }}
                    transition={peekFade}
                  >
                    {n.urgent ? <path d="M12 8v5M12 16.5v.01" /> : <path d="M5.5 12.5l4 4 9-9" />}
                  </motion.svg>
                  {/* 句尾的「。」在膠囊裡是多的：一行提示不是一段文章 */}
                  <motion.span className="t" initial={false} animate={{ opacity: slot.peek ? 0 : 1 }} transition={peekFade}>
                    {n.text.replace(/。$/, '')}
                  </motion.span>
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </div>
  );
}
