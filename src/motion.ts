/**
 * 全站 Motion 預設（偏彈、活潑）。
 * 元件請從此匯入 variants／transition，避免各檔各寫一組數字。
 * @see docs/superpowers/specs/2026-08-05-motion-ui-design.md
 */

import type { Transition, Variants } from 'motion/react';

/** 更彈、偏快 —— 按鈕、列表列、卡片 */
export const springPop: Transition = {
  type: 'spring',
  stiffness: 520,
  damping: 20,
  mass: 0.72,
};

/** 分頁、對話框、面板 */
export const springSoft: Transition = {
  type: 'spring',
  stiffness: 420,
  damping: 22,
  mass: 0.78,
};

/** 側邊欄寬度：稍穩一點，避免文字抖太兇 */
export const springSidebar: Transition = {
  type: 'spring',
  stiffness: 360,
  damping: 28,
  mass: 0.85,
};

/** 數字 ticker */
export const springCount: Transition = {
  type: 'spring',
  stiffness: 140,
  damping: 22,
  mass: 0.9,
};

/** 遮罩淡入淡出（不用 spring） */
export const tweenFade: Transition = {
  duration: 0.22,
  ease: [0.22, 1, 0.36, 1],
};

/** 圖表 path 描線 */
export const pathDraw: Transition = {
  duration: 0.85,
  ease: [0.22, 1, 0.36, 1],
};

export const fadeUp: Variants = {
  initial: { opacity: 0, y: 22, scale: 0.94 },
  animate: { opacity: 1, y: 0, scale: 1 },
  exit: { opacity: 0, y: -14, scale: 0.97 },
};

export const fadeScale: Variants = {
  initial: { opacity: 0, scale: 0.9, y: 16 },
  animate: { opacity: 1, scale: 1, y: 0 },
  exit: { opacity: 0, scale: 0.93, y: 10 },
};

export const panelEnter: Variants = {
  initial: { opacity: 0, y: 20, scale: 0.96 },
  animate: { opacity: 1, y: 0, scale: 1 },
};

export const overlayFade: Variants = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
};

export const listItem: Variants = {
  initial: { opacity: 0, y: 14, scale: 0.97 },
  animate: { opacity: 1, y: 0, scale: 1 },
};

export const listContainer: Variants = {
  animate: {
    transition: { staggerChildren: 0.05, delayChildren: 0.05 },
  },
};

/** 列表列 delay 上限，避免上百列一次排太久 */
export function staggerDelay(index: number, step = 0.04, cap = 0.48): number {
  return Math.min(index * step, cap);
}

export const hoverLift = { scale: 1.045, y: -2 };
export const tapPress = { scale: 0.95 };

export const SIDE_W_EXPANDED = 216;
export const SIDE_W_COLLAPSED = 64;
