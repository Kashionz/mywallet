import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative } from 'node:path';
import { stageBackend, resources } from './stage-backend.mjs';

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
