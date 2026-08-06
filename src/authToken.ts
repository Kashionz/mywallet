/**
 * 原生殼（iOS）用的 session bearer。
 *
 * 瀏覽器版繼續靠 cookie，不會寫這個 key。
 * v1 用 localStorage；C-4 可改 Keychain，介面維持 get/set/clear。
 */

const KEY = 'mywallet.authToken';
const STATE_KEY = 'mywallet.oauthState';

export function getAuthToken(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function setAuthToken(token: string | null): void {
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

export function saveOAuthState(state: string): void {
  try {
    sessionStorage.setItem(STATE_KEY, state);
  } catch {
    /* ignore */
  }
}

export function takeOAuthState(): string | null {
  try {
    const s = sessionStorage.getItem(STATE_KEY);
    sessionStorage.removeItem(STATE_KEY);
    return s;
  } catch {
    return null;
  }
}

/** 解析 mywallet://auth/callback?token=…&state=… */
export function parseAuthCallbackUrl(url: string): { token: string; state: string } | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'mywallet:' && !url.includes('auth/callback')) {
      // 部分 WebView 回傳不完整；用手動解析
    }
    const q = u.searchParams;
    let token = q.get('token') || '';
    let state = q.get('state') || '';
    if (!token && url.includes('token=')) {
      const m = /[?&]token=([^&]+)/.exec(url);
      if (m) token = decodeURIComponent(m[1]);
    }
    if (!state && url.includes('state=')) {
      const m = /[?&]state=([^&]*)/.exec(url);
      if (m) state = decodeURIComponent(m[1]);
    }
    if (!token) return null;
    return { token, state };
  } catch {
    return null;
  }
}
