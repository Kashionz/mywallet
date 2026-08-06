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

/** 對話框本體 */
export const springSoft: Transition = {
  type: 'spring',
  stiffness: 420,
  damping: 26,
  mass: 0.8,
};

/** layoutId 膠囊等小元素 */
export const springSidebar: Transition = {
  type: 'spring',
  stiffness: 420,
  damping: 32,
  mass: 0.8,
};

/**
 * 分頁切換：短 tween、只動 opacity + 微小 y。
 * 不用 scale／不用 wait exit —— 在 blur 面板多時 scale 會掉幀、wait 會卡半拍。
 */
export const pageEnter = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.2, ease: [0.22, 1, 0.36, 1] } satisfies Transition,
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

/** 圖表 path 描線（縮短，避免切頁時拖很久） */
export const pathDraw: Transition = {
  duration: 0.45,
  ease: [0.22, 1, 0.36, 1],
};

/** 面板／列表：用短 tween 取代重 spring，切頁較不卡 */
export const panelTween: Transition = {
  duration: 0.28,
  ease: [0.22, 1, 0.36, 1],
};

export const listTween: Transition = {
  duration: 0.22,
  ease: [0.22, 1, 0.36, 1],
};

export const fadeUp: Variants = {
  initial: { opacity: 0, y: 12 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -8 },
};

export const fadeScale: Variants = {
  initial: { opacity: 0, scale: 0.94, y: 12 },
  animate: { opacity: 1, scale: 1, y: 0 },
  exit: { opacity: 0, scale: 0.96, y: 8 },
};

/** 手機 bottom sheet：自下而上 */
export const sheetSlide: Variants = {
  initial: { opacity: 0, y: 48 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: 32 },
};

/** 面板進場：輕位移，不用 scale（玻璃 blur 上 scale 很貴） */
export const panelEnter: Variants = {
  initial: { opacity: 0, y: 10 },
  animate: { opacity: 1, y: 0 },
};

export const overlayFade: Variants = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
};

export const listItem: Variants = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
};

export const listContainer: Variants = {
  animate: {
    transition: { staggerChildren: 0.05, delayChildren: 0.05 },
  },
};

/** 列表列 delay 上限（收斂，避免切頁時一長串排程） */
export function staggerDelay(index: number, step = 0.025, cap = 0.2): number {
  return Math.min(index * step, cap);
}

export const hoverLift = { scale: 1.045, y: -2 };
export const tapPress = { scale: 0.95 };

export const SIDE_W_EXPANDED = 216;
export const SIDE_W_COLLAPSED = 64;
