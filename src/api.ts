import type {
  AccountProvider,
  BrokerOption,
  History,
  ProviderMode,
  RawCash,
  RawStock,
  Snapshot,
  StatusResponse,
  SyncPlan,
} from './types';

const FALLBACK_BASE = 'http://127.0.0.1:8756';

let basePromise: Promise<string> | null = null;

async function resolveBase(): Promise<string> {
  if (!basePromise) {
    basePromise = (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const url = await invoke<string>('backend_base_url');
        return url || FALLBACK_BASE;
      } catch {
        return FALLBACK_BASE;
      }
    })();
  }
  return basePromise;
}

export class ApiError extends Error {}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const base = await resolveBase();
  let res: Response;
  try {
    res = await fetch(base + path, {
      headers: { 'Content-Type': 'application/json' },
      ...init,
    });
  } catch {
    throw new ApiError('無法連線到後端，請確認後端已啟動');
  }
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { detail?: string };
      if (body?.detail) detail = body.detail;
    } catch {
      /* ignore */
    }
    throw new ApiError(detail);
  }
  return (await res.json()) as T;
}

const json = (body: unknown, method: string): RequestInit => ({
  method,
  body: JSON.stringify(body),
});

export const api = {
  health: () => request<{ ok: boolean }>('/api/health'),
  status: () => request<StatusResponse>('/api/status'),
  snapshot: () => request<Snapshot>('/api/snapshot'),
  refresh: () => request<Snapshot>('/api/refresh', { method: 'POST' }),
  history: (days = 0) => request<History>(`/api/history?days=${days}`),

  brokers: () => request<{ suggestions: BrokerOption[] }>('/api/brokers'),

  setProvider: (provider: ProviderMode) =>
    request<Snapshot>('/api/provider', json({ provider }, 'POST')),

  setRefreshSeconds: (seconds: number) =>
    request<Snapshot>('/api/settings/refresh', json({ seconds }, 'POST')),

  setTargets: (targets: { stock: number; cash: number }) =>
    request<Snapshot>('/api/targets', json(targets, 'POST')),

  syncPlan: (provider: AccountProvider) => request<SyncPlan>(`/api/sync/${provider}/plan`),
  /**
   * removeSymbols 走獨立欄位而非併進 symbols —— 移除是唯一會讓持倉變少的路徑，
   * 後端也只認這個欄位，這樣就不可能因為前端傳錯而誤刪。
   */
  syncApply: (
    provider: AccountProvider,
    symbols: string[],
    importDividends: boolean,
    removeSymbols: string[] = [],
  ) =>
    request<Snapshot>(
      `/api/sync/${provider}/apply`,
      json({ symbols, importDividends, removeSymbols }, 'POST'),
    ),

  loginFubon: (payload: {
    accountId?: string;
    password?: string;
    certPath?: string;
    certPassword?: string;
    save?: boolean;
  }) =>
    request<{ ok: boolean; message: string }>(
      '/api/providers/fubon/login',
      json(payload, 'POST'),
    ),

  loginSinopac: (payload: {
    apiKey?: string;
    secretKey?: string;
    simulation?: boolean;
    save?: boolean;
  }) =>
    request<{ ok: boolean; message: string }>(
      '/api/providers/sinopac/login',
      json(payload, 'POST'),
    ),

  loginYuanta: (payload: {
    account?: string;
    password?: string;
    sdkPath?: string;
    simulation?: boolean;
    save?: boolean;
  }) =>
    request<{ ok: boolean; message: string }>(
      '/api/providers/yuanta/login',
      json(payload, 'POST'),
    ),

  logoutProvider: (name: AccountProvider) =>
    request<{ ok: boolean }>(`/api/providers/${name}/logout`, { method: 'POST' }),

  createStock: (s: Partial<RawStock>) => request<Snapshot>('/api/stocks', json(s, 'POST')),
  updateStock: (id: string, s: Partial<RawStock>) =>
    request<Snapshot>(`/api/stocks/${id}`, json(s, 'PUT')),
  deleteStock: (id: string) => request<Snapshot>(`/api/stocks/${id}`, { method: 'DELETE' }),

  createCash: (c: Partial<RawCash>) => request<Snapshot>('/api/cash', json(c, 'POST')),
  updateCash: (id: string, c: Partial<RawCash>) =>
    request<Snapshot>(`/api/cash/${id}`, json(c, 'PUT')),
  deleteCash: (id: string) => request<Snapshot>(`/api/cash/${id}`, { method: 'DELETE' }),
};
