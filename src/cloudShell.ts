/**
 * 是否為「雲端客戶端殼」（iOS Tauri）：打雲端 API、走 mobile OAuth，不連本機後端。
 */

let modePromise: Promise<'local' | 'cloud'> | null = null;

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
