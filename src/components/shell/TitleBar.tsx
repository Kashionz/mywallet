import { useEffect, useState } from 'react';
import type { WindowChrome } from '../../tauri';

/**
 * 視窗頂端 32px 的拖曳帶（`--titlebar-h`），跟三欄一體、沒有自己的底色。
 *
 * 原生標題列已經拿掉（Windows 關框、macOS Overlay），這條帶子補回拖曳與雙擊最大化；
 * Windows 另外在右側畫最小化／最大化／關閉三顆鈕（照 Win11 尺寸與行為）。
 * 掛在自己的 React root（main.tsx），App 或 ErrorBoundary 掛掉時視窗照樣能拖、能關。
 *
 * 三顆鈕不進 Tab 順序（原生標題列也不能 Tab 到）；鍵盤有 Alt+F4、Win+方向鍵。
 */

type AppWindow = Awaited<ReturnType<typeof loadWindow>>;

const loadWindow = async () => (await import('@tauri-apps/api/window')).getCurrentWindow();

const GLYPH = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.1,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  viewBox: '0 0 10 10',
  'aria-hidden': true,
} as const;

export default function TitleBar({ chrome }: { chrome: Exclude<WindowChrome, 'native'> }) {
  const [win, setWin] = useState<AppWindow | null>(null);
  const [maximized, setMaximized] = useState(false);
  // 失焦時鈕的符號變淡，跟 Win11 原生標題列一樣
  const [focused, setFocused] = useState(() => document.hasFocus());

  useEffect(() => {
    const on = () => setFocused(true);
    const off = () => setFocused(false);
    window.addEventListener('focus', on);
    window.addEventListener('blur', off);
    return () => {
      window.removeEventListener('focus', on);
      window.removeEventListener('blur', off);
    };
  }, []);

  useEffect(() => {
    if (chrome !== 'custom') return;
    let alive = true;
    let unlisten: (() => void) | undefined;
    void (async () => {
      try {
        const w = await loadWindow();
        if (!alive) return;
        setWin(w);
        const sync = async () => {
          const max = await w.isMaximized();
          if (alive) setMaximized(max);
        };
        await sync();
        // 最大化可能來自雙擊拖曳帶、Win+↑、拖到螢幕頂端：一律看 resize 之後的實際狀態
        const stop = await w.onResized(() => void sync());
        if (alive) unlisten = stop;
        else stop();
      } catch {
        /* 不在 Tauri 裡：鈕留著但按了沒反應 */
      }
    })();
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [chrome]);

  return (
    <div className="titlebar" data-tauri-drag-region data-focused={focused ? undefined : 'false'}>
      {chrome === 'custom' && (
        <div className="titlebar-controls">
          <button
            type="button"
            className="titlebar-btn"
            title="最小化"
            aria-label="最小化"
            tabIndex={-1}
            onClick={() => void win?.minimize()}
          >
            <svg {...GLYPH}>
              <path d="M0.5 5h9" />
            </svg>
          </button>
          <button
            type="button"
            className="titlebar-btn"
            title={maximized ? '還原' : '最大化'}
            aria-label={maximized ? '還原' : '最大化'}
            tabIndex={-1}
            onClick={() => void win?.toggleMaximize()}
          >
            {maximized ? (
              <svg {...GLYPH}>
                <rect x="0.5" y="2.5" width="7" height="7" rx="1.2" />
                <path d="M2.5 2.5V1.7A1.2 1.2 0 0 1 3.7 0.5h4.6a1.2 1.2 0 0 1 1.2 1.2v4.6a1.2 1.2 0 0 1-1.2 1.2H7.5" />
              </svg>
            ) : (
              <svg {...GLYPH}>
                <rect x="0.5" y="0.5" width="9" height="9" rx="1.4" />
              </svg>
            )}
          </button>
          <button
            type="button"
            className="titlebar-btn close"
            title="關閉"
            aria-label="關閉"
            tabIndex={-1}
            // 關閉只是收到系統匣（lib.rs 的 CloseRequested），跟原生 X 一樣
            onClick={() => void win?.close()}
          >
            <svg {...GLYPH}>
              <path d="M0.8 0.8l8.4 8.4M9.2 0.8l-8.4 8.4" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );
}
