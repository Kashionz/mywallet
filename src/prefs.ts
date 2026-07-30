/**
 * 介面偏好設定（存這台電腦，不寫進 config.ini）。
 *
 * 主題色系在 theme.ts 自己管，這裡放其他顯示相關的開關。
 */

const KEY_DIVIDENDS = 'mywallet.includeDividends';
const KEY_HISTORY = 'mywallet.showHistory';
const KEY_TARGETS = 'mywallet.showTargets';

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

/** 淨值走勢圖是否展開。預設收起，需要時才佔版面。 */
export const loadShowHistory = (): boolean => read(KEY_HISTORY, false);
export const saveShowHistory = (value: boolean): void => write(KEY_HISTORY, value);

/** 目標配置面板是否展開。預設收起。 */
export const loadShowTargets = (): boolean => read(KEY_TARGETS, false);
export const saveShowTargets = (value: boolean): void => write(KEY_TARGETS, value);
