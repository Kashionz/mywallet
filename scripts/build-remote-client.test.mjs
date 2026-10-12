import test from 'node:test';
import assert from 'node:assert/strict';
import { remoteConfig } from './build-remote-client.mjs';

test('遠端桌面只允許指定服務的 API 與 PKCE 交換，不包本機資源', () => {
  const { origin, config } = remoteConfig('https://home.example.ts.net/');
  assert.equal(origin, 'https://home.example.ts.net');
  assert.deepEqual(config.bundle.resources, []);
  assert.deepEqual(config.app.security.capabilities[1].permissions[0].allow,
    [{ url: `${origin}/api/**` }, { url: `${origin}/auth/mobile/exchange` }]);
  assert.equal(config.plugins.http.scopeRedirects, true);
  assert.deepEqual(config.plugins['deep-link'].desktop.schemes, ['mywallet']);
});

test('拒絕含機密、HTTP、路徑、查詢與萬用網域的服務位址', () => {
  for (const value of ['http://127.0.0.1:8756', 'https://user:secret@home.example',
    'https://home.example/api', 'https://home.example?token=secret', 'https://home.example#token',
    'https://*.example.com', 'file:///tmp/app']) {
    assert.throws(() => remoteConfig(value));
  }
});
