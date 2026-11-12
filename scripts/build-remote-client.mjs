/** 建置 Mac 遠端桌面客戶端；只包前端、不帶 Python、設定或資產資料。 */
import { mkdtempSync, writeFileSync, rmSync, cpSync, symlinkSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/** 驗證家用服務網址，回傳 origin。iOS 建置（build-ios.mjs）共用這一份規則。 */
export function serviceOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !/^[a-z0-9.-]+$/i.test(url.hostname)
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('請提供沒有帳密、路徑與查詢參數的 HTTPS 服務網址');
  }
  return url.origin;
}

export function remoteConfig(value) {
  const origin = serviceOrigin(value);
  return {
    origin,
    config: {
      build: { beforeBuildCommand: 'npm run build' },
      app: { security: {
        csp: "default-src 'self'; connect-src 'self' ipc: http://ipc.localhost; img-src 'self' data: asset: http://asset.localhost; style-src 'self' 'unsafe-inline'; font-src 'self' data:",
        capabilities: ['default', {
          identifier: 'remote-client', windows: ['main'], platforms: ['macOS'],
          permissions: [{ identifier: 'http:default', allow: [
            { url: `${origin}/api/**` }, { url: `${origin}/auth/mobile/exchange` },
          ] }],
        }],
      } },
      bundle: { targets: ['app'], resources: [], macOS: { signingIdentity: '-' } },
      plugins: { 'deep-link': { desktop: { schemes: ['mywallet'] } }, http: { scopeRedirects: true } },
    },
  };
}

function createDmg(root, temporary) {
  // 直接製作安裝映像，避免 SSH 建置要求 Finder 的自動化權限。
  const app = resolve(root, 'src-tauri/target/release/bundle/macos/MyWallet.app');
  if (!existsSync(app)) throw new Error('找不到已建置的 Mac App');
  const staging = resolve(temporary, 'dmg-content');
  mkdirSync(staging);
  cpSync(app, resolve(staging, 'MyWallet.app'), { recursive: true, verbatimSymlinks: true });
  symlinkSync('/Applications', resolve(staging, 'Applications'));
  const image = resolve(temporary, 'MyWallet.dmg');
  for (const [command, args] of [
    ['hdiutil', ['create', '-volname', 'MyWallet', '-srcfolder', staging, '-format', 'UDZO', '-o', image]],
    ['codesign', ['--force', '--sign', '-', image]],
    ['hdiutil', ['verify', image]],
  ]) {
    const result = spawnSync(command, args, { stdio: 'inherit' });
    if (result.error || result.status !== 0) throw new Error('DMG 製作或驗證失敗，已建置的 App 保留');
  }
  const output = resolve(root, 'src-tauri/target/release/bundle/dmg');
  mkdirSync(output, { recursive: true });
  const destination = resolve(output, `MyWallet_1.0.0_${process.arch === 'arm64' ? 'aarch64' : 'x64'}.dmg`);
  // 暫存與目的地可能在不同檔案系統；先複製到目的地旁，完成才取代安裝檔。
  const partial = resolve(output, `.MyWallet-${Date.now()}.partial.dmg`);
  try {
    cpSync(image, partial, { errorOnExist: true, force: false });
    renameSync(partial, destination);
  } finally {
    rmSync(partial, { force: true });
  }
  console.log(`Mac 安裝映像已完成並驗證：${destination}`);
}

export function build(value) {
  if (process.platform !== 'darwin') throw new Error('Mac 安裝檔請在 macOS 建置');
  const { origin, config } = remoteConfig(value);
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const temporary = mkdtempSync(resolve(tmpdir(), 'mywallet-remote-build-'));
  try {
    const configPath = resolve(temporary, 'remote-client.json');
    writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
    const result = spawnSync(process.execPath, [resolve(root, 'node_modules/@tauri-apps/cli/tauri.js'),
      'build', '--features', 'remote-client', '--config', configPath], {
      cwd: root, stdio: 'inherit', env: { ...process.env,
        MYWALLET_CLOUD_URL: origin, VITE_REMOTE_CLIENT: 'true', },
    });
    if (result.error) throw result.error;
    if (result.status !== 0) return result.status ?? 1;
    createDmg(root, temporary);
    return 0;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 2 || args[0] !== '--url') throw new Error('用法：npm run app:build:remote -- --url https://你的私人服務網址');
    process.exitCode = build(args[1]);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
