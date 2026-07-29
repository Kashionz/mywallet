/**
 * 主題色系。
 *
 * 每一套只覆寫幾個 CSS 變數，其餘設計 token（髮絲邊、陰影、玻璃透明度…）
 * 全部共用，所以換色不會破壞磨砂玻璃的質感。
 *
 * 漲紅跌綠（--up / --down）刻意不放進主題 —— 損益顏色是讀數據的關鍵，
 * 不應該隨配色改變。
 */

export interface Theme {
  id: string;
  label: string;
  /** 設定面板色票用的代表色 */
  swatch: string;
  vars: Record<string, string>;
}

const chart = (...colors: string[]): Record<string, string> =>
  Object.fromEntries(colors.map((c, i) => [`--chart-${i + 1}`, c]));

export const THEMES: Theme[] = [
  {
    id: 'indigo',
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

export const getTheme = (id: string): Theme =>
  THEMES.find((t) => t.id === id) ?? THEMES[0]!;

/** 把主題寫進 :root 的 CSS 變數，畫面會即時反應 */
export function applyTheme(id: string): void {
  const theme = getTheme(id);
  const root = document.documentElement;
  for (const [key, value] of Object.entries(theme.vars)) {
    root.style.setProperty(key, value);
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
