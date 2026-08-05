import type {
  AccountProvider,
  BrokerOption,
  History,
  Job,
  ProviderMode,
  RawCash,
  RawStock,
  Snapshot,
  StatusResponse,
  SyncPlan,
  TradePreview,
  TradesResponse,
  FxPreview,
  FxTransfersResponse,
  RepaymentPreview,
  RepaymentsResponse,
  DividendPreview,
  DividendsResponse,
} from './types';

const FALLBACK_BASE = 'http://127.0.0.1:8756';

let basePromise: Promise<string> | null = null;

/**
 * 後端位址。**只有兩種模式，沒有第三種。**
 *
 * - 桌面版（Tauri）→ 本機後端。連不上就報錯，**不會退到雲端**。
 * - 瀏覽器版 → 同源的雲端服務（空字串）。`dist/` 由雲端容器自己掛在 `/`。
 *
 * 刻意砍掉「桌面版本機連不上就退雲端」那個中間模式：桌面版的 origin 是
 * `tauri://localhost`，打雲端是跨站，而 session cookie 是 `SameSite=Lax`，
 * 跨站根本不會送出。要讓它成立就得把 cookie 降成 `None`，而 cookie 只有一份
 * —— 瀏覽器版也會一起變弱。等於拿整個服務的 CSRF 防線去換一個 fallback。
 *
 * 而那個 fallback 換到的是：本機後端掛掉時 agent 也掛了，雲端那份就是同一台
 * 電腦幾分鐘前的舊快照，而使用者人就坐在那台電腦前面。價值接近零。
 *
 * 同源之後 CORS 可以整個關掉，也不需要 VITE_CLOUD_BASE 這個建置期設定。
 */
async function resolveBase(): Promise<string> {
  if (!basePromise) {
    basePromise = (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const url = await invoke<string>('backend_base_url');
        return url || FALLBACK_BASE;
      } catch {
        // `npm run dev` 是只跑 Vite、後端自己起的開發模式，仍然指向本機後端。
        // 正式的瀏覽器版才是同源。
        return import.meta.env.DEV ? FALLBACK_BASE : '';
      }
    })();
  }
  return basePromise;
}

export class ApiError extends Error {}

/** 尚未登入（或 session 過期）。只有雲端會發生，桌面版的本機後端沒有身分。 */
export class AuthError extends ApiError {}

/**
 * 樂觀鎖衝突（HTTP 409）。另一個裝置或分頁已改過持倉，客戶端的 version 過期。
 * 呼叫端應提示使用者、重新拉 snapshot，不要自動重送。
 */
export class ConflictError extends ApiError {}

export const LOGIN_URL = '/auth/login';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const base = await resolveBase();
  // 雲端同源靠 session cookie → include。
  // 桌面版打 127.0.0.1 時若 credentials=include，瀏覽器／WebView 會拒絕
  // `Access-Control-Allow-Origin: *`（後端 CORS 設定），整包 fetch 變 TypeError，
  // 畫面上就只看得到「無法連線到後端」—— 其實後端是活的。
  const credentials: RequestCredentials =
    !base || base.startsWith('/') ? 'include' : 'omit';
  let res: Response;
  try {
    res = await fetch(base + path, {
      headers: { 'Content-Type': 'application/json' },
      credentials,
      ...init,
    });
  } catch {
    throw new ApiError('無法連線到後端，請確認後端已啟動');
  }
  if (res.status === 401) {
    throw new AuthError('尚未登入');
  }
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { detail?: string };
      if (body?.detail) detail = body.detail;
    } catch {
      /* ignore */
    }
    if (res.status === 409) {
      throw new ConflictError(detail);
    }
    throw new ApiError(detail);
  }
  return (await res.json()) as T;
}

const json = (body: unknown, method: string): RequestInit => ({
  method,
  body: JSON.stringify(body),
});

/** 寫入 body 夾 version（有值才帶）。雲端 / 本機 cloud 代理都靠樂觀鎖。 */
const withVersion = <T extends Record<string, unknown>>(
  body: T,
  version?: number,
): T & { version?: number } =>
  version != null ? { ...body, version } : body;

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

  setTargets: (targets: { stock: number; cash: number }, version?: number) =>
    request<Snapshot>('/api/targets', json(withVersion(targets, version), 'POST')),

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

  createStock: (s: Partial<RawStock>, version?: number) =>
    request<Snapshot>('/api/stocks', json(withVersion({ ...s }, version), 'POST')),
  updateStock: (id: string, s: Partial<RawStock>, version?: number) =>
    request<Snapshot>(`/api/stocks/${id}`, json(withVersion({ ...s }, version), 'PUT')),
  /** 雲端 DELETE 必帶 body.version；本機無 cloud 時可略過。 */
  deleteStock: (id: string, version?: number) =>
    request<Snapshot>(
      `/api/stocks/${id}`,
      version != null ? json({ version }, 'DELETE') : { method: 'DELETE' },
    ),

  /**
   * 交易紀錄。記一筆會同時改動持倉，所以 createTrade 回的是完整 snapshot
   * （夾帶 tradeResult），跟其他寫入端點一致。
   *
   * deleteTrade **只刪紀錄，不還原持倉** —— 理由見 backend/trades.py。
   * DELETE 不 bump portfolio.version，不必帶 version。
   */
  trades: (limit = 0, symbol = '') =>
    request<TradesResponse>(
      `/api/trades?limit=${limit}${symbol ? `&symbol=${encodeURIComponent(symbol)}` : ''}`,
    ),
  previewTrade: (t: Record<string, unknown>) =>
    request<TradePreview>('/api/trades/preview', json(t, 'POST')),
  createTrade: (t: Record<string, unknown>, version?: number) =>
    request<Snapshot>('/api/trades', json(withVersion({ ...t }, version), 'POST')),
  updateTrade: (id: string, t: Record<string, unknown>, version?: number) =>
    request<Snapshot>(`/api/trades/${id}`, json(withVersion({ ...t }, version), 'PUT')),
  deleteTrade: (id: string) =>
    request<{ ok: boolean }>(`/api/trades/${id}`, { method: 'DELETE' }),

  /**
   * 已領股息。記一筆會加現金與 stock.dividends；delete **不**還原。
   */
  dividends: (limit = 0, symbol = '') =>
    request<DividendsResponse>(
      `/api/dividends?limit=${limit}${symbol ? `&symbol=${encodeURIComponent(symbol)}` : ''}`,
    ),
  previewDividend: (d: Record<string, unknown>) =>
    request<DividendPreview>('/api/dividends/preview', json(d, 'POST')),
  createDividend: (d: Record<string, unknown>, version?: number) =>
    request<Snapshot>('/api/dividends', json(withVersion({ ...d }, version), 'POST')),
  deleteDividend: (id: string) =>
    request<{ ok: boolean }>(`/api/dividends/${id}`, { method: 'DELETE' }),

  /**
   * 換匯／轉帳。會改現金帳戶餘額；delete **不**還原。
   */
  fxTransfers: (limit = 0) =>
    request<FxTransfersResponse>(`/api/fx-transfers?limit=${limit}`),
  previewFx: (t: Record<string, unknown>) =>
    request<FxPreview>('/api/fx-transfers/preview', json(t, 'POST')),
  createFx: (t: Record<string, unknown>, version?: number) =>
    request<Snapshot>('/api/fx-transfers', json(withVersion({ ...t }, version), 'POST')),
  updateFx: (id: string, t: Record<string, unknown>, version?: number) =>
    request<Snapshot>(`/api/fx-transfers/${id}`, json(withVersion({ ...t }, version), 'PUT')),
  deleteFx: (id: string) =>
    request<{ ok: boolean }>(`/api/fx-transfers/${id}`, { method: 'DELETE' }),

  /**
   * 負債（貸款／信用卡）與還款。還款會扣現金並減負債餘額；
   * delete **不**還原任何一邊。
   */
  liabilities: (limit = 0) => request<RepaymentsResponse>(`/api/liabilities?limit=${limit}`),
  createLiability: (l: Record<string, unknown>, version?: number) =>
    request<Snapshot>('/api/liabilities', json(withVersion({ ...l }, version), 'POST')),
  updateLiability: (id: string, l: Record<string, unknown>, version?: number) =>
    request<Snapshot>(`/api/liabilities/${id}`, json(withVersion({ ...l }, version), 'PUT')),
  deleteLiability: (id: string, version?: number) =>
    request<Snapshot>(
      `/api/liabilities/${id}`,
      version != null ? json({ version }, 'DELETE') : { method: 'DELETE' },
    ),
  previewRepayment: (r: Record<string, unknown>) =>
    request<RepaymentPreview>('/api/repayments/preview', json(r, 'POST')),
  createRepayment: (r: Record<string, unknown>, version?: number) =>
    request<Snapshot>('/api/repayments', json(withVersion({ ...r }, version), 'POST')),
  updateRepayment: (id: string, r: Record<string, unknown>, version?: number) =>
    request<Snapshot>(`/api/repayments/${id}`, json(withVersion({ ...r }, version), 'PUT')),
  deleteRepayment: (id: string) =>
    request<{ ok: boolean }>(`/api/repayments/${id}`, { method: 'DELETE' }),

  /**
   * 券商同步的指令佇列（**只有雲端有**）。
   *
   * 券商憑證只在那台電腦上，所以遠端不能直接連券商，只能下指令：建立 job →
   * 本機 agent 每 30 秒領一次 → 用本地憑證執行 → 把結果寫回來。
   *
   * **沒有移除持倉的指令。** 送 `removeSymbols` 會被雲端 400 擋掉 ——
   * 移除是唯一會讓股數變少的路徑，只能在那台電腦上操作。
   */
  createJob: (kind: string, payload: Record<string, unknown>) =>
    request<Job>('/api/jobs', json({ kind, payload }, 'POST')),
  jobs: (limit = 20) => request<{ jobs: Job[] }>(`/api/jobs?limit=${limit}`),
  job: (id: string) => request<Job>(`/api/jobs/${id}`),

  createCash: (c: Partial<RawCash>, version?: number) =>
    request<Snapshot>('/api/cash', json(withVersion({ ...c }, version), 'POST')),
  updateCash: (id: string, c: Partial<RawCash>, version?: number) =>
    request<Snapshot>(`/api/cash/${id}`, json(withVersion({ ...c }, version), 'PUT')),
  deleteCash: (id: string, version?: number) =>
    request<Snapshot>(
      `/api/cash/${id}`,
      version != null ? json({ version }, 'DELETE') : { method: 'DELETE' },
    ),
};
