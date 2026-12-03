import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageBackend, resources } from './stage-backend.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'mywallet-bundle-test-'));
  t.after(() => {
    assert.equal(dirname(root), tmpdir());
    rmSync(root, { recursive: true, force: true });
  });
  for (const name of resources) {
    const file = join(root, 'backend', name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `allowed:${name}`);
  }
  return root;
}

test('設定、資料、備份、SDK、環境與未追蹤程式不進桌面資源', (t) => {
  const root = fixture(t);
  for (const name of ['config.ini', 'data/portfolio.json', 'data/secrets/secret.json', 'data/backups/backup.json',
    'log/sdk.log', 'vendor/sdk.pfx', '.env', 'untracked.py']) {
    const file = join(root, 'backend', name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'sensitive-sentinel');
  }
  const staged = stageBackend(root);
  const output = readdirSync(join(staged, 'backend'), { recursive: true, withFileTypes: true })
    .filter((item) => item.isFile()).map((item) => relative(join(staged, 'backend'), join(item.parentPath, item.name)).replaceAll('\\', '/'));
  assert.deepEqual(output.sort(), [...resources].sort());
  for (const name of output) assert.ok(!readFileSync(join(staged, 'backend', name), 'utf8').includes('sensitive-sentinel'));
  // 舊 staging 混入的檔案必須在下一次打包前清掉。
  writeFileSync(join(staged, 'backend', 'config.ini'), 'sensitive-sentinel');
  stageBackend(root);
  assert.ok(!readdirSync(join(staged, 'backend')).includes('config.ini'));
});

test('拒絕把機密或越界路徑加入白名單', (t) => {
  const root = fixture(t);
  for (const file of ['config.ini', 'data/portfolio.json', '../secret.py', 'test_secret.py', 'tools/secret.py']) {
    assert.throws(() => stageBackend(root, [file]));
  }
});

test('打包白名單涵蓋所有後端模組匯入的本地 .py 檔', () => {
  const backendDir = join(repoRoot, 'backend');
  const existingPy = new Set(
    readdirSync(backendDir)
      .filter((f) => f.endsWith('.py') && !f.startsWith('test_'))
      .map((f) => f.slice(0, -3)),
  );
  const resourceSet = new Set(resources);
  const missing = new Set();

  for (const rel of resources.filter((r) => r.endsWith('.py'))) {
    const content = readFileSync(join(backendDir, rel), 'utf8');
    for (const line of content.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:from\s+([a-z_][a-z0-9_]*)\s+import|import\s+([a-z_][a-z0-9_]*(?:\s*,\s*[a-z_][a-z0-9_]*)*))/);
      if (!m) continue;
      const names = m[1] ? [m[1]] : m[2].split(',').map((s) => s.trim().split(/\s+as\s+/)[0]);
      for (const mod of names) {
        if (existingPy.has(mod) && mod !== 'dev_reload' && !resourceSet.has(`${mod}.py`)) {
          missing.add(`${rel} -> ${mod}.py`);
        }
      }
    }
  }
  assert.deepEqual([...missing], [], `scripts/backend-resources.txt 漏列相依模組：${[...missing].join(', ')}`);
});

test('CI workflow 涵蓋所有 backend 與 cloud 的 test_*.py', () => {
  const ci = readFileSync(join(repoRoot, '.github/workflows/ci.yml'), 'utf8');
  for (const dir of ['backend', 'cloud']) {
    const tests = readdirSync(join(repoRoot, dir))
      .filter((f) => /^test_.*\.py$/.test(f))
      .map((f) => f.slice(0, -3));
    const missing = tests.filter((mod) => !new RegExp(`\\b${mod}\\b`).test(ci));
    assert.deepEqual(missing, [], `.github/workflows/ci.yml (${dir}) 漏列測試模組：${missing.join(', ')}`);
  }
});
