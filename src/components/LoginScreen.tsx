import { useState, type CSSProperties } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { loginUrl } from '../api';
import { createOAuthProof } from '../authToken';
import { isCloudShell } from '../cloudShell';
import { tapPress } from '../motion';

/**
 * 瀏覽器版／原生雲端殼的登入畫面。
 *
 * 版面：放大的 logo 分段環從右側（手機是右上角）出血，內容靠左。環是沒有數字的形狀，
 * 還沒登入不畫任何真實比例。
 *
 * 只有雲端會走到這裡 —— 桌面版直連本機後端，沒有身分這回事。
 *
 * 刻意**不做自動轉址**：401 立刻跳走的話，只要雲端哪裡出錯（例如白名單設錯、
 * OAuth 設定壞掉）就會變成「登入 → 回來 → 又 401 → 再登入」的無窮迴圈，而且
 * 使用者看不到任何訊息。這裡停下來、講一句話、給一顆按鈕。
 *
 * 原生殼：Google 擋 WKWebView OAuth，改開系統瀏覽器走 `/auth/mobile/login`，
 * 完成後 deep link 回 App（App.tsx 接 callback）。
 */
/** 登入導向只允許相對路徑、https:// 或開發本機 http://127.0.0.1 / localhost。 */
function assertSafeLoginUrl(raw: string): string {
  if (raw.startsWith('/')) return raw;
  const parsed = new URL(raw);
  if (
    parsed.protocol === 'https:' ||
    (parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost'))
  ) {
    return raw;
  }
  throw new Error('登入網址協定不安全');
}

export default function LoginScreen({ error }: { error?: string | null } = {}) {
  const reduce = useReducedMotion();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const startLogin = async () => {
    setBusy(true);
    setErr(null);
    try {
      const cloud = await isCloudShell();
      if (cloud) {
        const { state, challenge } = await createOAuthProof();
        const base = await loginUrl();
        const url = assertSafeLoginUrl(
          `${base}?state=${encodeURIComponent(state)}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256`,
        );
        // 優先用系統瀏覽器；失敗再同窗導向
        try {
          const { openUrl } = await import('@tauri-apps/plugin-opener');
          // 系統瀏覽器完成 OAuth（WKWebView 會被 Google 擋）
          await openUrl(url);
          setBusy(false);
          return;
        } catch {
          window.location.href = url;
          return;
        }
      }
      window.location.href = assertSafeLoginUrl(await loginUrl());
    } catch (e) {
      setErr(e instanceof Error ? e.message : '無法開始登入');
      setBusy(false);
    }
  };

  const shown = err || error;

  return (
    <main className="login-screen">
      <svg className="login-ring" viewBox="0 0 400 400" aria-hidden="true">
        {RING.map((seg, i) => (
          <circle
            key={i}
            className="login-arc"
            cx="200"
            cy="200"
            r="190"
            pathLength={100}
            transform={`rotate(${seg.start * 3.6 - 90} 200 200)`}
            style={
              {
                '--arc': seg.len,
                '--arc-color': `var(--chart-${i + 1})`,
                '--arc-delay': `${120 + i * 140}ms`,
              } as CSSProperties
            }
          />
        ))}
      </svg>

      <div className="login-col">
        <h1>MyWallet</h1>
        <p className="login-intro">把股票、現金、負債和每月收支記在同一個地方，隨時看清資產怎麼配置。</p>
        <motion.button
          type="button"
          className="login-btn"
          disabled={busy}
          aria-busy={busy}
          onClick={() => void startLogin()}
          whileTap={reduce ? undefined : tapPress}
        >
          <GoogleMark />
          <span>{busy ? '開啟登入…' : '使用 Google 登入'}</span>
        </motion.button>
        {shown && (
          <p className="login-error" role="alert">
            {shown}
          </p>
        )}
      </div>
    </main>
  );
}

/** 四段弧的起點與長度（pathLength = 100）。段與段之間留 4 的缺口，圓頭筆畫會吃掉一部分。 */
const RING = [
  { start: 0, len: 34 },
  { start: 38, len: 24 },
  { start: 66, len: 16 },
  { start: 86, len: 10 },
];

/** Google 的「G」：登入按鈕依 Google 品牌規範使用原色標誌 */
function GoogleMark() {
  return (
    <svg className="login-g" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}
