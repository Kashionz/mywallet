/**
 * 介面偏好設定（存這台電腦，不寫進 config.ini）。
 *
 * 主題色系在 theme.ts 自己管，表格密度在 density.ts，這裡放其他顯示相關的開關。
 */

import { DEFAULT_VIEW, migrateLegacyPage, parseView, viewKey, type View } from './nav';

const KEY_DIVIDENDS = 'mywallet.includeDividends';
const KEY_VIEW = 'mywallet.view';
/** 舊版的平排分頁。只讀不寫，用來把升級前的最後位置帶過來 */
const KEY_LEGACY_PAGE = 'mywallet.page';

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

/**
 * 上次看的群組／子分頁，下次開 App 直接回到那裡。
 *
 * 新 key 沒有值時讀舊的 `mywallet.page`（8 個平排分頁）換算過來 —— 升級後
 * 第一次打開還是停在原本那一頁，而不是被丟回總覽。
 */
export function loadView(): View {
  try {
    return (
      parseView(localStorage.getItem(KEY_VIEW)) ??
      migrateLegacyPage(localStorage.getItem(KEY_LEGACY_PAGE)) ??
      DEFAULT_VIEW
    );
  } catch {
    return DEFAULT_VIEW;
  }
}

export function saveView(value: View): void {
  try {
    localStorage.setItem(KEY_VIEW, viewKey(value));
  } catch {
    /* 忽略 */
  }
}
