/**
 * 表格密度：控制桌機表格的列高（`--rpy` = 列的上下 padding）。
 *
 * 跟主題色系一樣只是這台電腦的顯示偏好，存 localStorage。
 * CSS 端是 `:root[data-density=…]` 覆寫 `--rpy`，這裡只負責切 data 屬性，
 * 數值只寫在 styles.css 一個地方。手機的列高是固定的，不受這個設定影響。
 */

export type Density = 'comfortable' | 'standard' | 'compact';

export const DENSITIES: readonly { id: Density; label: string; rowPad: string }[] = [
  { id: 'comfortable', label: '寬鬆', rowPad: '12px' },
  { id: 'standard', label: '標準', rowPad: '7px' },
  { id: 'compact', label: '緊密', rowPad: '4px' },
];

export const DEFAULT_DENSITY: Density = 'standard';
const STORAGE_KEY = 'mywallet.density';

const isDensity = (value: unknown): value is Density =>
  DENSITIES.some((d) => d.id === value);

export function loadDensity(): Density {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (isDensity(saved)) return saved;
  } catch {
    /* WebView 停用儲存時就用預設值 */
  }
  return DEFAULT_DENSITY;
}

export function saveDensity(value: Density): void {
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch {
    /* 忽略 */
  }
}

export function applyDensity(value: Density): void {
  document.documentElement.dataset.density = value;
}
