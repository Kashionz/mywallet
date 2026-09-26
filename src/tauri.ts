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
