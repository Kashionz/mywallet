import { motion } from 'motion/react';
import { easeOutSoft } from '../motion';

/**
 * 動作結果的小圖示（2026-12 UI Stacks morph-button）：成功是一個「畫出來」的勾，
 * 失敗是圈起來的「!」。Button、頁首的立即更新（QuoteStatus）、複製鈕共用這一組，
 * 停留時間與搖頭的關鍵格也在這裡，不在各元件另寫數字。
 */

/** 結果（✓／!）停多久才變回原本的樣子（UI Stacks：約 1.5 秒） */
export const RESULT_HOLD_MS = 1_500;

/** 失敗時左右搖一下：0.32 秒、幅度 3px（減少動態效果時不搖） */
export const shakeX = { x: [0, -3, 3, -1.5, 0] };
export const shakeTransition = { duration: 0.32, ease: 'easeInOut' } as const;

export type ResultKind = 'done' | 'error';

/**
 * 勾：pathLength 0 → 1 畫出來。`reduce`（減少動態效果）時直接整個出現 ——
 * 畫線也是一種移動。
 */
export function CheckDraw({ reduce = false, className }: { reduce?: boolean; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <motion.path
        d="M5 12.5l4.5 4.5L19 7.5"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={reduce ? false : { pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 0.32, ease: easeOutSoft, delay: 0.05 }}
      />
    </svg>
  );
}

/** 失敗：細圈＋「!」 */
export function AlertMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" />
      <path d="M12 7.5v5.5M12 16.5v.01" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

export function ResultGlyph({ kind, reduce = false, className }: { kind: ResultKind; reduce?: boolean; className?: string }) {
  return kind === 'done' ? <CheckDraw reduce={reduce} className={className} /> : <AlertMark className={className} />;
}
