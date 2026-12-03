import { useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { loginUrl } from '../api';
import { createOAuthProof } from '../authToken';
import { isCloudShell } from '../cloudShell';
import { calm, fadeScale, springSoft, tapPress } from '../motion';

/**
 * 瀏覽器版／原生雲端殼的登入畫面。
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

  return (
    <div className="login-screen">
      <motion.div
        className="glass panel login-card"
        variants={reduce ? calm.fadeScale : fadeScale}
        initial="initial"
        animate="animate"
        transition={springSoft}
      >
        <svg className="login-mark" viewBox="0 0 32 32" aria-hidden="true">
          <rect width="32" height="32" rx="8.5" fill="var(--accent)" />
          <circle
            cx="16"
            cy="16"
            r="8.5"
            fill="none"
            stroke="#fff"
            strokeWidth="5"
            strokeDasharray="25.5 3.2 21.5 3.2"
            transform="rotate(-90 16 16)"
          />
        </svg>

        <h1>MyWallet</h1>
        <p className="sub">用 Google 帳號登入以查看資產配置。</p>

        <motion.button
          type="button"
          className="btn primary login-btn"
          disabled={busy}
          onClick={() => void startLogin()}
          whileHover={reduce ? undefined : { scale: 1.04 }}
          whileTap={reduce ? undefined : tapPress}
        >
          {busy ? '開啟登入…' : '使用 Google 登入'}
        </motion.button>

        {(err || error) && <p className="login-note" style={{ color: 'var(--warn)' }}>{err || error}</p>}

        <p className="login-note">
          只有白名單內的帳號能登入，其他帳號不會在資料庫留下任何紀錄。
          <br />
          登入後可記帳、編輯持股與現金；券商行情與庫存同步由持有憑證的桌面同步端提供。
        </p>
      </motion.div>
    </div>
  );
}
