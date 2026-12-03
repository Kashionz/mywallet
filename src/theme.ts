/**
 * 主題色系與漲跌色偏好。
 *
 * 每一套主題只覆寫行動色與圖表色，其餘設計 token（底色、文字、髮絲線）全部共用。
 *
 * 漲跌色（--up / --down）不隨主題色系變，但使用者可在設定裡在
 * 「紅漲綠跌」（台股慣例）與「綠漲紅跌」（國際慣例）之間切換。
 * 語意仍是 .up = 上漲／獲利、.down = 下跌／虧損，只換實際色值。
 */

import { syncNativeTheme } from './tauri';

export interface Theme {
  id: string;
  label: string;
  /** 設定面板色票用的代表色 */
  swatch: string;
  /** 淺色模式的主色與圖表色 */
  vars: Record<string, string>;
  /** 深色模式只換主色（深底上要用亮一點的版本才過對比）；畫布由 CSS 決定 */
  darkVars: Record<string, string>;
}

const chart = (...colors: string[]): Record<string, string> =>
  Object.fromEntries(colors.map((c, i) => [`--chart-${i + 1}`, c]));

/**
 * 主題只換「行動色」與圖表色。底色、文字、髮絲線全站固定（暖灰白／近黑），
 * 所以換主題不會改變整體質感，只改按鈕、選取、連結與圖表的顏色。
 */
export const THEMES: Theme[] = [
  {
    id: 'indigo',
    label: '靛藍',
    swatch: '#4338ca',
    vars: {
      '--accent': '#4338ca',
      '--accent-hover': '#3730a3',
      '--accent-2': '#6366f1',
      ...chart('#4338ca', '#0ea5e9', '#f59e0b', '#14b8a6', '#a855f7', '#ec4899', '#64748b', '#84cc16'),
    },
    darkVars: { '--accent': '#818cf8', '--accent-hover': '#a5b4fc', '--accent-2': '#a5b4fc' },
  },
  {
    id: 'violet',
    label: '紫羅蘭',
    swatch: '#6d28d9',
    vars: {
      '--accent': '#6d28d9',
      '--accent-hover': '#5b21b6',
      '--accent-2': '#8b5cf6',
      ...chart('#6d28d9', '#0ea5e9', '#f59e0b', '#14b8a6', '#ec4899', '#6366f1', '#64748b', '#84cc16'),
    },
    darkVars: { '--accent': '#a78bfa', '--accent-hover': '#c4b5fd', '--accent-2': '#c4b5fd' },
  },
  {
    id: 'teal',
    label: '青碧',
    swatch: '#0f766e',
    vars: {
      '--accent': '#0f766e',
      '--accent-hover': '#115e59',
      '--accent-2': '#0891b2',
      ...chart('#0f766e', '#0ea5e9', '#f59e0b', '#6366f1', '#a855f7', '#ec4899', '#64748b', '#84cc16'),
    },
    darkVars: { '--accent': '#2dd4bf', '--accent-hover': '#5eead4', '--accent-2': '#67e8f9' },
  },
  {
    id: 'amber',
    label: '琥珀',
    swatch: '#b45309',
    vars: {
      '--accent': '#b45309',
      '--accent-hover': '#92400e',
      '--accent-2': '#d97706',
      ...chart('#b45309', '#0ea5e9', '#14b8a6', '#6366f1', '#a855f7', '#ec4899', '#64748b', '#84cc16'),
    },
    darkVars: { '--accent': '#fbbf24', '--accent-hover': '#fcd34d', '--accent-2': '#fcd34d' },
  },
  {
    id: 'rose',
    label: '玫瑰',
    swatch: '#be123c',
    vars: {
      '--accent': '#be123c',
      '--accent-hover': '#9f1239',
      '--accent-2': '#e11d48',
      ...chart('#be123c', '#0ea5e9', '#f59e0b', '#14b8a6', '#a855f7', '#6366f1', '#64748b', '#84cc16'),
    },
    darkVars: { '--accent': '#fb7185', '--accent-hover': '#fda4af', '--accent-2': '#fda4af' },
  },
  {
    id: 'slate',
    label: '石墨',
    swatch: '#334155',
    vars: {
      '--accent': '#334155',
      '--accent-hover': '#1e293b',
      '--accent-2': '#64748b',
      ...chart('#334155', '#0ea5e9', '#f59e0b', '#14b8a6', '#a855f7', '#ec4899', '#94a3b8', '#84cc16'),
    },
    darkVars: { '--accent': '#cbd5e1', '--accent-hover': '#e2e8f0', '--accent-2': '#e2e8f0' },
  },
];

export const DEFAULT_THEME = 'indigo';
const STORAGE_KEY = 'mywallet.theme';
const TREND_KEY = 'mywallet.trendPalette';

/** 台股慣例紅／國際慣例綠 */
const TREND_RED = '#d7263d';
const TREND_GREEN = '#0f9d58';

/**
 * 漲跌色盤。
 * - `red-up`：紅漲綠跌（預設，台股）
 * - `green-up`：綠漲紅跌（國際）
 */
export type TrendPalette = 'red-up' | 'green-up';

export const TREND_PALETTES: {
  id: TrendPalette;
  label: string;
  hint: string;
  up: string;
  down: string;
}[] = [
  {
    id: 'red-up',
    label: '紅漲綠跌',
    hint: '台股慣例',
    up: TREND_RED,
    down: TREND_GREEN,
  },
  {
    id: 'green-up',
    label: '綠漲紅跌',
    hint: '國際慣例',
    up: TREND_GREEN,
    down: TREND_RED,
  },
];

export const DEFAULT_TREND_PALETTE: TrendPalette = 'red-up';

export const getTheme = (id: string): Theme =>
  THEMES.find((t) => t.id === id) ?? THEMES[0]!;

/** 目前套用中的主題與漲跌色：切換深淺色時要用同一組值重新套一次 */
let currentTheme = DEFAULT_THEME;

/** 把主題寫進 :root 的 CSS 變數，畫面會即時反應 */
export function applyTheme(id: string): void {
  const theme = getTheme(id);
  currentTheme = theme.id;
  const root = document.documentElement;
  // 舊版把畫布寫成 inline style；現在畫布由 CSS 依深淺色決定，清掉才不會壓過去
  root.style.removeProperty('--canvas');
  const dark = root.dataset.mode === 'dark';
  for (const [key, value] of Object.entries(theme.vars)) {
    root.style.setProperty(key, dark && theme.darkVars[key] ? theme.darkVars[key]! : value);
  }
  root.dataset.theme = theme.id;
}

export function loadTheme(): string {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved && THEMES.some((t) => t.id === saved)) return saved;
  } catch {
    /* WebView 停用儲存時就用預設值 */
  }
  return DEFAULT_THEME;
}

export function saveTheme(id: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    /* 忽略 */
  }
}

export function getTrendPalette(id: string): (typeof TREND_PALETTES)[number] {
  return TREND_PALETTES.find((p) => p.id === id) ?? TREND_PALETTES[0]!;
}

/**
 * 覆寫 --up / --down。
 * .up / .down（`selectors/holdings.trendOf`）、交易紀錄買進／賣出標（`.wb-badge.up/.down`）
 * 全部讀這兩個變數，所以換「紅漲綠跌／綠漲紅跌」會一起跟著變。
 */
export function applyTrendPalette(id: TrendPalette): void {
  const pal = getTrendPalette(id);
  const root = document.documentElement;
  root.style.setProperty('--up', pal.up);
  root.style.setProperty('--down', pal.down);
  root.dataset.trend = pal.id;
}

export function loadTrendPalette(): TrendPalette {
  try {
    const saved = localStorage.getItem(TREND_KEY);
    if (saved === 'red-up' || saved === 'green-up') return saved;
  } catch {
    /* 忽略 */
  }
  return DEFAULT_TREND_PALETTE;
}

export function saveTrendPalette(id: TrendPalette): void {
  try {
    localStorage.setItem(TREND_KEY, id);
  } catch {
    /* 忽略 */
  }
}

/**
 * 外觀模式：淺色／深色／跟隨系統（預設）。
 *
 * 寫 `:root[data-mode]`，深色的 token 在 styles/01-tokens.css（`:root[data-mode='dark']`）。
 * 主色是 inline style 寫的（壓過樣式表），深淺色用不同版本，所以換模式要把主題再套一次。
 */
export type Appearance = 'system' | 'light' | 'dark';

export const APPEARANCES: readonly { id: Appearance; label: string }[] = [
  { id: 'system', label: '跟隨系統' },
  { id: 'light', label: '淺色' },
  { id: 'dark', label: '深色' },
];

export const DEFAULT_APPEARANCE: Appearance = 'system';
const APPEARANCE_KEY = 'mywallet.appearance';

const darkQuery = (): MediaQueryList | null =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;

export const resolveAppearance = (mode: Appearance): 'light' | 'dark' =>
  mode === 'system' ? (darkQuery()?.matches ? 'dark' : 'light') : mode;

let currentAppearance: Appearance = DEFAULT_APPEARANCE;
let systemListening = false;

export function applyAppearance(mode: Appearance): void {
  currentAppearance = mode;
  document.documentElement.dataset.mode = resolveAppearance(mode);
  applyTheme(currentTheme);
  void syncNativeTheme(mode);
  // 跟隨系統：系統切深淺色時跟著換。只掛一次，每次觸發讀當下的偏好
  const query = darkQuery();
  if (query && !systemListening) {
    systemListening = true;
    query.addEventListener?.('change', () => {
      if (currentAppearance === 'system') applyAppearance('system');
    });
  }
}

export function loadAppearance(): Appearance {
  try {
    const saved = localStorage.getItem(APPEARANCE_KEY);
    if (saved === 'system' || saved === 'light' || saved === 'dark') return saved;
  } catch {
    /* 忽略 */
  }
  return DEFAULT_APPEARANCE;
}

export function saveAppearance(mode: Appearance): void {
  try {
    localStorage.setItem(APPEARANCE_KEY, mode);
  } catch {
    /* 忽略 */
  }
}
