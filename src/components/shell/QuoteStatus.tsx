import { useEffect, useId, useRef } from 'react';
import { AnimatePresence, motion, useAnimationControls, useReducedMotion } from 'motion/react';
import { RefreshGlyph } from '../../navIcons';
import { springSnap, springUi } from '../../motion';
import { useResultFlash } from '../../hooks/useResultFlash';
import { ResultGlyph, shakeTransition, shakeX } from '../ResultGlyph';
import RelativeTime from '../RelativeTime';

export type ConnState = 'live' | 'warn' | 'off';

/**
 * 頁首右上的行情狀態：一行小字，平常不搶眼 —— 小圓點＋「2 秒前更新」；斷線或
 * 只有部分行情時點換成琥珀／紅，字改成狀態（「未連線 · 5 分鐘前更新」）。
 * 點一下立即更新；完整的來源與訊息在 title 與無障礙名稱，多久前更新是無障礙描述（螢幕報讀器也唸得到）。
 *
 * 更新中不用 disabled：鍵盤按下去之後鈕變 disabled，焦點會掉到 body。
 *
 * 更新完（2026-12 UI Stacks morph-button）：轉圈的箭頭換成畫出來的勾停 1.5 秒；後端連不上
 * （`failed`）時換成「!」並搖一下。只換那一格 14px 的圖示，鈕的寬度不變；結果另外用一個
 * 看不見的 polite 區塊唸出來，鈕的名稱與焦點都不動。
 */
interface Props {
  busy: boolean;
  onRefresh: () => void;
  /** 「永豐行情」「未連線」「後端未連線」之類 */
  sourceLabel: string;
  connState: ConnState;
  connTitle: string;
  updatedAt: number;
  /** 後端從一開始就連不上：更新時間寫「—」 */
  failed?: boolean;
}

export default function QuoteStatus({ busy, onRefresh, sourceLabel, connState, connTitle, updatedAt, failed = false }: Props) {
  const live = connState === 'live';
  const textId = `ph-sync-${useId().replace(/:/g, '')}`;
  const reduce = Boolean(useReducedMotion());
  const [result, flash] = useResultFlash();

  // busy 從 true 變回 false 的那一刻就是「這次更新結束了」
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy) flash(failed ? 'error' : 'done');
    wasBusy.current = busy;
  }, [busy, failed, flash]);

  const shake = useAnimationControls();
  useEffect(() => {
    if (result === 'error' && !reduce) void shake.start({ ...shakeX, transition: shakeTransition });
  }, [result, reduce, shake]);

  const hidden = reduce ? { opacity: 0 } : { opacity: 0, scale: 0.5 };
  const showGlyph = !result || busy;

  return (
    <>
      <button
        type="button"
        className={`ph-sync conn-${connState}${result && !busy ? ` is-${result}` : ''}`}
        title={`${connTitle}（點一下立即更新）`}
        aria-label={`${sourceLabel}，立即更新`}
        aria-describedby={textId}
        aria-disabled={busy || undefined}
        aria-busy={busy || undefined}
        onClick={() => {
          if (!busy) onRefresh();
        }}
      >
        <span className="conn-dot" aria-hidden="true" />
        <span className="ph-sync-text" id={textId}>
          {!live && <span className="state">{sourceLabel}</span>}
          {!live && updatedAt > 0 && <span className="sep"> · </span>}
          {(live || updatedAt > 0) && (
            <>
              <RelativeTime timestamp={updatedAt} className="ago" prefix="" tickMs={5_000} failed={failed} />
              {updatedAt > 0 && '更新'}
            </>
          )}
        </span>
        <motion.span className="ph-sync-ico" aria-hidden="true" animate={shake}>
          <motion.span
            className="ph-sync-glyph"
            initial={false}
            animate={showGlyph ? { opacity: 1, scale: 1 } : hidden}
            transition={springUi}
          >
            <RefreshGlyph className={`ico${busy ? ' spin' : ''}`} />
          </motion.span>
          <AnimatePresence initial={false}>
            {result && !busy && (
              <motion.span
                key={result}
                className={`ph-sync-result is-${result}`}
                initial={hidden}
                animate={{ opacity: 1, scale: 1 }}
                exit={hidden}
                transition={springSnap}
              >
                <ResultGlyph kind={result} reduce={reduce} className="ico" />
              </motion.span>
            )}
          </AnimatePresence>
        </motion.span>
      </button>
      {/* 鈕本身的名稱不換（「…，立即更新」）；結果在這裡唸一次 */}
      <span className="visually-hidden ph-sync-live" role="status">
        {result === 'done' ? '行情已更新' : result === 'error' ? '更新失敗，後端未連線' : ''}
      </span>
    </>
  );
}
