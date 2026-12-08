/**
 * 全站 Motion 時間表（唯一來源）。元件請從這裡匯入 variants／transition，
 * 不要各檔各寫一組數字。
 *
 * 原則（設計稿「動畫」）：
 * - 分頁／子分頁切換：120–160ms 的短淡入，最多一點點位移；不 scale、不等舊頁退場
 * - Modal／Sheet：進場用既有的彈出曲線（springSoft）；**退場用短 tween** ——
 *   退場期間 Radix 還鎖著背景的滑鼠事件，彈簧收尾要 400ms，等於關掉之後頁面
 *   有將近半秒按不動
 * - 數字：只有「同一個數字變了」才 count-up（見 AnimatedNumber）
 * - 系統「減少動態效果」：main.tsx 的 MotionConfig reducedMotion="user" 關掉位移
 *   與縮放、留下淡入淡出；CSS 自己的位移在 styles.css 最後一段收掉
 */

import type { Transition, Variants } from 'motion/react';

/** 更彈、偏快 —— MotionConfig 的預設（登入畫面的按鈕） */
export const springPop: Transition = {
  type: 'spring',
  stiffness: 520,
  damping: 20,
  mass: 0.72,
};

/** 對話框／sheet 的進場 */
export const springSoft: Transition = {
  type: 'spring',
  stiffness: 420,
  damping: 26,
  mass: 0.8,
};

/** 退場：ease-in，快速收掉，不讓背景多鎖半秒 */
const exitTween: Transition = {
  duration: 0.16,
  ease: [0.4, 0, 1, 1],
};

/**
 * 分頁切換：140ms tween、只動 opacity + 4px 位移。
 * 不用 scale／不用 wait exit —— 在 blur 面板多時 scale 會掉幀、wait 會卡半拍。
 */
export const pageEnter = {
  initial: { opacity: 0, y: 4 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.14, ease: [0.22, 1, 0.36, 1] } satisfies Transition,
};

/*
 * 2026-12 UI Stacks 動畫升級：對照 uistacks.dev 的兩組彈簧。新的元件動畫從這裡拿，
 * 不在元件裡另寫數字。
 */

/** 一般元件：滑片、展開、選中段變粗、badge 換字（UI Stacks 的 420/34） */
export const springUi: Transition = { type: 'spring', stiffness: 420, damping: 34 };

/** 小元件：開關的圓鈕、tooltip、小圓點、按下回彈（UI Stacks 的 520/34） */
export const springSnap: Transition = { type: 'spring', stiffness: 520, damping: 34 };

/** 畫線、掃圈、數字從頭數起的 ease-out（UI Stacks 的 [0.22, 1, 0.36, 1]） */
export const easeOutSoft = [0.22, 1, 0.36, 1] as const;

/** 數字 ticker */
export const springCount: Transition = {
  type: 'spring',
  stiffness: 140,
  damping: 22,
  mass: 0.9,
};

/** 遮罩、提示的淡入（不用 spring） */
export const tweenFade: Transition = {
  duration: 0.22,
  ease: [0.22, 1, 0.36, 1],
};

/** 桌機對話框：輕縮放彈出，退場短 tween */
export const fadeScale: Variants = {
  initial: { opacity: 0, scale: 0.94, y: 12 },
  animate: { opacity: 1, scale: 1, y: 0 },
  exit: { opacity: 0, scale: 0.97, y: 6, transition: exitTween },
};

/**
 * 手機 bottom sheet：自下而上彈出；退場**往下滑出畫面**。
 * 退場若只寫一個小位移（例如 32px），拖曳關閉時 sheet 已經被拖到 160px，
 * 放手後會先往回彈到 32px 再消失 —— 整片往上跳一下。滑到 100% 才順著手勢走。
 */
export const sheetSlide: Variants = {
  initial: { opacity: 0, y: 48 },
  animate: { opacity: 1, y: 0 },
  exit: {
    y: '100%',
    opacity: 0,
    transition: { y: { duration: 0.22, ease: [0.4, 0, 1, 1] }, opacity: { duration: 0.22, ease: [0.7, 0, 0.84, 0] } },
  },
};

/**
 * sheet 拖了不夠遠、放手彈回原位。預設的彈回（stiffness 200、damping 40，過阻尼）
 * 從 60px 回到 0 要 700ms 以上，拖尾很長；這組接近臨界阻尼，約 250ms、不回衝。
 */
export const sheetSnapBack = { bounceStiffness: 500, bounceDamping: 45 };

export const overlayFade: Variants = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0, transition: exitTween },
};

/** 殼層的一行提示：由下往上 8px 淡入，退場反過來 */
export const toastRise: Variants = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: 8 },
};

export const tapPress = { scale: 0.95 };

const MOVES = new Set(['x', 'y', 'scale']);

/** 拿掉位移與縮放，只留淡入淡出 */
function withoutMovement(v: Variants): Variants {
  return Object.fromEntries(
    Object.entries(v).map(([name, target]) => [
      name,
      typeof target === 'object' && target !== null
        ? Object.fromEntries(Object.entries(target).filter(([key]) => !MOVES.has(key)))
        : target,
    ]),
  ) as Variants;
}

/**
 * 系統「減少動態效果」時用的版本（元件用 `useReducedMotion()` 挑）。
 *
 * MotionConfig reducedMotion="user" 會讓位移「瞬間跳到終點」，但元件掛上去的**第一格**
 * 還是照 initial 畫：對話框先以 0.94 倍、往下 12px 閃一格再跳正，分頁先往下 4px 一格。
 * 從來源拿掉位移才真的不動。
 */
export const calm = {
  fadeScale: withoutMovement(fadeScale),
  sheetSlide: withoutMovement(sheetSlide),
  pageEnter: { ...pageEnter, initial: { opacity: 0 }, animate: { opacity: 1 } },
  toastRise: withoutMovement(toastRise),
};
