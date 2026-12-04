import type {
  AccountProvider,
  BrokerOption,
  CashSource,
  CardImportResult,
  CardTransactionsResponse,
  CashSyncPlan,
  History,
  TdccReconcile,
  TdccStatus,
  Job,
  ProviderMode,
  ProviderName,
  RawCash,
  RawStock,
  Snapshot,
  StatusResponse,
  SyncPlan,
  BinanceSyncPlan,
  TargetKey,
  TradePreview,
  FeeBroker,
  FeeProfile,
  HoldingPreview,
  TradesResponse,
  BrokerDealsResponse,
  FxPreview,
  FxTransfersResponse,
  RepaymentPreview,
  RepaymentsResponse,
  DividendReward,
  DividendRewardsResponse,
  DividendsResponse,
  Expense,
  ExpensesResponse,
  IncomeOccurrence,
  IncomesResponse,
  RecurringIncome,
  ExpenseOccurrence,
  RecurringExpense,
  RecurringExpensesResponse,
  AiAnalysis,
  AiAnalysesResponse,
  Profile,
  ProfilePatch,
} from './types';
import { clearAuthToken, getAuthToken, ensureAuthUnlocked } from './authToken';
import { isCloudShell } from './cloudShell';
import { REMOTE_CLIENT } from './remoteClient';

const FALLBACK_BASE = 'http://127.0.0.1:8756';

let basePromise: Promise<string> | null = null;

/**
 * 後端位址。
 *
 * - 桌面 Tauri（local）→ 本機 `127.0.0.1:8756`。連不上就報錯，**不會退到雲端**。
 * - iOS Tauri（cloud）→ 雲端 HTTPS（`backend_base_url` 在 Rust 端回雲端）。
 * - 瀏覽器 → 同源空字串（`dist/` 由雲端容器掛在 `/`）。
 *
 * 桌面版刻意不做「本機掛了就打雲端」：cookie 是 SameSite=Lax，跨站送不出；
 * 要放寬 cookie 會連累瀏覽器版 CSRF 防線。
 */
async function resolveBase(): Promise<string> {
  if (!basePromise) {
    basePromise = (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const url = await invoke<string>('backend_base_url');
        return (url || FALLBACK_BASE).replace(/\/$/, '');
      } catch {
        const { isTauri } = await import('@tauri-apps/api/core');
        if (isTauri()) throw new ApiError('本機後端尚未安全啟動，請完全結束 MyWallet 後重新開啟');
        // `npm run dev` 是只跑 Vite、後端自己起的開發模式，仍然指向本機後端。
        // 正式的瀏覽器版才是同源。
        return import.meta.env.DEV ? FALLBACK_BASE : '';
      }
    })();
  }
  try {
    return await basePromise;
  } catch (error) {
    basePromise = null;
    throw error;
  }
}

/** 名稱與後端 `local_guard.TOKEN_HEADER` 一致。 */
const LOCAL_TOKEN_HEADER = 'X-MyWallet-Token';

let localTokenPromise: Promise<string> | null = null;

/** App 重啟受管理的本機後端後，立即改用新啟動權杖。 */
export function setLocalBackendToken(token: string): void {
  basePromise = null;
  localTokenPromise = Promise.resolve(token);
}

/**
 * 本機後端的啟動權杖。Tauri 每次 spawn 後端時產生，後端沒收到就回 403 ——
 * 否則使用者開著的任何網頁都能打 127.0.0.1:8756（見 backend/local_guard.py）。
 *
 * 手動開發模式由使用者在該分頁 sessionStorage 配對；不將權杖放進公開的 Vite
 * 模組或正式資源。iOS 殼與雲端瀏覽器版根本不打本機後端。
 */
async function resolveLocalToken(): Promise<string> {
  if (!localTokenPromise) {
    localTokenPromise = (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return (await invoke<string>('backend_token')) || '';
      } catch {
        return import.meta.env.DEV ? (sessionStorage.getItem('mywallet.localApiToken') || '') : '';
      }
    })();
  }
  return localTokenPromise;
}

export class ApiError extends Error {
  /** 後端回的 HTTP 狀態碼；連不上、逾時之類沒有回應的是 undefined */
  status?: number;
  constructor(message?: string, status?: number) {
    super(message);
    this.status = status;
  }
}

/** 尚未登入（或 session 過期）。只有雲端會發生，桌面版的本機後端沒有身分。 */
export class AuthError extends ApiError {}

/**
 * 樂觀鎖衝突（HTTP 409）。另一個裝置或分頁已改過持倉，客戶端的 version 過期。
 * 呼叫端應提示使用者、重新拉 snapshot，不要自動重送。
 */
export class ConflictError extends ApiError {}

export const isAbortError = (error: unknown): boolean =>
  error instanceof Error && error.name === 'AbortError';

export const LOGIN_URL = '/auth/login';
export const MOBILE_LOGIN_PATH = '/auth/mobile/login';

/** 登入碼只能由持有本次 verifier 的 App 透過 HTTPS 兌換。 */
export async function exchangeMobileCode(code: string, state: string, codeVerifier: string): Promise<string> {
  const result = await request<{ token: string }>('/auth/mobile/exchange', {
    method: 'POST', body: JSON.stringify({ code, state, codeVerifier }),
  });
  return result.token;
}

/** 瀏覽器 cookie 登入；原生殼改走 mobile OAuth + deep link。 */
export async function loginUrl(): Promise<string> {
  const base = await resolveBase();
  if (await isCloudShell()) {
    return `${base}${MOBILE_LOGIN_PATH}`;
  }
  return `${base || ''}${LOGIN_URL}`;
}

/**
 * 讀取類請求的逾時。後端卡住（券商 SDK 沒回應之類）時不能讓「立即更新」一直轉、
 * 輪詢一直疊上去而畫面什麼都不說。只套在快照、歷史與流水帳的讀取 —— AI 分析、
 * 券商登入、同步這些本來就可能跑很久的請求不套。
 */
export const READ_TIMEOUT_MS = 30_000;
/** 「立即更新」會叫後端重抓報價，給它多一點時間 */
export const REFRESH_TIMEOUT_MS = 45_000;
/** 券商 SDK 可能在連線階段卡住；前端等待上限，後端的工作仍可能繼續。 */
export const LOGIN_TIMEOUT_MS = 60_000;
/** 集保登入最多經過取初始 token、登入及寄送驗證碼三個網路請求。 */
export const TDCC_CONNECT_TIMEOUT_MS = 75_000;

export const TIMEOUT_MESSAGE = '後端沒有回應，請稍後再試';

/**
 * 呼叫端的 signal（離開頁面時中止）＋ 逾時，任一個觸發就中止。逾時用一般的
 * `setTimeout`（不是 `AbortSignal.timeout`）：假時鐘測得到，而且請求結束就收掉。
 */
function withTimeout(signal: AbortSignal | null | undefined, ms: number) {
  const controller = new AbortController();
  const state = { timedOut: false };
  const timer = setTimeout(() => {
    state.timedOut = true;
    controller.abort();
  }, ms);
  const forward = () => controller.abort(signal?.reason);
  if (signal?.aborted) forward();
  else signal?.addEventListener('abort', forward, { once: true });
  return {
    signal: controller.signal,
    state,
    done: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forward);
    },
  };
}

async function request<T>(path: string, init?: RequestInit, timeoutMs?: number): Promise<T> {
  const base = await resolveBase();
  // 雲端同源靠 session cookie → include。
  // 桌面版打 127.0.0.1 不帶 cookie：本機後端沒有 cookie 身分，CORS 也沒開
  // `allow_credentials`，credentials=include 會讓 WebView 拒收回應，整包 fetch
  // 變 TypeError，畫面上只看得到「無法連線到後端」—— 其實後端是活的。
  // 本機的身分是下面的啟動權杖標頭。
  //
  // iOS 雲端殼帶 Bearer 打 HTTPS；credentials 對跨站 Bearer 無妨，用 include 亦可。
  const cloud = await isCloudShell();
  if (cloud && path !== '/auth/mobile/exchange' && !(await ensureAuthUnlocked())) throw new AuthError('請重新登入');
  const credentials: RequestCredentials =
    cloud || !base || base.startsWith('/') ? 'include' : 'omit';

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string>) || {}),
  };
  const local = !cloud && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base);
  const token = local ? null : getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  // 權杖只給本機後端，不送去雲端；雲端 Bearer token 也絕不送往本機後端
  const localToken = local ? await resolveLocalToken() : '';
  if (localToken) headers[LOCAL_TOKEN_HEADER] = localToken;

  const limit = timeoutMs ? withTimeout(init?.signal, timeoutMs) : null;
  const signal = limit ? limit.signal : init?.signal;
  try {
    return await send<T>(base + path, { ...init, ...(signal ? { signal } : null), headers, credentials }, token);
  } catch (e) {
    // 逾時不是呼叫端中止的：要講出來，不能被當成「使用者離開了」吞掉
    if (limit?.state.timedOut) throw new ApiError(TIMEOUT_MESSAGE);
    throw e;
  } finally {
    limit?.done();
  }
}

async function send<T>(url: string, init: RequestInit, token: string | null): Promise<T> {
  let res: Response;
  try {
    if (REMOTE_CLIENT) {
      const { fetch: nativeFetch } = await import('@tauri-apps/plugin-http');
      res = await nativeFetch(url, { ...init, maxRedirections: 0, connectTimeout: 15_000 });
    } else {
      res = await fetch(url, init);
    }
  } catch (e) {
    if (isAbortError(e)) throw e;
    throw new ApiError('無法連線到後端，請確認後端已啟動');
  }
  if (res.status === 401) {
    if (token) clearAuthToken();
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
      throw new ConflictError(detail, 409);
    }
    throw new ApiError(detail, res.status);
  }
  return (await res.json()) as T;
}

const json = (body: unknown, method: string, signal?: AbortSignal): RequestInit => ({
  method,
  body: JSON.stringify(body),
  ...(signal ? { signal } : null),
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
  snapshot: () => request<Snapshot>('/api/snapshot', undefined, READ_TIMEOUT_MS),
  refresh: () => request<Snapshot>('/api/refresh', { method: 'POST' }, REFRESH_TIMEOUT_MS),
  history: (days = 0, signal?: AbortSignal) =>
    request<History>(`/api/history?days=${days}`, signal ? { signal } : undefined, READ_TIMEOUT_MS),
  analyzePortfolio: (signal?: AbortSignal) =>
    request<AiAnalysis>('/api/ai/analyze', {
      method: 'POST',
      ...(signal ? { signal } : {}),
    }),
  aiAnalyses: (limit = 20, signal?: AbortSignal) =>
    request<AiAnalysesResponse>(
      `/api/ai/analyses?limit=${limit}`,
      signal ? { signal } : undefined,
    ),

  /**
   * 雲端登出：撤銷 Bearer（若有）+ 清 cookie
   * NOTE(review): 目前 UI 尚未接上登出按鈕，暫保留待確認是否補入設定頁。
   */
  logout: async () => {
    try {
      await request<{ ok: boolean }>('/auth/logout', { method: 'POST' });
    } finally {
      clearAuthToken();
    }
  },

  brokers: () => request<{ suggestions: BrokerOption[] }>('/api/brokers'),

  setProvider: (provider: ProviderMode) =>
    request<Snapshot>('/api/provider', json({ provider }, 'POST')),

  setRefreshSeconds: (seconds: number) =>
    request<Snapshot>('/api/settings/refresh', json({ seconds }, 'POST')),

  /** 只有本機有（存 config.ini）；雲端的費率跟著本機推上去的 snapshot 走 */
  setFees: (body: { default?: Partial<FeeProfile>; brokers?: Partial<Record<FeeBroker, Partial<FeeProfile>>> }) =>
    request<Snapshot>('/api/settings/fees', json(body, 'POST')),

  /** 四類都送（沒設的送 0）：雲端整份替換，少送一個鍵等於把它清掉 */
  setTargets: (targets: Record<TargetKey, number>, version?: number) =>
    request<Snapshot>('/api/targets', json(withVersion(targets, version), 'POST')),

  syncPlan: (provider: AccountProvider) => request<SyncPlan>(`/api/sync/${provider}/plan`),
  binanceStatus: () => request<{ configured: boolean }>('/api/binance/status', undefined, READ_TIMEOUT_MS),
  binanceCredentials: (apiKey: string, secretKey: string) =>
    request<{ configured: boolean }>('/api/binance/credentials', json({ apiKey, secretKey }, 'POST')),
  binancePlan: () => request<BinanceSyncPlan>('/api/binance/plan', undefined, READ_TIMEOUT_MS),
  binanceApply: (symbols: string[], costs: Record<string, number>, removeSymbols: string[], version?: number) =>
    request<Snapshot>('/api/binance/apply', json(withVersion({ symbols, costs, removeSymbols }, version), 'POST')),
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
      LOGIN_TIMEOUT_MS,
    ),

  loginSinopac: (payload: {
    apiKey?: string;
    secretKey?: string;
    save?: boolean;
  }) =>
    request<{ ok: boolean; message: string }>(
      '/api/providers/sinopac/login',
      json(payload, 'POST'),
      LOGIN_TIMEOUT_MS,
    ),

  /** 登出行情／帳務連線（富邦與永豐都是同一個 session）。 */
  logoutProvider: (name: ProviderName) =>
    request<{ ok: boolean }>(`/api/providers/${name}/logout`, { method: 'POST' }),

  /** 開啟 App 時自動登入的開關。只改設定，不會在這時登入 */
  setProviderAutoLogin: (name: ProviderName, enabled: boolean) =>
    request<{ ok: boolean; autoLogin: boolean }>(
      `/api/providers/${name}/auto-login`,
      json({ enabled }, 'POST'),
    ),

  createStock: (s: Partial<RawStock>, version?: number) =>
    request<Snapshot>('/api/stocks', json(withVersion({ ...s }, version), 'POST')),
  updateStock: (id: string, s: Partial<RawStock>, version?: number) =>
    request<Snapshot>(`/api/stocks/${id}`, json(withVersion({ ...s }, version), 'PUT')),
  /**
   * 拆股／反向分割：`ratioFrom` 股變成 `ratioTo` 股（1 拆 8 = 1 → 8）。
   * 後端調整這檔所有批次的股數與每股成本，總成本不變。
   */
  splitStock: (id: string, ratio: { ratioFrom: number; ratioTo: number }, version?: number) =>
    request<Snapshot>(`/api/stocks/${id}/split`, json(withVersion({ ...ratio }, version), 'POST')),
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
  trades: (limit = 0, symbol = '', signal?: AbortSignal) =>
    request<TradesResponse>(
      `/api/trades?limit=${limit}${symbol ? `&symbol=${encodeURIComponent(symbol)}` : ''}`,
      signal ? { signal } : undefined,
      READ_TIMEOUT_MS,
    ),
  brokerDeals: (signal?: AbortSignal) =>
    request<BrokerDealsResponse>('/api/broker-deals', signal ? { signal } : undefined, READ_TIMEOUT_MS),
  syncSinopacDeals: () =>
    request<BrokerDealsResponse & { added: number }>(
      '/api/broker-deals/sinopac/sync', { method: 'POST' }, READ_TIMEOUT_MS,
    ),
  previewHolding: (h: Record<string, unknown>, signal?: AbortSignal) =>
    request<HoldingPreview>('/api/holdings/preview', json(h, 'POST', signal)),
  previewTrade: (t: Record<string, unknown>, signal?: AbortSignal) =>
    request<TradePreview>('/api/trades/preview', json(t, 'POST', signal)),
  createTrade: (t: Record<string, unknown>, version?: number) =>
    request<Snapshot>('/api/trades', json(withVersion({ ...t }, version), 'POST')),
  deleteTrade: (id: string) =>
    request<{ ok: boolean }>(`/api/trades/${id}`, { method: 'DELETE' }),

  /** 純消費流水帳；不帶 portfolio.version，也不改任何資產。 */
  expenses: (
    limit = 0,
    filters: { year?: number; category?: string; q?: string } = {},
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (filters.year) params.set('year', String(filters.year));
    if (filters.category) params.set('category', filters.category);
    if (filters.q) params.set('q', filters.q);
    return request<ExpensesResponse>(
      `/api/expenses?${params.toString()}`,
      signal ? { signal } : undefined,
      READ_TIMEOUT_MS,
    );
  },
  createExpense: (value: Record<string, unknown>) =>
    request<{ expense: Expense }>('/api/expenses', json(value, 'POST')),
  updateExpense: (id: string, value: Record<string, unknown>) =>
    request<{ expense: Expense }>(`/api/expenses/${id}`, json(value, 'PUT')),
  deleteExpense: (id: string) =>
    request<{ ok: boolean; removed: string }>(`/api/expenses/${id}`, { method: 'DELETE' }),
  createExpenseCategory: (name: string) =>
    request<{ categories: string[] }>('/api/expense-categories', json({ name }, 'POST')),
  deleteExpenseCategory: (name: string) =>
    request<{ categories: string[] }>('/api/expense-categories', json({ name }, 'DELETE')),

  /** 顯示名稱與頭貼。開了雲端同步就是雲端那份（桌面版經本機後端轉送）。 */
  profile: () => request<Profile>('/api/profile'),
  /** 只改有給的欄位；`avatar: ''` = 移除頭貼 */
  setProfile: (patch: ProfilePatch) => request<Profile>('/api/profile', json(patch, 'PUT')),

  /** 固定收入純流水帳；確認收到也不改現金。 */
  incomes: (year = 0, q = '', signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (year) params.set('year', String(year));
    if (q) params.set('q', q);
    const suffix = params.size ? `?${params.toString()}` : '';
    return request<IncomesResponse>(`/api/incomes${suffix}`, signal ? { signal } : undefined, READ_TIMEOUT_MS);
  },
  createRecurringIncome: (value: Record<string, unknown>) =>
    request<{ rule: RecurringIncome }>('/api/recurring-incomes', json(value, 'POST')),
  updateRecurringIncome: (id: string, value: Record<string, unknown>) =>
    request<{ rule: RecurringIncome }>(`/api/recurring-incomes/${id}`, json(value, 'PUT')),
  archiveRecurringIncome: (id: string) =>
    request<{ rule: RecurringIncome }>(`/api/recurring-incomes/${id}/archive`, json({}, 'POST')),
  receiveIncome: (id: string, period: string, value: Record<string, unknown>) =>
    request<{ occurrence: IncomeOccurrence }>(
      `/api/recurring-incomes/${id}/periods/${period}/receive`, json(value, 'POST'),
    ),
  skipIncome: (id: string, period: string) =>
    request<{ occurrence: IncomeOccurrence }>(
      `/api/recurring-incomes/${id}/periods/${period}/skip`, json({}, 'POST'),
    ),
  updateIncomeOccurrence: (id: string, value: Record<string, unknown>) =>
    request<{ occurrence: IncomeOccurrence }>(`/api/income-occurrences/${id}`, json(value, 'PUT')),
  deleteIncomeOccurrence: (id: string) =>
    request<{ ok: boolean; removed: string }>(`/api/income-occurrences/${id}`, { method: 'DELETE' }),

  /** 固定支出純流水帳；確認支付也不扣現金。 */
  recurringExpenses: (year = 0, q = '', signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (year) params.set('year', String(year));
    if (q) params.set('q', q);
    const suffix = params.size ? `?${params.toString()}` : '';
    return request<RecurringExpensesResponse>(
      `/api/recurring-expenses${suffix}`,
      signal ? { signal } : undefined,
      READ_TIMEOUT_MS,
    );
  },
  createRecurringExpense: (value: Record<string, unknown>) =>
    request<{ rule: RecurringExpense }>('/api/recurring-expenses', json(value, 'POST')),
  updateRecurringExpense: (id: string, value: Record<string, unknown>) =>
    request<{ rule: RecurringExpense }>(`/api/recurring-expenses/${id}`, json(value, 'PUT')),
  archiveRecurringExpense: (id: string) =>
    request<{ rule: RecurringExpense }>(`/api/recurring-expenses/${id}/archive`, json({}, 'POST')),
  payRecurringExpense: (id: string, period: string, value: Record<string, unknown>) =>
    request<{ occurrence: ExpenseOccurrence }>(`/api/recurring-expenses/${id}/periods/${period}/pay`, json(value, 'POST')),
  skipRecurringExpense: (id: string, period: string) =>
    request<{ occurrence: ExpenseOccurrence }>(`/api/recurring-expenses/${id}/periods/${period}/skip`, json({}, 'POST')),
  updateExpenseOccurrence: (id: string, value: Record<string, unknown>) =>
    request<{ occurrence: ExpenseOccurrence }>(`/api/expense-occurrences/${id}`, json(value, 'PUT')),
  deleteExpenseOccurrence: (id: string) =>
    request<{ ok: boolean; removed: string }>(`/api/expense-occurrences/${id}`, { method: 'DELETE' }),

  /**
   * 已領股息（待領按「領取」入帳時寫入，會加現金與 stock.dividends）；delete **不**還原。
   */
  dividends: (limit = 0, symbol = '', signal?: AbortSignal) =>
    request<DividendsResponse>(
      `/api/dividends?limit=${limit}${symbol ? `&symbol=${encodeURIComponent(symbol)}` : ''}`,
      signal ? { signal } : undefined,
      READ_TIMEOUT_MS,
    ),
  deleteDividend: (id: string) =>
    request<{ ok: boolean }>(`/api/dividends/${id}`, { method: 'DELETE' }),

  /**
   * 股息待領佇列。建立／丟棄不動現金；claim 入帳並清掉待領。
   */
  dividendRewards: (signal?: AbortSignal) =>
    request<DividendRewardsResponse>('/api/dividend-rewards', signal ? { signal } : undefined, READ_TIMEOUT_MS),
  createDividendReward: (d: Record<string, unknown>) =>
    request<{ reward: DividendReward }>('/api/dividend-rewards', json(d, 'POST')),
  discardDividendReward: (id: string) =>
    request<{ ok: boolean }>(`/api/dividend-rewards/${id}`, { method: 'DELETE' }),
  claimDividendReward: (id: string, d: Record<string, unknown>, version?: number) =>
    request<Snapshot>(
      `/api/dividend-rewards/${id}/claim`,
      json(withVersion({ ...d }, version), 'POST'),
    ),

  /**
   * 換匯／轉帳。會改現金帳戶餘額；delete **不**還原。
   */
  fxTransfers: (limit = 0, signal?: AbortSignal) =>
    request<FxTransfersResponse>(`/api/fx-transfers?limit=${limit}`, signal ? { signal } : undefined, READ_TIMEOUT_MS),
  previewFx: (t: Record<string, unknown>, signal?: AbortSignal) =>
    request<FxPreview>('/api/fx-transfers/preview', json(t, 'POST', signal)),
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
  liabilities: (limit = 0, signal?: AbortSignal) =>
    request<RepaymentsResponse>(`/api/liabilities?limit=${limit}`, signal ? { signal } : undefined, READ_TIMEOUT_MS),
  createLiability: (l: Record<string, unknown>, version?: number) =>
    request<Snapshot>('/api/liabilities', json(withVersion({ ...l }, version), 'POST')),
  updateLiability: (id: string, l: Record<string, unknown>, version?: number) =>
    request<Snapshot>(`/api/liabilities/${id}`, json(withVersion({ ...l }, version), 'PUT')),
  deleteLiability: (id: string, version?: number) =>
    request<Snapshot>(
      `/api/liabilities/${id}`,
      version != null ? json({ version }, 'DELETE') : { method: 'DELETE' },
    ),
  previewRepayment: (r: Record<string, unknown>, signal?: AbortSignal) =>
    request<RepaymentPreview>('/api/repayments/preview', json(r, 'POST', signal)),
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
  // NOTE(review): 目前前端僅輪詢單筆 api.job(id)，保留 jobs 列表方法待確認是否供設定／紀錄頁使用。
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

  /** 現金餘額同步：只讀比對 */
  cashSyncPlan: (source: CashSource) => request<CashSyncPlan>(`/api/cash-sync/${source}/plan`),
  /**
   * 套用。只送**意圖**（哪些 key、綁到哪列、要不要新增），金額由後端當下重查，
   * 前端就算把 plan 裡的數字送回去也不會被採用。
   */
  cashSyncApply: (
    source: CashSource,
    body: {
      keys: string[];
      binds?: Record<string, string>;
      creates?: Record<string, { institution?: string }>;
      cardKeys?: string[];
      cardBinds?: Record<string, string>;
      cardCreates?: Record<string, { institution?: string }>;
    },
    version?: number,
  ) => request<Snapshot>(`/api/cash-sync/${source}/apply`, json(withVersion({ ...body }, version), 'POST')),
  /**
   * 需要密碼的來源（玉山）：登入一次抓回快照再比對。密碼只走一次 loopback、後端不落地。
   * 第一次要帶 userId 與 account；`confirm` 是對「另一個裝置登入中」按了確認的重送。
   */
  cashSyncQuery: (
    source: CashSource,
    body: {
      password?: string;
      userId?: string;
      account?: string;
      confirm?: boolean;
      /** 國泰的 OTP 回合：選寄送方式、送出驗證碼、要不要加入信任裝置。這兩回合不用再送密碼 */
      otpChannel?: 'sms' | 'email';
      otp?: string;
      trustDevice?: boolean;
    },
  ) => request<CashSyncPlan>(`/api/cash-sync/${source}/query`, json(body, 'POST')),
  // NOTE(review): 現金同步改由 cashSyncPlan 取得完整狀態，status 與 forget 暫保留待確認外部／UI 用途。
  cashSyncStatus: (source: CashSource) =>
    request<{ configured: boolean; snapshotFresh?: boolean; lastSyncAt?: number | null; lastError?: string | null }>(
      `/api/cash-sync/${source}/status`,
    ),
  cardTransactions: (liabilityId: string) =>
    request<CardTransactionsResponse>(`/api/card-sync/transactions/${encodeURIComponent(liabilityId)}`),
  importCardTransactions: (liabilityId: string, ids: string[], category: string) =>
    request<CardImportResult>(
      `/api/card-sync/transactions/${encodeURIComponent(liabilityId)}/import`,
      json({ ids, category }, 'POST'),
    ),
  // NOTE(review): 暫保留待確認是否接線至銀行設定頁的「清除已存帳號」按鈕。
  cashSyncForget: (source: CashSource) => request<{ ok: boolean }>(`/api/cash-sync/${source}/forget`, { method: 'POST' }),
  /** 解除綁定。只動綁定表，餘額不變 */
  cashUnlink: (cashId: string) =>
    request<Snapshot>(`/api/cash-sync/links/${cashId}/unlink`, { method: 'POST' }),
  cardUnlink: (liabilityId: string) =>
    request<Snapshot>(`/api/card-sync/links/${liabilityId}/unlink`, { method: 'POST' }),
  cashSyncIgnore: (source: CashSource, key: string, ignored: boolean) =>
    request<{ ok: boolean }>(`/api/cash-sync/${source}/ignore`, json({ key, ignored }, 'POST')),

  /**
   * 資料匯出：把前端組好的檔案（JSON 或 zip）存到這台電腦的「下載」資料夾，回傳
   * 完整路徑。只有本機後端有 —— 瀏覽器版改用瀏覽器下載。
   */
  saveExport: (fileName: string, contentBase64: string) =>
    request<{ path: string; fileName: string; directory: string }>(
      '/api/export/save',
      json({ fileName, contentBase64 }, 'POST'),
    ),

  /** 集保 e 存摺。密碼只在 connect 的 body 裡走一次 loopback，後端不落地 */
  tdccStatus: () => request<TdccStatus>('/api/tdcc/status'),
  /** `userId` 空字串：沿用後端存著的身分證字號（重新登入只要密碼） */
  tdccConnect: (userId: string, password: string) =>
    request<TdccStatus>('/api/tdcc/connect', json({ userId, password }, 'POST'), TDCC_CONNECT_TIMEOUT_MS),
  tdccOtp: (otp: string) => request<TdccStatus>('/api/tdcc/otp', json({ otp }, 'POST')),
  tdccOtpResend: () => request<TdccStatus>('/api/tdcc/otp/resend', { method: 'POST' }),
  tdccDisconnect: (forgetDevice: boolean) =>
    request<TdccStatus>('/api/tdcc/disconnect', json({ forgetDevice }, 'POST')),
  /** 集保庫存對帳（只讀）與券商對應表 */
  tdccReconcile: () => request<TdccReconcile>('/api/tdcc/reconcile'),
  tdccBrokerMap: (map: Record<string, string>) =>
    request<{ ok: boolean; map: Record<string, string> }>('/api/tdcc/broker-map', json({ map }, 'POST')),
};
