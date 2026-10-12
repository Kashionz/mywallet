/** 桌面資源只複製明列的程式檔，不讀取使用者設定、資料、log 或環境。 */
import { readFileSync, lstatSync, readdirSync, mkdirSync, rmSync, copyFileSync } from 'node:fs';
import { dirname, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const resources = readFileSync(resolve(root, 'scripts/backend-resources.txt'), 'utf8')
  .split(/\r?\n/).filter((line) => line && !line.startsWith('#'));

export function stageBackend(repoRoot = root, files = resources) {
  const source = resolve(repoRoot, 'backend');
  const staging = resolve(repoRoot, 'src-tauri/backend-resources');
  if (dirname(staging) !== resolve(repoRoot, 'src-tauri')) throw new Error('資源目錄不在專案內');
  try {
    if (lstatSync(staging).isSymbolicLink()) throw new Error('資源目錄不可是符號連結');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const allowed = /^(?:[a-z_]+\.py|routers\/[a-z_]+\.py|config\.example\.ini|requirements(?:-browser)?\.txt)$/;
  // 所有輸入驗證完才清 staging；任何 symlink 或非白名單名稱都直接停止建置。
  for (const name of files) {
    if (!allowed.test(name) || /(?:^|\/)test_|^(?:data|log|vendor|tools)\//.test(name)) {
      throw new Error(`後端資源未獲允許：${name}`);
    }
    const path = resolve(source, name);
    if (relative(source, path).startsWith(`..${sep}`)) throw new Error('資源路徑超出後端');
    let part = source;
    if (lstatSync(part).isSymbolicLink()) throw new Error('後端不可是符號連結');
    for (const segment of name.split('/')) {
      part = resolve(part, segment);
      if (lstatSync(part).isSymbolicLink()) throw new Error(`資源不可是符號連結：${name}`);
    }
    if (!lstatSync(path).isFile()) throw new Error(`資源不是檔案：${name}`);
  }
  // 無變更時不重寫資源，避免 Tauri dev watcher 因自己的 staging 不停重建。
  try {
    const entries = readdirSync(staging, { recursive: true, withFileTypes: true });
    if (entries.some((entry) => entry.isSymbolicLink())) throw new Error('staging 不可有符號連結');
    const existing = entries.filter((entry) => entry.isFile()).map((entry) =>
      relative(staging, resolve(entry.parentPath, entry.name)).replaceAll('\\', '/')).sort();
    const expected = files.map((name) => `backend/${name}`).sort();
    if (JSON.stringify(existing) === JSON.stringify(expected)
      && files.every((name) => readFileSync(resolve(source, name)).equals(readFileSync(resolve(staging, 'backend', name))))) {
      return staging;
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  rmSync(staging, { recursive: true, force: true });
  for (const name of files) {
    const destination = resolve(staging, 'backend', name);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(resolve(source, name), destination);
  }
  return staging;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  stageBackend();
  console.log(`[mywallet] 已建立 ${resources.length} 個白名單後端資源`);
}
