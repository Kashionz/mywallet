import type { CSSProperties } from 'react';

/**
 * 進度條／佔比條的填色（UI Stacks progress 的做法）：填色元素本身佔滿軌道，
 * 用帶圓角的 `clip-path: inset(0 X 0 0 round r)` 露出比例。數值變了只重畫、
 * 不重排（以前是 width 過渡，每一格都觸發版面重排）；圓角端點跟原本的
 * 窄條一模一樣，不像 scaleX 會把圓角壓扁。
 *
 * 填色元素要加上 `className="fill fx-fill"`；圓角在 `24-fx-progress.css` 依各處的
 * 條（`--fx-r`）設定。
 *
 * @param pct 0..100（超出會夾住）
 */
export function fillStyle(pct: number, extra?: CSSProperties): CSSProperties {
  const p = Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
  return { '--fx-p': `${Math.round(p * 100) / 100}%`, ...extra } as CSSProperties;
}


const pctText = (p: number) => `${Math.round((Number.isFinite(p) ? Math.max(0, p) : 0) * 100) / 100}%`;

/**
 * 好幾段並排的條（資產組成 `.oh-bar`）：每段都蓋滿整條，各自用 inset() 裁出
 * 自己那一段 —— 起點 `--fx-s` ＝ 前面各段的寬＋段間縫，寬 `--fx-w` ＝ 自己的
 * 比例（至少 minPx）。排出來的位置跟以前 flex 一段接一段（`flex: none`、
 * `min-width`、`gap`）完全一樣，但比例變了只重畫、不重排。
 *
 * @param pcts 每一段的比例（0..100），依畫的順序
 */
export function segmentStyle(
  pcts: readonly number[],
  i: number,
  { gapPx, minPx }: { gapPx: number; minPx: number },
  extra?: CSSProperties,
): CSSProperties {
  const width = (p: number) => `max(${pctText(p)}, ${minPx}px)`;
  const before = pcts.slice(0, i).map(width);
  const start = before.length ? `calc(${before.join(' + ')} + ${i * gapPx}px)` : '0px';
  return { '--fx-s': start, '--fx-w': width(pcts[i] ?? 0), ...extra } as CSSProperties;
}
