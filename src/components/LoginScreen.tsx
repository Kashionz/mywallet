import { motion } from 'motion/react';
import { LOGIN_URL } from '../api';
import { fadeScale, springSoft, tapPress } from '../motion';

/**
 * 瀏覽器版的登入畫面。
 *
 * 只有雲端會走到這裡 —— 桌面版直連本機後端，沒有身分這回事。
 *
 * 刻意**不做自動轉址**：401 立刻跳走的話，只要雲端哪裡出錯（例如白名單設錯、
 * OAuth 設定壞掉）就會變成「登入 → 回來 → 又 401 → 再登入」的無窮迴圈，而且
 * 使用者看不到任何訊息。這裡停下來、講一句話、給一顆按鈕。
 */
export default function LoginScreen() {
  return (
    <div className="login-screen">
      <motion.div
        className="glass panel login-card"
        variants={fadeScale}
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

        <motion.a
          className="btn primary login-btn"
          href={LOGIN_URL}
          whileHover={{ scale: 1.04 }}
          whileTap={tapPress}
        >
          使用 Google 登入
        </motion.a>

        <p className="login-note">
          只有白名單內的帳號能登入，其他帳號不會在資料庫留下任何紀錄。
          <br />
          登入後可在瀏覽器記帳、編輯持股與現金；與券商同步庫存仍需使用桌面版 App。
        </p>
      </motion.div>
    </div>
  );
}
