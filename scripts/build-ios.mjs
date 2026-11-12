/**
 * iOS 開發與建置：服務網址在這裡指定，不寫在程式碼或設定檔裡。
 *
 *   npm run app:ios -- --url https://你的私人服務網址 [其他 tauri ios dev 參數，例如 --device]
 *   npm run app:ios:build -- --url https://你的私人服務網址
 *
 * 也可以改設環境變數 MYWALLET_CLOUD_URL，就不用每次帶 --url。
 * 網址會同時用在兩個地方：Rust 端編進 App（option_env!）、CSP 的 connect-src。
 */
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { serviceOrigin } from './build-remote-client.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 在 tauri.ios.conf.json 的 CSP 裡，把服務網址加進 connect-src。 */
export function iosConfig(value, baseCsp) {
  const origin = serviceOrigin(value);
  if (!/connect-src 'self'/.test(baseCsp)) throw new Error("tauri.ios.conf.json 的 CSP 缺少 connect-src 'self'");
  return {
    origin,
    config: { app: { security: { csp: baseCsp.replace("connect-src 'self'", `connect-src 'self' ${origin}`) } } },
  };
}

/** 從參數取出 --url，其餘原樣交給 tauri ios。 */
export function parseArgs(argv, env = {}) {
  const [command, ...rest] = argv;
  if (command !== 'dev' && command !== 'build') throw new Error('用法：node scripts/build-ios.mjs dev|build --url https://你的私人服務網址');
  const passthrough = [];
  let url = env.MYWALLET_CLOUD_URL || '';
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--url') {
      url = rest[i + 1] ?? '';
      i += 1;
    } else {
      passthrough.push(rest[i]);
    }
  }
  if (!url) throw new Error('請用 --url 或環境變數 MYWALLET_CLOUD_URL 指定家用服務網址');
  return { command, url, passthrough };
}

function run(argv) {
  const { command, url, passthrough } = parseArgs(argv, process.env);
  const base = JSON.parse(readFileSync(resolve(ROOT, 'src-tauri/tauri.ios.conf.json'), 'utf8'));
  const { origin, config } = iosConfig(url, base.app.security.csp);
  const temporary = mkdtempSync(resolve(tmpdir(), 'mywallet-ios-build-'));
  try {
    const configPath = resolve(temporary, 'ios.json');
    writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
    const result = spawnSync(process.execPath, [resolve(ROOT, 'node_modules/@tauri-apps/cli/tauri.js'),
      'ios', command, '--config', configPath, ...passthrough], {
      cwd: ROOT, stdio: 'inherit', env: { ...process.env, MYWALLET_CLOUD_URL: origin },
    });
    if (result.error) throw result.error;
    return result.status ?? 1;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
