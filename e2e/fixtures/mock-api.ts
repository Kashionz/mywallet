/**
 * 整個後端的假貨：一張「METHOD + pathname」對照表。
 *
 * ```ts
 * const api = await mockApi(page, designData, {
 *   overrides: { 'POST /api/trades': (route) => fulfillJson(route, snapshot) },
 * });
 * // …
 * expect(api.unmocked).toEqual([]);
 * ```
 *
 * 設計取捨：
 * - **本機後端每個 GET 都有預設**（外加不改資料的 `POST /api/refresh`），形狀照
 *   `src/api.ts` ＋ `backend/routers/`。`ApiData` 沒給的欄位回「空但合法」的形狀，
 *   所以 spec 只要準備它在意的資料。summary 類欄位一律從列重算，跟後端一樣。
 * - **沒 mock 到的請求不會安靜地過**：GET 回 501、非 GET 回 405，路徑記進
 *   `unmocked`，spec 在 afterEach 斷言它是空的。以前的寫法是「其他一律回
 *   `{ ok: true }`」，那等於任何新端點、打錯的路徑都假裝成功。
 * - **不讓任何請求漏到真的後端**：dev 模式下前端打的是 `127.0.0.1:8756`，
 *   那台機器上很可能正跑著使用者的後端（真資料、真券商連線）。整個 origin
 *   都攔下來，非 `/api/` 的路徑一樣記成 unmocked。
 */
import type { Page, Request, Route } from '@playwright/test';
import type {
  AiAnalysesResponse,
  BrokerDealsResponse,
  BrokerOption,
  CloudStatus,
  TdccStatus,
  DividendRewardsResponse,
  DividendsResponse,
  ExpensesResponse,
  FxTransfersResponse,
  Profile,
  History,
  IncomesResponse,
  RecurringExpensesResponse,
  RepaymentsResponse,
  Snapshot,
  StatusResponse,
  TradesResponse,
} from '../../src/types';
import {
  EXPENSE_DEFAULT_CATEGORIES,
  INCOME_DEFAULT_CATEGORIES,
  brokerSuggestions,
  feeTable,
  filterExpenseOccurrences,
  filterExpenses,
  filterIncomeOccurrences,
  newestFirst,
  previewHolding,
  pyRound,
  sliceHistory,
  sortRules,
  summarizeExpenses,
  summarizeIncomes,
  summarizeTrades,
} from './backend-logic';

export interface ApiData {
  snapshot: Snapshot;
  history: History;
  status?: StatusResponse;
  trades?: TradesResponse;
  brokerDeals?: BrokerDealsResponse;
  dividends?: DividendsResponse;
  dividendRewards?: DividendRewardsResponse;
  expenses?: ExpensesResponse;
  incomes?: IncomesResponse;
  recurringExpenses?: RecurringExpensesResponse;
  /** `GET /api/liabilities` —— 名字是負債，回的是還款流水帳 */
  repayments?: RepaymentsResponse;
  fxTransfers?: FxTransfersResponse;
  brokers?: { suggestions: BrokerOption[] };
  aiAnalyses?: AiAnalysesResponse;
  /** `GET/PUT /api/profile` 的起始值；PUT 會改這份（同一個 test 內重新整理還在） */
  profile?: Profile;
}

export type RouteHandler = (route: Route, request: Request) => Promise<void> | void;

export interface MockApiOptions {
  /**
   * 以 `'METHOD /api/path'` 為鍵，蓋掉預設或補上寫入端點。
   * 路徑段可以用 `:name` 當萬用字元，例如 `'DELETE /api/trades/:id'`。
   */
  overrides?: Record<string, RouteHandler>;
}

export interface MockApi {
  /** 沒被 mock 到的請求（`'GET /api/x'`）。spec 應在結束時斷言它是空的。 */
  readonly unmocked: string[];
  /** 所有打進來的請求（`'GET /api/x?days=90'`），依時間順序，除錯與斷言用。 */
  readonly requests: string[];
}

/** 真的後端（`src/api.ts` 的 FALLBACK_BASE）。dev 模式的 fetch 都打這裡。 */
const BACKEND_ORIGIN = 'http://127.0.0.1:8756';

/** FastAPI `CORSMiddleware(allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])`。 */
const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': '*',
  'access-control-allow-headers': '*',
};

/**
 * 回一個 JSON，帶跟後端 `CORSMiddleware` 一樣的標頭。
 *
 * `route.fulfill({ json })` 其實也行 —— 跨 origin（dev 模式 API 在 :8756）時
 * Playwright 會自己補 `access-control-allow-origin`。用這個是為了讓每個回應的
 * 標頭跟真的後端一致，而不是依賴那個自動補上的行為。
 */
export const fulfillJson = (route: Route, body: unknown, status = 200) =>
  route.fulfill({
    status,
    contentType: 'application/json',
    headers: CORS_HEADERS,
    body: JSON.stringify(body),
  });
const json = fulfillJson;

const intParam = (url: URL, key: string): number => {
  const n = Number(url.searchParams.get(key) ?? 0);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};

const limitRows = <T>(rows: T[], limit: number): T[] => (limit > 0 ? rows.slice(0, limit) : rows);

/** trade_logic.summarize 的 `year`：後端用今天；fixture 以最後一筆歷史為「今天」。 */
const currentYear = (data: ApiData): string =>
  data.trades?.summary.year || data.history.lastDate?.slice(0, 4) || String(new Date().getFullYear());

function defaultStatus(snapshot: Snapshot): StatusResponse {
  // cloud 照 cloud_agent.status()：前端型別沒宣告 lastJobAt / lastJobError，後端有回
  const cloud: CloudStatus & { lastJobAt: number | null; lastJobError: string } = {
    enabled: false,
    baseUrl: '',
    lastPushAt: null,
    lastPullAt: null,
    lastError: '',
    alert: false,
    requiredSchema: 3,
    cloudSchema: null,
    schemaDrift: null,
    lastJobAt: null,
    lastJobError: '',
  };
  return {
    ...snapshot.connection,
    settings: {
      refreshSeconds: snapshot.refreshSeconds,
      fubon: { hasCredentials: false, accountIdMasked: '', certPathMasked: '', resolvedCertPathMasked: '', autoLogin: false },
      sinopac: { hasCredentials: false, apiKeyMasked: '', autoLogin: false },
    },
    cloud,
  };
}

type Handler = (url: URL, route: Route, request: Request) => Promise<void>;

/** 每個 GET 的預設回應。形狀對照 `backend/routers/*.py`。 */
function defaultGets(data: ApiData): Record<string, Handler> {
  const year = currentYear(data);
  return {
    'GET /api/health': (_, route) => json(route, { ok: true, service: 'mywallet', version: '1.1.0' }),

    'GET /api/status': (_, route) => json(route, data.status ?? defaultStatus(data.snapshot)),
    'GET /api/binance/status': (_, route) => json(route, { configured: false }),

    'GET /api/snapshot': (_, route) => json(route, data.snapshot),

    // 持股視窗的試算：純計算、不改資料（`portfolio.preview_holding` 的移植）
    'POST /api/holdings/preview': (_, route, request) =>
      json(
        route,
        previewHolding(
          request.postDataJSON() ?? {},
          feeTable(data.snapshot.fees?.default, data.snapshot.fees?.brokers),
        ),
      ),

    // 「立即更新」：清行情快取再回 snapshot。不改任何資料，所以跟 GET 一樣給預設
    'POST /api/refresh': (_, route) => json(route, data.snapshot),

    'GET /api/history': (url, route) => json(route, sliceHistory(data.history.points, intParam(url, 'days'))),

    'GET /api/brokers': (_, route) => json(route, data.brokers ?? brokerSuggestions()),
    // 集保 e 存摺（設定裡的一段）：預設沒設定過。要測已連線／待 OTP 的狀態就用 overrides 蓋掉
    'GET /api/tdcc/status': (_, route) =>
      json(route, {
        status: 'unconfigured',
        configured: false,
        hasSession: false,
        secretStoreAvailable: true,
        cryptoAvailable: true,
        awaitingOtp: false,
        otpChannel: null,
        otpExpiresAt: null,
        otpResendAvailableAt: null,
        lastSyncAt: null,
        lastErrorCode: null,
        lastError: null,
        lastErrorAt: null,
      } satisfies TdccStatus),

    'GET /api/ai/analyses': (url, route) => {
      // ai_history.load：createdAt 新到舊，limit 夾在 1..20，count 是總筆數
      const all = [...(data.aiAnalyses?.analyses ?? [])].sort((a, b) =>
        a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0,
      );
      const limit = Math.max(1, Math.min(intParam(url, 'limit') || 20, 20));
      return json(route, { analyses: all.slice(0, limit), count: all.length });
    },

    'GET /api/trades': (url, route) => {
      // trades.load：summary 一律是**篩選後、截斷前**那批重算的，不照抄傳進來的
      const symbol = (url.searchParams.get('symbol') ?? '').trim();
      const all = newestFirst(data.trades?.trades ?? []);
      const filtered = symbol ? all.filter((t) => t.symbol === symbol) : all;
      return json(route, {
        trades: limitRows(filtered, intParam(url, 'limit')),
        summary: summarizeTrades(filtered, year),
      });
    },

    'GET /api/broker-deals': (_, route) =>
      json(route, { deals: data.brokerDeals?.deals ?? [] } satisfies BrokerDealsResponse),

    'GET /api/dividends': (url, route) => {
      const symbol = (url.searchParams.get('symbol') ?? '').trim();
      const all = newestFirst(data.dividends?.dividends ?? []);
      const filtered = symbol ? all.filter((d) => d.symbol === symbol) : all;
      const total = filtered.reduce((acc, d) => acc + d.amount, 0);
      return json(route, {
        dividends: limitRows(filtered, intParam(url, 'limit')),
        summary: { count: filtered.length, totalAmount: pyRound(total, 2) },
      } satisfies DividendsResponse);
    },

    'GET /api/dividend-rewards': (_, route) => {
      // dividend_rewards.load：ts 新到舊，summary 用全部列
      const rewards = [...(data.dividendRewards?.rewards ?? [])].sort((a, b) => b.ts - a.ts);
      const total = rewards.reduce((acc, r) => acc + r.amount, 0);
      return json(route, {
        rewards,
        summary: { count: rewards.length, totalAmount: pyRound(total, 2) },
      } satisfies DividendRewardsResponse);
    },

    'GET /api/expenses': (url, route) => {
      const all = data.expenses?.expenses ?? [];
      const filtered = filterExpenses(all, {
        year: intParam(url, 'year'),
        category: url.searchParams.get('category') ?? '',
        q: url.searchParams.get('q') ?? '',
      });
      return json(route, {
        expenses: limitRows(filtered, intParam(url, 'limit')),
        categories: data.expenses?.categories ?? EXPENSE_DEFAULT_CATEGORIES,
        summary: summarizeExpenses(filtered),
      } satisfies ExpensesResponse);
    },

    'GET /api/incomes': (url, route) => {
      const base = data.incomes;
      const occurrences = filterIncomeOccurrences(
        base?.occurrences ?? [],
        intParam(url, 'year'),
        url.searchParams.get('q') ?? '',
      );
      return json(route, {
        rules: sortRules(base?.rules ?? []),
        occurrences,
        // due 用全部處理紀錄算，不受篩選影響（incomes.load）
        due: base?.due ?? [],
        summary: summarizeIncomes(occurrences),
        categories: base?.categories ?? INCOME_DEFAULT_CATEGORIES,
      } satisfies IncomesResponse);
    },

    'GET /api/recurring-expenses': (url, route) => {
      const base = data.recurringExpenses;
      return json(route, {
        rules: sortRules(base?.rules ?? []),
        occurrences: filterExpenseOccurrences(
          base?.occurrences ?? [],
          intParam(url, 'year'),
          url.searchParams.get('q') ?? '',
        ),
        due: base?.due ?? [],
        categories: base?.categories ?? EXPENSE_DEFAULT_CATEGORIES,
      } satisfies RecurringExpensesResponse);
    },

    'GET /api/fx-transfers': (url, route) => {
      // fx_transfers.load：summary 是截斷**之後**那批的統計
      const rows = limitRows(newestFirst(data.fxTransfers?.transfers ?? []), intParam(url, 'limit'));
      return json(route, {
        transfers: rows,
        summary: {
          count: rows.length,
          fxCount: rows.filter((t) => t.isFx).length,
          transferCount: rows.filter((t) => !t.isFx).length,
        },
      } satisfies FxTransfersResponse);
    },

    'GET /api/liabilities': (url, route) => {
      // liabilities.load：count 是截斷**之前**的總筆數
      const all = newestFirst(data.repayments?.repayments ?? []);
      return json(route, {
        repayments: limitRows(all, intParam(url, 'limit')),
        summary: { count: all.length },
      } satisfies RepaymentsResponse);
    },

    'GET /api/profile': (_, route) =>
      json(route, data.profile ?? ({ displayName: '', avatar: '', updatedAt: null } satisfies Profile)),

    'PUT /api/profile': async (_, route, request) => {
      // profile_store.update：只改有給的欄位，名稱去頭尾空白
      const body = (request.postDataJSON() ?? {}) as Partial<Profile>;
      const prev = data.profile ?? { displayName: '', avatar: '', updatedAt: null };
      data.profile = {
        displayName: typeof body.displayName === 'string' ? body.displayName.trim() : prev.displayName,
        avatar: typeof body.avatar === 'string' ? body.avatar : prev.avatar,
        updatedAt: new Date().toISOString(),
      };
      return json(route, data.profile);
    },

    // 刻意沒有 `/api/jobs`：指令佇列只有雲端有，本機後端打了是 404。給預設的話，
    // 桌面版哪天誤打它也會全綠。要測遠端同步的 spec 自己用 overrides 補。
  };
}

/** `'DELETE /api/trades/:id'` → 比對函式。 */
function compileKey(key: string): (method: string, path: string) => boolean {
  const [method, pattern] = key.split(' ', 2) as [string, string];
  if (!pattern.includes('/:')) return (m, p) => m === method && p === pattern;
  const re = new RegExp(
    `^${pattern
      .split('/')
      .map((seg) => (seg.startsWith(':') ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      .join('/')}$`,
  );
  return (m, p) => m === method && re.test(p);
}

export async function mockApi(page: Page, data: ApiData, opts: MockApiOptions = {}): Promise<MockApi> {
  // 深拷貝：spec 改了回傳的資料也不會汙染下一個 test
  const fixture = structuredClone(data);
  const defaults = defaultGets(fixture);
  const overrides = Object.entries(opts.overrides ?? {}).map(
    ([key, handler]) => [compileKey(key), handler] as const,
  );
  const unmocked: string[] = [];
  const requests: string[] = [];

  await page.route(
    (url) => url.origin === BACKEND_ORIGIN || url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/'),
    async (route, request) => {
      const url = new URL(request.url());
      const method = request.method().toUpperCase();

      // CORS preflight（Content-Type: application/json 會觸發）。不算一次 API 呼叫。
      if (method === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: { ...CORS_HEADERS, 'access-control-max-age': '600' } });
        return;
      }

      const key = `${method} ${url.pathname}`;
      requests.push(`${key}${url.search}`);

      const override = overrides.find(([matches]) => matches(method, url.pathname));
      if (override) {
        await override[1](route, request);
        return;
      }

      const handler = defaults[key];
      if (handler) {
        await handler(url, route, request);
        return;
      }

      unmocked.push(key);
      await json(
        route,
        { detail: `mockApi：沒有 mock ${key}（請在 overrides 補上）` },
        method === 'GET' ? 501 : 405,
      );
    },
  );

  return { unmocked, requests };
}

/**
 * 收集 console.error 與未捕捉例外。回傳的陣列會持續累積，spec 在結束時斷言。
 *
 * `ignore` 給已知、跟受測行為無關的訊息（例如瀏覽器擴充套件）；預設不忽略任何東西。
 */
export function collectPageErrors(page: Page, ignore: RegExp[] = []): string[] {
  const errors: string[] = [];
  const keep = (text: string) => !ignore.some((re) => re.test(text));
  page.on('console', (message) => {
    if (message.type() === 'error' && keep(message.text())) errors.push(message.text());
  });
  page.on('pageerror', (error) => {
    if (keep(error.message)) errors.push(error.message);
  });
  return errors;
}
