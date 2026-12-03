import { useEffect, useRef, useState } from 'react';
import { api, exchangeMobileCode } from '../api';
import { clearAuthToken, ensureAuthUnlocked, getAuthToken, parseAuthCallbackUrl, setAuthToken, takeOAuthVerifier } from '../authToken';
import { isCloudShell } from '../cloudShell';

/** 開機寬限期：這段時間內連不上後端只說「連線中」，不亮紅字 */
const BOOT_GRACE_MS = 10_000;
/** 第一份 snapshot 回來之前的重試間隔（最後一個之後一直用它） */
const BOOT_RETRY_MS = [500, 1_000, 2_000, 4_000, 5_000];

interface Options {
  hasSnap: boolean;
  needLogin: boolean;
  activeProvider: string | null;
  refreshSeconds: number;
  canBroker: boolean;
  inFlight: React.RefObject<number>;
  pull: (force?: boolean) => Promise<void>;
  setNeedLogin: (next: boolean) => void;
  setError: (msg: string | null) => void;
}

/**
 * 殼層背景生命週期：
 * - 首次載入與開機寬限期內的漸進重試
 * - 依後端設定間隔的背景輪詢
 * - 系統匣「立即更新」事件監聽
 * - 桌面版雲端推送健康告警輪詢
 * - iOS / 原生雲端殼 deep-link OAuth PKCE 登入回呼
 */
export function usePortfolioBootstrap({
  hasSnap,
  needLogin,
  activeProvider,
  refreshSeconds,
  canBroker,
  inFlight,
  pull,
  setNeedLogin,
  setError,
}: Options) {
  const timer = useRef<number | null>(null);
  const [booting, setBooting] = useState(true);
  const [cloudAlert, setCloudAlert] = useState(false);

  // 原生殼 deep link 只攜帶一次性登入碼；verifier 始終留在 App。
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      if (!(await isCloudShell())) return;
      if (cancelled) return;
      if (getAuthToken()) {
        const ok = await ensureAuthUnlocked();
        if (cancelled) return;
        if (!ok) {
          clearAuthToken();
          setNeedLogin(true);
        }
      }
      try {
        const { onOpenUrl } = await import('@tauri-apps/plugin-deep-link');
        if (cancelled) return;
        const dispose = await onOpenUrl((urls) => {
          void (async () => {
            for (const url of urls) {
              if (cancelled) return;
              const parsed = parseAuthCallbackUrl(url);
              if (!parsed) continue;
              const verifier = takeOAuthVerifier(parsed.state);
              if (!verifier) {
                setError('登入狀態不符，請再試一次');
                continue;
              }
              try {
                const token = await exchangeMobileCode(parsed.code, parsed.state, verifier);
                if (cancelled) return;
                setAuthToken(token);
              } catch (error) {
                if (cancelled) return;
                setError(error instanceof Error ? error.message : '登入失敗，請再試一次');
                continue;
              }
              setNeedLogin(false);
              void pull(true);
            }
          })();
        });
        if (cancelled) dispose();
        else unlisten = dispose;
      } catch {
        // 非 iOS 建置或 plugin 未裝
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [pull, setError, setNeedLogin]);

  // 首次載入
  useEffect(() => {
    void pull();
  }, [pull]);

  // 依後端設定間隔定時輪詢
  useEffect(() => {
    if (!hasSnap) return;
    const secs = !activeProvider ? 15 : refreshSeconds;
    if (timer.current) window.clearInterval(timer.current);
    timer.current = window.setInterval(() => {
      if (inFlight.current === 0) void pull();
    }, Math.max(5, secs) * 1000);
    return () => {
      if (timer.current) window.clearInterval(timer.current);
    };
  }, [activeProvider, hasSnap, refreshSeconds, pull, inFlight]);

  // 開機寬限期與第一份 snapshot 回來之前的重試
  useEffect(() => {
    const id = window.setTimeout(() => setBooting(false), BOOT_GRACE_MS);
    return () => window.clearTimeout(id);
  }, []);

  useEffect(() => {
    if (hasSnap || needLogin) return;
    let cancelled = false;
    let attempt = 0;
    let id = 0;
    const schedule = () => {
      const delay = BOOT_RETRY_MS[Math.min(attempt, BOOT_RETRY_MS.length - 1)]!;
      attempt += 1;
      id = window.setTimeout(async () => {
        if (cancelled) return;
        if (inFlight.current === 0) await pull();
        if (!cancelled) schedule();
      }, delay);
    };
    schedule();
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, [hasSnap, needLogin, pull, inFlight]);

  // 系統匣選單的「立即更新」
  useEffect(() => {
    const onTrayRefresh = () => void pull(true);
    window.addEventListener('mywallet:refresh', onTrayRefresh);
    return () => window.removeEventListener('mywallet:refresh', onTrayRefresh);
  }, [pull]);

  // 雲端推送的健康狀況（五分鐘問一次）
  useEffect(() => {
    if (!canBroker) return;
    const ask = async () => {
      try {
        setCloudAlert(Boolean((await api.status()).cloud?.alert));
      } catch {
        /* 僅為指示燈，問不到當作沒事 */
      }
    };
    void ask();
    const id = window.setInterval(() => void ask(), 300_000);
    return () => window.clearInterval(id);
  }, [canBroker]);

  return { booting, cloudAlert };
}
