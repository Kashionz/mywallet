import { defineConfig } from '@playwright/test';

/**
 * E2E 用哪個 port。預設 1420（Tauri dev 固定用的那個）。
 *
 * 1420 常常已經被正在跑的 App（可能是另一份 checkout / worktree）佔著。
 * 平行開發時改用 `E2E_PORT=1437 npx playwright test`。
 */
const port = Number(process.env.E2E_PORT || 1420);
if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
  throw new Error(`E2E_PORT 不是合法的 port：${process.env.E2E_PORT}`);
}
const baseURL = `http://127.0.0.1:${port}`;

/**
 * **預設不沿用已經在跑的伺服器。** 沿用的話 Playwright 只確認那個 port 有回應，
 * 不管它是從哪份 checkout 起來的 —— 別的 worktree（或另一個平行跑 e2e 的
 * session）剛好佔著同一個 port 時，測到的是別份程式碼，而且全綠。
 * 不沿用時 port 被佔會直接報錯，換一個 `E2E_PORT` 就好。
 *
 * 確定那台就是這份 checkout 的 `npm run dev`、想省啟動時間，才設 `E2E_REUSE=1`。
 */
const reuseExistingServer = process.env.E2E_REUSE === '1' && !process.env.CI;

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: { timeout: 8_000 },
  fullyParallel: true,
  // 本機預設 worker 數（CPU 的一半）太多時，十幾個 Chromium 同時打同一台 Vite dev
  // server，Windows 上會出現 ERR_NO_BUFFER_SPACE 之類的網路錯誤，測試隨機失敗。
  workers: process.env.CI ? undefined : 4,
  forbidOnly: Boolean(process.env.CI),
  // 本機重試 1 次：降到 4 個 worker 之後，Windows 上仍偶爾有 ERR_NO_BUFFER_SPACE（WSAENOBUFS），
  // 每次落在不同的測試（2026-09-25 連跑三輪，分別是 record／routes 的三個不同測試）。量過不是
  // 連線埠用光（TIME_WAIT 峰值約 700，上限 16384），是機器上其他程式一起吃掉核心的 socket 緩衝。
  // 重試過才通過的測試 Playwright 會標成 flaky 列在結果裡 —— 看到同一條一直 flaky 就是真的不穩，要修。
  retries: process.env.CI ? 2 : 1,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    launchOptions: process.env.PLAYWRIGHT_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH }
      : undefined,
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
  },
  webServer: {
    command: `npm run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer,
    timeout: 120_000,
  },
});
