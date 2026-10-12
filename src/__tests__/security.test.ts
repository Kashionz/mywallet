import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { toCsv } from '../dataExport';

const mocks = vi.hoisted(() => ({ cloud: vi.fn(), invoke: vi.fn(), authenticate: vi.fn(), isTauri: vi.fn(), nativeFetch: vi.fn() }));
vi.mock('../cloudShell', () => ({ isCloudShell: mocks.cloud }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke, isTauri: mocks.isTauri }));
vi.mock('@tauri-apps/plugin-biometric', () => ({ authenticate: mocks.authenticate }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: mocks.nativeFetch }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  mocks.cloud.mockResolvedValue(true);
  mocks.isTauri.mockReturnValue(true);
  mocks.invoke.mockResolvedValue('https://cloud.example');
  mocks.authenticate.mockResolvedValue(undefined);
  vi.stubGlobal('crypto', webcrypto);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('Mac 遠端桌面', () => {
  it('不沿用已存的 bearer，重新登入後只在本次執行送出，且不帶本機權杖', async () => {
    vi.stubEnv('VITE_REMOTE_CLIENT', 'true');
    localStorage.setItem('mywallet.authToken', 'placeholder-old-bearer');
    const auth = await import('../authToken');
    expect(auth.getAuthToken()).toBeNull();
    auth.setAuthToken('placeholder-session-bearer');
    expect(localStorage.getItem('mywallet.authToken')).toBe('placeholder-old-bearer');
    mocks.nativeFetch.mockResolvedValue(new Response('{}', { status: 200 }));
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { api, setLocalBackendToken } = await import('../api');
    setLocalBackendToken('placeholder-local-secret');
    await api.snapshot();
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.authenticate).not.toHaveBeenCalled();
    expect(mocks.nativeFetch).toHaveBeenCalledWith('https://cloud.example/api/snapshot', expect.objectContaining({
      maxRedirections: 0,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer placeholder-session-bearer' },
    }));
    auth.clearAuthToken();
    expect(auth.getAuthToken()).toBeNull();
    vi.resetModules();
    expect((await import('../authToken')).getAuthToken()).toBeNull();
  });
});

describe('原生登入門禁', () => {
  it.each(['userCancel', 'authenticationFailed', 'biometryLockout', 'plugin-error'])('驗證 %s 時任何輪詢都不能讀取資料', async (reason) => {
    localStorage.setItem('mywallet.authToken', 'placeholder-bearer');
    mocks.authenticate.mockRejectedValue(new Error(reason));
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { api } = await import('../api');
    const results = await Promise.allSettled([api.snapshot(), api.trades(), api.history()]);
    expect(results.every((result) => result.status === 'rejected')).toBe(true);
    await expect(api.snapshot()).rejects.toThrow('請重新登入');
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.authenticate).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('mywallet.authToken')).toBeNull();
  });

  it('驗證成功之前不發請求，成功後只送雲端 bearer', async () => {
    localStorage.setItem('mywallet.authToken', 'placeholder-bearer');
    let unlock!: () => void;
    mocks.authenticate.mockImplementation(() => new Promise<void>((resolve) => { unlock = resolve; }));
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const { api, setLocalBackendToken } = await import('../api');
    setLocalBackendToken('placeholder-local-secret');
    const pending = api.snapshot();
    await vi.waitFor(() => expect(mocks.authenticate).toHaveBeenCalledTimes(1));
    expect(fetch).not.toHaveBeenCalled();
    unlock();
    await pending;
    expect(fetch).toHaveBeenCalledTimes(1);
    const headers = fetch.mock.calls[0]?.[1]?.headers;
    expect(headers).toMatchObject({ Authorization: 'Bearer placeholder-bearer' });
    expect(headers).not.toHaveProperty('X-MyWallet-Token');
  });

  it('桌面後端位址驗證失敗時不退回固定連接埠', async () => {
    mocks.cloud.mockResolvedValue(false);
    mocks.invoke.mockRejectedValue(new Error('驗證失敗'));
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { api } = await import('../api');
    await expect(api.snapshot()).rejects.toThrow('安全啟動');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('PKCE verifier 不放入回呼網址，錯誤 state 不會消耗正確的登入流程', async () => {
    const { createOAuthProof, takeOAuthVerifier, parseAuthCallbackUrl } = await import('../authToken');
    const proof = await createOAuthProof();
    expect(proof.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(takeOAuthVerifier('incorrect-state')).toBeNull();
    const callback = `mywallet://auth/callback?code=${'c'.repeat(43)}&state=${proof.state}`;
    expect(parseAuthCallbackUrl(callback)).toEqual({ code: 'c'.repeat(43), state: proof.state });
    const verifier = takeOAuthVerifier(proof.state)!;
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(callback).not.toContain(verifier);
    expect(takeOAuthVerifier(proof.state)).toBeNull();
    for (const url of [callback.replace('mywallet:', 'https:'), callback.replace('/callback', '/other'),
      `${callback}&code=other`, `mywallet://auth/callback?token=old-bearer&state=${proof.state}`]) {
      expect(parseAuthCallbackUrl(url)).toBeNull();
    }
  });
});

describe('CSV 公式防護', () => {
  it.each(['=1+1', '+SUM(1)', '-cmd', '@SUM(1)', '  =1', '\t=1', '\r=1', '\n=1', '\tplain'])('中和字串 %j', (value) => {
    expect(toCsv([{ note: value }])).toContain(`'${value}`);
  });
  it('欄名也受到保護，CSV 引號仍正確，負數維持數值', () => {
    const csv = toCsv([{ '=header': '=SUM("a,b")', number: -12.3, text: '-12.3' }]);
    expect(csv).toContain("'=header");
    expect(csv).toContain('"\'=SUM(""a,b"")"');
    expect(csv).toContain(",-12.3,'-12.3");
  });
});
