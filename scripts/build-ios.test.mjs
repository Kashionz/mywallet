import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { iosConfig, parseArgs } from './build-ios.mjs';

const baseCsp = JSON.parse(readFileSync(new URL('../src-tauri/tauri.ios.conf.json', import.meta.url), 'utf8')).app.security.csp;

test('設定檔本身不寫死任何服務網址', () => {
  assert.doesNotMatch(baseCsp, /ts\.net/);
});

test('只把指定的服務 origin 加進 connect-src', () => {
  const { origin, config } = iosConfig('https://home.example.ts.net/', baseCsp);
  assert.equal(origin, 'https://home.example.ts.net');
  assert.match(config.app.security.csp, /connect-src 'self' https:\/\/home\.example\.ts\.net https:\/\/accounts\.google\.com/);
});

test('拒絕 HTTP、帳密、路徑與查詢參數', () => {
  for (const value of ['http://home.example', 'https://user:secret@home.example', 'https://home.example/api', 'https://home.example?x=1']) {
    assert.throws(() => iosConfig(value, baseCsp));
  }
});

test('--url 取出來，其餘參數原樣轉給 tauri；也可用環境變數', () => {
  assert.deepEqual(parseArgs(['dev', '--url', 'https://a.example', '--device']),
    { command: 'dev', url: 'https://a.example', passthrough: ['--device'] });
  assert.equal(parseArgs(['build'], { MYWALLET_CLOUD_URL: 'https://b.example' }).url, 'https://b.example');
  assert.throws(() => parseArgs(['build']));
  assert.throws(() => parseArgs(['run', '--url', 'https://a.example']));
});
