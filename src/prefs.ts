/**
 * 介面偏好設定（存這台電腦，不寫進 config.ini）。
 *
 * 主題色系在 theme.ts 自己管，表格密度在 density.ts，這裡放上次看的位置。
 */

import { DEFAULT_VIEW, migrateLegacyPage, parseView, viewKey, type View } from './nav';

const KEY_VIEW = 'mywallet.view';
/** 舊版的平排分頁。只讀不寫，用來把升級前的最後位置帶過來 */
const KEY_LEGACY_PAGE = 'mywallet.page';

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
