/**
 * 全站 Motion 預設（活潑 spring）。
 * 元件請從此匯入 variants／transition，避免各檔各寫一組數字。
 * @see docs/superpowers/specs/2026-08-05-motion-ui-design.md
 */

import type { Transition, Variants } from 'motion/react';

/** 略彈、偏快 —— 按鈕、列表列 */
export const springPop: Transition = {
  type: 'spring',
  stiffness: 460,
  damping: 28,
  mass: 0.85,
};

/** 稍柔 —— 分頁、對話框本體 */
export const springSoft: Transition = {
  type: 'spring',
  stiffness: 380,
  damping: 30,
  mass: 0.9,
};

/** 遮罩淡入淡出（不用 spring） */
export const tweenFade: Transition = {
  duration: 0.2,
  ease: [0.22, 1, 0.36, 1],
};

export const fadeUp: Variants = {
  initial: { opacity: 0, y: 16, scale: 0.96 },
  animate: { opacity: 1, y: 0, scale: 1 },
  exit: { opacity: 0, y: -10, scale: 0.98 },
};

export const fadeScale: Variants = {
  initial: { opacity: 0, scale: 0.92, y: 12 },
  animate: { opacity: 1, scale: 1, y: 0 },
  exit: { opacity: 0, scale: 0.94, y: 8 },
};

export const overlayFade: Variants = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
};

export const listItem: Variants = {
  initial: { opacity: 0, y: 10, scale: 0.98 },
  animate: { opacity: 1, y: 0, scale: 1 },
};

export const listContainer: Variants = {
  animate: {
    transition: { staggerChildren: 0.045, delayChildren: 0.04 },
  },
};

/** 列表列 delay 上限，避免上百列一次排太久 */
export function staggerDelay(index: number, step = 0.035, cap = 0.42): number {
  return Math.min(index * step, cap);
}

export const hoverLift = { scale: 1.03, y: -1 };
export const tapPress = { scale: 0.96 };
