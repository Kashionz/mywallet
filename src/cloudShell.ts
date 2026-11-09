/**
 * 是否為「雲端客戶端殼」（iOS Tauri）：打雲端 API、走 mobile OAuth，不連本機後端。
 */

import { getAuthToken } from './authToken';

let modePromise: Promise<'local' | 'cloud'> | null = null;
let cloudBasePromise: Promise<string> | null = null;

export async function getAppMode(): Promise<'local' | 'cloud'> {
  if (!modePromise) {
    modePromise = (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const mode = await invoke<string>('app_mode');
        return mode === 'cloud' ? 'cloud' : 'local';
      } catch {
        return 'local';
      }
    })();
  }
  return modePromise;
}

export async function isCloudShell(): Promise<boolean> {
  return (await getAppMode()) === 'cloud';
}

/** 雲端 API 根；cloud 殼用 invoke；瀏覽器同源用 '' */
export async function cloudApiBase(): Promise<string> {
  if (!cloudBasePromise) {
    cloudBasePromise = (async () => {
      if (await isCloudShell()) {
        try {
          const { invoke } = await import('@tauri-apps/api/core');
          return (await invoke<string>('backend_base_url')).replace(/\/$/, '');
        } catch {
          // 網址在建置時指定（scripts/build-ios.mjs），取不到就是建置設定有問題，不猜一個退回值
          throw new Error('無法取得雲端服務網址，請用 npm run app:ios -- --url 重新建置');
        }
      }
      return '';
    })();
  }
  return cloudBasePromise;
}

export function hasSessionBearer(): boolean {
  return Boolean(getAuthToken());
}
