/**
 * 手機版的「刻度」：一格＝1%。比例條、刻度盤都用這一份分格，畫面上數得出來的格數
 * 跟旁邊寫的百分比是同一件事。純函式。
 */

/**
 * 把各項分到 `total` 格（最大餘數法，合計剛好 `total`）。
 * 有值但不到一格的項目至少留一格 —— 不然 0.4% 的部位會從圖上消失。
 * 負數與非數字當 0；全部是 0 時每一項都是 0 格。
 */
export function allocateTicks(values: readonly number[], total = 100): number[] {
  const safe = values.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const sum = safe.reduce((a, v) => a + v, 0);
  if (sum <= 0) return safe.map(() => 0);
  const exact = safe.map((v) => (v / sum) * total);
  const out = exact.map((v) => (v > 0 ? Math.max(1, Math.floor(v)) : 0));
  let left = total - out.reduce((a, v) => a + v, 0);
  // 還有剩：給餘數最大的；超過（很多小項各佔一格）：從格數最多的扣
  const byRest = exact.map((v, i) => ({ i, rest: v - Math.floor(v), low: v < 1 })).sort((a, b) => Number(a.low) - Number(b.low) || b.rest - a.rest);
  for (let k = 0; left > 0; k = (k + 1) % byRest.length) {
    const { i } = byRest[k]!;
    if (exact[i]! > 0) {
      out[i]! += 1;
      left -= 1;
    }
  }
  while (left < 0) {
    const i = out.indexOf(Math.max(...out));
    if (out[i]! <= 1) break;
    out[i]! -= 1;
    left += 1;
  }
  return out;
}

/** 進度的格數（已還 3 期／共 10 期 → 3 格）。有進度至少 1 格，沒滿不會畫成滿格 */
export function filledTicks(value: number, max: number, total: number): number {
  if (!(max > 0) || !(value > 0) || !Number.isFinite(value)) return 0;
  if (value >= max) return total;
  return Math.min(total - 1, Math.max(1, Math.round((value / max) * total)));
}
