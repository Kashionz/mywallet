/**
 * 主題色系與漲跌色偏好。
 *
 * 每一套主題只覆寫幾個 CSS 變數，其餘設計 token（髮絲邊、陰影、玻璃透明度…）
 * 全部共用，所以換色不會破壞磨砂玻璃的質感。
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
  vars: Record<string, string>;
  /** 深色模式的畫布（帶一點主題色相的近黑）。主色與圖表色深淺共用 */
  darkCanvas: string;
}

const chart = (...colors: string[]): Record<string, string> =>
  Object.fromEntries(colors.map((c, i) => [`--chart-${i + 1}`, c]));

export const THEMES: Theme[] = [
  {
    id: 'indigo',
    darkCanvas: '#101219',
    label: '靛藍',
    swatch: '#5e81f4',
    vars: {
      '--accent': '#5e81f4',
      '--accent-hover': '#4d72ee',
      '--accent-2': '#8b60db',
      '--canvas': '#eceff5',
      ...chart('#5e81f4', '#8b60db', '#38b6ff', '#f2a33c', '#3ecfaf', '#ef6f9b', '#7c8db5', '#c084fc'),
    },
  },
  {
    id: 'violet',
    darkCanvas: '#121019',
    label: '紫羅蘭',
    swatch: '#8b5cf6',
    vars: {
      '--accent': '#8b5cf6',
      '--accent-hover': '#7c4ded',
      '--accent-2': '#c084fc',
      '--canvas': '#f0ecf6',
      ...chart('#8b5cf6', '#c084fc', '#6366f1', '#e879b9', '#38bdf8', '#f0abfc', '#8b8db5', '#a78bfa'),
    },
  },
  {
    id: 'teal',
    darkCanvas: '#0d1414',
    label: '青碧',
    swatch: '#0d9488',
    vars: {
      '--accent': '#0d9488',
      '--accent-hover': '#0b8378',
      '--accent-2': '#0ea5e9',
      '--canvas': '#e9f1f0',
      ...chart('#0d9488', '#0ea5e9', '#5eead4', '#f59e0b', '#6366f1', '#f472b6', '#7d918f', '#22d3ee'),
    },
  },
  {
    id: 'amber',
    darkCanvas: '#15120d',
    label: '琥珀',
    swatch: '#d97706',
    vars: {
      '--accent': '#d97706',
      '--accent-hover': '#c26a05',
      '--accent-2': '#f59e0b',
      '--canvas': '#f4efe6',
      ...chart('#d97706', '#f59e0b', '#a16207', '#0d9488', '#6366f1', '#ef6f9b', '#9a8f7d', '#fbbf24'),
    },
  },
  {
    id: 'rose',
    darkCanvas: '#161012',
    label: '玫瑰',
    swatch: '#e11d48',
    vars: {
      '--accent': '#e11d48',
      '--accent-hover': '#c81741',
      '--accent-2': '#f472b6',
      '--canvas': '#f4ecee',
      ...chart('#e11d48', '#f472b6', '#a21caf', '#f59e0b', '#0d9488', '#6366f1', '#a1888d', '#fb7185'),
    },
  },
  {
    id: 'slate',
    darkCanvas: '#111316',
    label: '石墨',
    swatch: '#475569',
    vars: {
      '--accent': '#475569',
      '--accent-hover': '#3b4859',
      '--accent-2': '#64748b',
      '--canvas': '#eceef0',
      ...chart('#475569', '#64748b', '#94a3b8', '#0d9488', '#d97706', '#6366f1', '#a8b0ba', '#334155'),
    },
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
  for (const [key, value] of Object.entries(theme.vars)) {
    root.style.setProperty(key, value);
  }
  if (root.dataset.mode === 'dark') root.style.setProperty('--canvas', theme.darkCanvas);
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
 * 寫 `:root[data-mode]`，深色的 token 只在 styles.css 一個地方（`:root[data-mode='dark']`）。
 * 主題的畫布是 inline style 寫的（壓過樣式表），所以換模式要把主題再套一次。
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
