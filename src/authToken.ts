/**
 * 原生殼（iOS）用的 session bearer。
 *
 * 瀏覽器版繼續靠 cookie，不會寫這個 key。
 * v1 用 localStorage；C-4 可改 Keychain，介面維持 get/set/clear。
 */

import { REMOTE_CLIENT } from './remoteClient';

const KEY = 'mywallet.authToken';
const STATE_KEY = 'mywallet.oauthState';
const VERIFIER_KEY = 'mywallet.oauthVerifier';
let unlocked = false;
let authDenied = false;
let unlockPromise: Promise<boolean> | null = null;
let sessionToken: string | null = null;

/** 所有原生雲端 API 共用同一道冷啟門禁，避免載入資料搶在驗證前執行。 */
export async function ensureAuthUnlocked(): Promise<boolean> {
  if (authDenied) return false;
  if (unlocked || !getAuthToken()) return true;
  if (!unlockPromise) {
    unlockPromise = (async () => {
      const { unlockWithBiometric } = await import('./nativeExtras');
      unlocked = await unlockWithBiometric();
      if (!unlocked) {
        authDenied = true;
        clearAuthToken();
      }
      return unlocked;
    })();
  }
  return unlockPromise;
}

export function getAuthToken(): string | null {
  if (REMOTE_CLIENT) return sessionToken;
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function setAuthToken(token: string | null): void {
  unlocked = Boolean(token);
  if (token) authDenied = false;
  unlockPromise = null;
  if (REMOTE_CLIENT) {
    // 遠端桌面版每次完全結束後重新登入，不把 bearer 寫進 WebView 儲存區。
    sessionToken = token;
    return;
  }
  try {
    if (!token) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, token);
  } catch {
    /* private mode 等 */
  }
}

export function clearAuthToken(): void {
  setAuthToken(null);
}

export async function createOAuthProof(): Promise<{ state: string; challenge: string }> {
  const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const verifier = encode(crypto.getRandomValues(new Uint8Array(32)));
  const state = encode(crypto.getRandomValues(new Uint8Array(24)));
  const challenge = encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  sessionStorage.setItem(STATE_KEY, state);
  sessionStorage.setItem(VERIFIER_KEY, verifier);
  return { state, challenge };
}

export function takeOAuthVerifier(state: string): string | null {
  try {
    const s = sessionStorage.getItem(STATE_KEY);
    if (!s || s !== state) return null;
    const verifier = sessionStorage.getItem(VERIFIER_KEY);
    sessionStorage.removeItem(STATE_KEY);
    sessionStorage.removeItem(VERIFIER_KEY);
    return verifier;
  } catch {
    return null;
  }
}

/** 只接受精確的 callback；舊版 bearer 連結一律拒絕。 */
export function parseAuthCallbackUrl(url: string): { code: string; state: string } | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'mywallet:' || u.hostname !== 'auth' || u.pathname !== '/callback'
      || u.username || u.password || u.port || u.hash) return null;
    const q = u.searchParams;
    const code = q.get('code') || '';
    const state = q.get('state') || '';
    if (q.has('token') || q.getAll('code').length !== 1 || q.getAll('state').length !== 1
      || !/^[A-Za-z0-9_-]{43}$/.test(code) || !/^[A-Za-z0-9_-]{16,128}$/.test(state)) return null;
    return { code, state };
  } catch {
    return null;
  }
}
