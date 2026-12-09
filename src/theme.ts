/**
 * 主題色系與漲跌色偏好。
 *
 * 每一套主題覆寫主色、圖表色與淺色模式的畫布／側欄色調；文字、髮絲線、深色底全部共用。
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
  /** 淺色模式：主色、圖表色，以及帶主題色調的畫布／側欄 */
  vars: Record<string, string>;
  /** 深色模式只換主色（深底上用亮的粉彩版本）；畫布由 CSS 的深色 token 決定 */
  darkVars: Record<string, string>;
}

const chart = (...colors: string[]): Record<string, string> =>
  Object.fromEntries(colors.map((c, i) => [`--chart-${i + 1}`, c]));

/**
 * 只在淺色模式套用的變數：深色模式的畫布／側欄由 CSS 決定，這幾個要從 inline style 拿掉，
 * 不然會壓過 `:root[data-mode='dark']`。
 */
const LIGHT_ONLY = new Set(['--canvas', '--side', '--side-active']);

/**
 * 配色照 Copilot Money（2026-12 第三版）：內容區純白、側欄是主題的淡色調、海軍藍文字、
 * 明亮主色（只壓深到白字過 AA）。換主題就換側欄與強調色的色調。
 */
export const THEMES: Theme[] = [
  {
    id: 'indigo',
    label: '晴藍',
    swatch: '#3a70e3',
    vars: {
      '--accent': '#3a70e3',
      '--accent-hover': '#2f62d1',
      '--accent-2': '#6d9af5',
      '--canvas': '#ffffff',
      '--side': '#f1f7fe',
      '--side-active': '#e3edfc',
      ...chart('#3a70e3', '#6d5fe0', '#02afac', '#f58000', '#c4519f', '#4a9fe8', '#8b95ac', '#e7b10a'),
    },
    darkVars: { '--accent': '#7aa5ff', '--accent-hover': '#9dbcff', '--accent-2': '#9dbcff' },
  },
  {
    id: 'violet',
    label: '紫羅蘭',
    swatch: '#7353e8',
    vars: {
      '--accent': '#7353e8',
      '--accent-hover': '#6443d9',
      '--accent-2': '#9b84f5',
      '--canvas': '#ffffff',
      '--side': '#f5f2fe',
      '--side-active': '#e9e3fd',
      ...chart('#7353e8', '#3a70e3', '#02afac', '#f58000', '#c4519f', '#4a9fe8', '#8b95ac', '#e7b10a'),
    },
    darkVars: { '--accent': '#b9a3ff', '--accent-hover': '#cbbaff', '--accent-2': '#cbbaff' },
  },
  {
    id: 'teal',
    label: '青碧',
    swatch: '#0e7f76',
    vars: {
      '--accent': '#0e7f76',
      '--accent-hover': '#0b6e66',
      '--accent-2': '#3fb3a6',
      '--canvas': '#ffffff',
      '--side': '#eef9f7',
      '--side-active': '#daf0eb',
      ...chart('#0e7f76', '#3a70e3', '#6d5fe0', '#f58000', '#c4519f', '#4a9fe8', '#8b95ac', '#e7b10a'),
    },
    darkVars: { '--accent': '#5fd4c4', '--accent-hover': '#84e0d3', '--accent-2': '#84e0d3' },
  },
  {
    id: 'amber',
    label: '杏桃',
    swatch: '#b75b17',
    vars: {
      '--accent': '#b75b17',
      '--accent-hover': '#a14e12',
      '--accent-2': '#e08a4a',
      '--canvas': '#ffffff',
      '--side': '#fdf5ee',
      '--side-active': '#f7e4d3',
      ...chart('#b75b17', '#3a70e3', '#6d5fe0', '#02afac', '#c4519f', '#4a9fe8', '#8b95ac', '#e7b10a'),
    },
    darkVars: { '--accent': '#ffb27a', '--accent-hover': '#ffc59b', '--accent-2': '#ffc59b' },
  },
  {
    id: 'rose',
    label: '櫻花粉',
    swatch: '#cc3d77',
    vars: {
      '--accent': '#cc3d77',
      '--accent-hover': '#b7326a',
      '--accent-2': '#e77aa6',
      '--canvas': '#ffffff',
      '--side': '#fdf2f6',
      '--side-active': '#f8dfe9',
      ...chart('#cc3d77', '#3a70e3', '#6d5fe0', '#02afac', '#f58000', '#4a9fe8', '#8b95ac', '#e7b10a'),
    },
    darkVars: { '--accent': '#ff9ec4', '--accent-hover': '#ffb8d4', '--accent-2': '#ffb8d4' },
  },
  {
    id: 'slate',
    label: '石墨',
    swatch: '#4f5b73',
    vars: {
      '--accent': '#4f5b73',
      '--accent-hover': '#414b61',
      '--accent-2': '#7d879c',
      '--canvas': '#ffffff',
      '--side': '#f3f5f8',
      '--side-active': '#e3e7ed',
      ...chart('#4f5b73', '#3a70e3', '#6d5fe0', '#02afac', '#f58000', '#c4519f', '#4a9fe8', '#e7b10a'),
    },
    darkVars: { '--accent': '#c3cbd9', '--accent-hover': '#d6dce6', '--accent-2': '#d6dce6' },
  },
];

export const DEFAULT_THEME = 'indigo';
const STORAGE_KEY = 'mywallet.theme';
const TREND_KEY = 'mywallet.trendPalette';

/** 漲跌色（Copilot Money 的橘紅／綠，壓深到過 AA）。台股慣例紅漲綠跌，可切換 */
const TREND_RED = '#cc3c1d';
const TREND_GREEN = '#147d50';
/** 深色底上的亮版（淺色版在深底上只有 3.5:1） */
const TREND_RED_DARK = '#ff6b4a';
const TREND_GREEN_DARK = '#34c784';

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
  /** 深色模式用的亮版 */
  darkUp: string;
  darkDown: string;
}[] = [
  {
    id: 'red-up',
    label: '紅漲綠跌',
    hint: '台股慣例',
    up: TREND_RED,
    down: TREND_GREEN,
    darkUp: TREND_RED_DARK,
    darkDown: TREND_GREEN_DARK,
  },
  {
    id: 'green-up',
    label: '綠漲紅跌',
    hint: '國際慣例',
    up: TREND_GREEN,
    down: TREND_RED,
    darkUp: TREND_GREEN_DARK,
    darkDown: TREND_RED_DARK,
  },
];

export const DEFAULT_TREND_PALETTE: TrendPalette = 'red-up';

export const getTheme = (id: string): Theme =>
  THEMES.find((t) => t.id === id) ?? THEMES[0]!;

/** 目前套用中的主題與漲跌色：切換深淺色時要用同一組值重新套一次 */
let currentTheme = DEFAULT_THEME;

/**
 * 使用者在設定裡換主題／深淺色／漲跌色時，整頁交叉淡換。
 *
 * 用 View Transitions：瀏覽器把新舊兩張畫面快照交給合成器淡換，主執行緒不用逐格重繪。
 * 以前是對 `*` 加 color／background 的 transition，元素一多每格都要重算樣式、重繪整頁，
 * 切換時明顯掉格。切換期間 `:root[data-theme-switching]` 關掉各元件自己的 transition
 * （20-motion.css），免得按鈕底色在新快照裡又自己慢慢變一次。
 * 不支援 View Transitions 或使用者要求減少動態效果時直接換，不動畫。
 */
export function withThemeTransition(update: () => void): void {
  const root = document.documentElement;
  const reduce =
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const run = () => {
    root.dataset.themeSwitching = '';
    update();
  };
  const done = () => delete root.dataset.themeSwitching;
  if (reduce || typeof document.startViewTransition !== 'function') {
    run();
    requestAnimationFrame(() => requestAnimationFrame(done));
    return;
  }
  document.startViewTransition(run).finished.finally(done);
}

/** 把主題寫進 :root 的 CSS 變數，畫面會即時反應 */
export function applyTheme(id: string): void {
  const theme = getTheme(id);
  currentTheme = theme.id;
  const root = document.documentElement;
  const dark = root.dataset.mode === 'dark';
  for (const [key, value] of Object.entries(theme.vars)) {
    if (dark && LIGHT_ONLY.has(key)) root.style.removeProperty(key);
    else root.style.setProperty(key, dark && theme.darkVars[key] ? theme.darkVars[key]! : value);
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
let currentTrend: TrendPalette = 'red-up';

export function applyTrendPalette(id: TrendPalette): void {
  const pal = getTrendPalette(id);
  currentTrend = pal.id;
  const root = document.documentElement;
  const dark = root.dataset.mode === 'dark';
  root.style.setProperty('--up', dark ? pal.darkUp : pal.up);
  root.style.setProperty('--down', dark ? pal.darkDown : pal.down);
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
  // 漲跌色深淺版不同：使用者套過才重套（沒套過就留給 CSS 的預設值）
  if (document.documentElement.dataset.trend) applyTrendPalette(currentTrend);
  void syncNativeTheme(mode);
  // 跟隨系統：系統切深淺色時跟著換。只掛一次，每次觸發讀當下的偏好
  const query = darkQuery();
  if (query && !systemListening) {
    systemListening = true;
    query.addEventListener?.('change', () => {
      if (currentAppearance === 'system') withThemeTransition(() => applyAppearance('system'));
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
