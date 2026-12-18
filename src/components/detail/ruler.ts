/** 成本尺單邊的格數（中間是均價，左右各這麼多格） */
export const RULER_HALF = 30;

const STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000] as const;

/**
 * 報酬率要亮幾格、一格代表幾 %。挑放得下的最小格距，格子才數得出來；
 * 不到半格也至少亮一格 —— 有賺賠就不會畫成剛好打平。負數往左。
 */
export function costTicks(pct: number): { step: number; lit: number } {
  if (!Number.isFinite(pct) || Math.abs(pct) < 0.005) return { step: 1, lit: 0 };
  const abs = Math.abs(pct);
  const step = STEPS.find((s) => Math.round(abs / s) <= RULER_HALF) ?? STEPS[STEPS.length - 1]!;
  const n = Math.min(RULER_HALF, Math.max(1, Math.round(abs / step)));
  return { step, lit: pct > 0 ? n : -n };
}
