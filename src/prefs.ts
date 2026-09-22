/**
 * 介面偏好設定（存這台電腦，不寫進 config.ini）。
 *
 * 主題色系在 theme.ts 自己管，這裡放其他顯示相關的開關。
 */

import type { Page } from './types';

const KEY_DIVIDENDS = 'mywallet.includeDividends';
const KEY_PAGE = 'mywallet.page';
const KEY_COLLAPSED = 'mywallet.sidebarCollapsed';

const PAGES: readonly Page[] = [
  'overview',
  'stocks',
  'cash',
  'income',
  'liabilities',
  'expenses',
  'targets',
  'trades',
  'history',
];

function read(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}

function write(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    /* WebView 停用儲存時忽略 */
  }
}

/** 損益是否含已領股利。預設不含，與券商對帳單的呈現一致。 */
export const loadIncludeDividends = (): boolean => read(KEY_DIVIDENDS, false);
export const saveIncludeDividends = (value: boolean): void => write(KEY_DIVIDENDS, value);

/** 側邊欄是否收合成圖示條。 */
export const loadSidebarCollapsed = (): boolean => read(KEY_COLLAPSED, false);
export const saveSidebarCollapsed = (value: boolean): void => write(KEY_COLLAPSED, value);

/** 上次看的分頁，下次開 App 直接回到那裡。 */
export function loadPage(): Page {
  try {
    const v = localStorage.getItem(KEY_PAGE);
    if (v === 'expenses') return 'income';
    return PAGES.includes(v as Page) ? (v as Page) : 'overview';
  } catch {
    return 'overview';
  }
}

export function savePage(value: Page): void {
  try {
    localStorage.setItem(KEY_PAGE, value);
  } catch {
    /* 忽略 */
  }
}
