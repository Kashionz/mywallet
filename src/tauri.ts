/**
 * Tauri 原生指令的細封裝。
 *
 * 在純瀏覽器模式（start-web.bat）下沒有 Tauri，這些函式會安靜地回報「不支援」，
 * 讓介面可以把相關選項隱藏起來而不是壞掉。
 */

async function invokeSafe<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<T>(cmd, args);
  } catch {
    return null;
  }
}

export const isDesktop = async (): Promise<boolean> =>
  (await invokeSafe<string>('backend_base_url')) !== null;

export const getAutostart = async (): Promise<boolean | null> =>
  invokeSafe<boolean>('autostart_enabled');

export const setAutostart = async (enabled: boolean): Promise<boolean | null> =>
  invokeSafe<boolean>('set_autostart', { enabled });

/** SDK 原生連線卡住時，重啟 App 自己管理的 Python 後端並取得新權杖。 */
export async function restartBrokerBackend(): Promise<string> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<string>('restart_broker_backend');
}

/**
 * 標題列由誰畫（Rust `window_chrome`）：`custom` = Windows，前端畫三顆視窗鈕；
 * `overlay` = macOS，原生紅綠燈浮在內容上；`native` = 瀏覽器／iOS，前端什麼都不畫。
 */
export type WindowChrome = 'custom' | 'overlay' | 'native';

export async function detectWindowChrome(): Promise<WindowChrome> {
  const kind = await invokeSafe<string>('window_chrome');
  return kind === 'custom' || kind === 'overlay' ? kind : 'native';
}

/** 主視窗是隱藏開窗的：外觀套好、第一格畫完再叫 Rust 顯示，免得先閃白底。 */
export async function revealMainWindow(): Promise<void> {
  await invokeSafe('main_window_ready');
}

/**
 * 原生視窗的深淺色跟著 App 走（系統選單、視窗陰影、Mac 紅綠燈）。
 * `system` 交回給系統（null），不然會把 WebView 的 prefers-color-scheme 釘死。
 */
export async function syncNativeTheme(mode: 'system' | 'light' | 'dark'): Promise<void> {
  try {
    const { isTauri } = await import('@tauri-apps/api/core');
    if (!isTauri()) return;
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setTheme(mode === 'system' ? null : mode);
  } catch {
    /* iOS／舊殼不支援：忽略 */
  }
}
