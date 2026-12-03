/**
 * 後端純函式的 TypeScript 移植，**只給 e2e fixture 用**。
 *
 * 為什麼要移植而不是手寫數字：fixture 必須長得跟後端回傳的一模一樣，而
 * `totals` / `rebalance` / `allocation` 這些欄位彼此牽連 —— 手算一個數字改了，
 * 另外五個就跟著不一致，而且沒有任何東西會發現。照後端的公式算一次，
 * 一致性就是保證的，不是靠細心。
 *
 * 對照來源（改後端公式時這裡要跟著改）：
 * - `backend/fees.py`            sellCosts / ukFee / usTradeFee / usSecFee / buyFee / isEtf / feeTable / profileFor
 * - `backend/brokers.py`         normalizeBroker / brokerLabel / brokerHasApi
 * - `backend/portfolio.py`       compute / preview_holding / quote_is_etf / buy_fee_native / fee_note / sell_costs_twd / _rebalance / _rebalance_holdings / _pct / category_of / quote_key
 * - `backend/liability_logic.py` dueStatus / attachDue
 * - `backend/trade_logic.py`     summarizeTrades
 * - `backend/expense_logic.py`   summarizeExpenses / filterExpenses
 * - `backend/income_logic.py`    summarizeIncomes / incomeDueItems
 * - `backend/recurring_expense_logic.py` recurringExpenseDueItems
 * - `backend/history.py`         sliceHistory
 *
 * 全部是純函式、決定性，不碰時鐘（「今天」一律由呼叫端傳入）。
 */
import type {
  BrokerOption,
  DueStatus,
  Expense,
  ExpenseCurrencySummary,
  ExpenseOccurrence,
  ExpensesResponse,
  History,
  HistoryPoint,
  IncomeDueItem,
  IncomeOccurrence,
  IncomesResponse,
  Lot,
  RebalanceHolding,
  RecurringExpense,
  RecurringExpenseDueItem,
  RecurringIncome,
  Repayment,
  Trade,
  TradeSummary,
} from '../../src/types';

// ──────────────────────────────────────────────────────────────────────────
// 數字
// ──────────────────────────────────────────────────────────────────────────

/**
 * Python 的 `round(x, n)`：銀行家捨入（half-even），而不是 JS 的 half-up。
 * 用十進位字串位移，避免 `x * 100` 的二進位誤差把 .5 變成 .4999…。
 */
export function pyRound(value: number, digits = 0): number {
  if (!Number.isFinite(value)) return value;
  const text = String(value);
  if (text.includes('e')) {
    const m = 10 ** digits;
    return Math.round(value * m) / m;
  }
  const scaled = Number(`${text}e${digits}`);
  const floor = Math.floor(scaled);
  const diff = scaled - floor;
  let rounded: number;
  if (diff > 0.5) rounded = floor + 1;
  else if (diff < 0.5) rounded = floor;
  else rounded = floor % 2 === 0 ? floor : floor + 1;
  const result = Number(`${rounded}e-${digits}`);
  // -0 序列化成 JSON 是 0，但留著會讓 Object.is 比較出乎意料
  return result === 0 ? 0 : result;
}

/** `portfolio._pct`：分母 0 回 0。 */
export const pct = (part: number, whole: number): number =>
  whole ? pyRound((part / whole) * 100, 2) : 0;

const sum = (values: number[]): number => values.reduce((acc, v) => acc + v, 0);

/** Python `str.casefold()` 排序在 CJK 與 ASCII 上等同 code point 排序。 */
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// ──────────────────────────────────────────────────────────────────────────
// 日期（全部以 YYYY-MM-DD 字串運算，時區無關）
// ──────────────────────────────────────────────────────────────────────────

export function parseDay(iso: string): { y: number; m: number; d: number } {
  const [y, m, d] = iso.split('-').map(Number);
  return { y: y!, m: m!, d: d! };
}

export function isoDay(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** 以 UTC 午夜為基準的日序號，拿來算日數差。 */
export const dayNumber = (iso: string): number => {
  const { y, m, d } = parseDay(iso);
  return Date.UTC(y, m - 1, d) / 86_400_000;
};

export const fromDayNumber = (n: number): string => {
  const dt = new Date(n * 86_400_000);
  return isoDay(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
};

export const addDays = (iso: string, days: number): string => fromDayNumber(dayNumber(iso) + days);

const daysInMonth = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();

const clampDay = (y: number, m: number, day: number): string =>
  isoDay(y, m, Math.min(day, daysInMonth(y, m)));

const prevMonth = (y: number, m: number): { y: number; m: number } =>
  m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };

const nextPeriod = (period: string): string => {
  const [y, m] = period.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

/** 台北時間（UTC+8，無日光節約）某天某時刻的 epoch 秒。 */
export function taipeiTs(iso: string, hhmm = '12:00'): number {
  const { y, m, d } = parseDay(iso);
  const [hh, mm] = hhmm.split(':').map(Number) as [number, number];
  return Date.UTC(y, m - 1, d, hh - 8, mm) / 1000;
}

// ──────────────────────────────────────────────────────────────────────────
// fees.py
// ──────────────────────────────────────────────────────────────────────────

const BROKER_FEE_RATE = 0.001425;
const TAX_RATE_STOCK = 0.003;
const TAX_RATE_ETF = 0.001;

export const isEtf = (symbol: string): boolean => String(symbol).trim().startsWith('00');

const UK_FEE_RATE = 0.0015;
const US_STOCK_FEE_RATE = 0.0008;
const US_ETF_FEE = 3.0;
const US_SEC_FEE_RATE = 0.0000206;

/** `fees.profile`：一家券商的費率（`src/types.ts` 的 FeeProfile） */
export interface FeeProfileLike {
  twDiscount: number;
  twMinFee: number;
  usRate: number;
  usEtfFee: number | null;
  usMinFee: number;
  ukRate: number;
  ukMinFee: number;
  twDcaFee: number | null;
  usDcaRate: number | null;
  usDcaFee: number | null;
}

export interface FeeTableLike {
  default: FeeProfileLike;
  brokers: Record<string, FeeProfileLike>;
}

const DEFAULT_PROFILE: FeeProfileLike = {
  twDiscount: 1,
  twMinFee: 20,
  usRate: US_STOCK_FEE_RATE,
  usEtfFee: US_ETF_FEE,
  usMinFee: 0,
  ukRate: UK_FEE_RATE,
  ukMinFee: 0,
  twDcaFee: null,
  usDcaRate: null,
  usDcaFee: null,
};

/**
 * `fees.table` 的簡化版：fixture 只用「未指定券商」那份（跟舊 agent 推的
 * `{discount, minFee}` 讀回來一樣），所以不帶 `BROKER_PRESETS`，也不夾值。
 */
export function feeTable(
  def: Partial<FeeProfileLike> = {},
  brokers: Record<string, Partial<FeeProfileLike>> = {},
): FeeTableLike {
  const base = { ...DEFAULT_PROFILE, ...def };
  return {
    default: base,
    brokers: Object.fromEntries(Object.entries(brokers).map(([k, v]) => [k, { ...base, ...v }])),
  };
}

/** `fees.profile_for` */
const profileFor = (table: FeeTableLike, broker: string): FeeProfileLike => table.brokers[broker] ?? table.default;

export function ukFee(amount: number, rate = UK_FEE_RATE, minFee = 0): number {
  if (amount <= 0) return 0;
  return Math.max(minFee, amount * rate);
}

export function usTradeFee(
  amount: number,
  etf: boolean,
  rate = US_STOCK_FEE_RATE,
  etfFee: number | null = US_ETF_FEE,
  minFee = 0,
): number {
  if (amount <= 0) return 0;
  if (etf && etfFee !== null) return etfFee;
  return Math.max(minFee, amount * rate);
}

export function usSecFee(amount: number): number {
  if (amount <= 0) return 0;
  return Math.ceil(pyRound(amount * US_SEC_FEE_RATE * 100, 6)) / 100;
}

/** `portfolio.quote_is_etf`：Yahoo 的 instrumentType；沒有就是 null（不知道） */
function quoteIsEtf(q: { instrumentType?: string | null } | null): boolean | null {
  const kind = String(q?.instrumentType ?? '').trim().toUpperCase();
  return kind ? kind === 'ETF' : null;
}

type FeeLot = { shares: number; cost: number; broker?: string | null; dca?: boolean };

/** `fees.us_dca_fee`：美股定期定額一次扣款的手續費 */
function usDcaFee(amount: number, etf: boolean, p: FeeProfileLike): number {
  if (amount <= 0) return 0;
  if (p.usDcaFee !== null) return p.usDcaFee;
  if (p.usDcaRate !== null) return amount * p.usDcaRate;
  return usTradeFee(amount, etf, p.usRate, p.usEtfFee, p.usMinFee);
}

/** `portfolio._broker_groups`：依券商加總股數 */
function brokerGroups(lots: readonly FeeLot[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of lots) {
    if (!(l.shares > 0)) continue;
    const code = normalizeBroker(l.broker);
    out.set(code, (out.get(code) ?? 0) + l.shares);
  }
  return out;
}

/** `portfolio.buy_fee_native`：持股成本裡的買進手續費（原幣），每一批照它的券商費率 */
function buyFeeNative(market: string, lots: readonly FeeLot[], etf: boolean | null, table: FeeTableLike): number {
  if (market !== 'UK' && market !== 'US') return 0;
  let total = 0;
  for (const l of lots) {
    if (!(l.shares > 0)) continue;
    const amount = l.shares * l.cost;
    const p = profileFor(table, normalizeBroker(l.broker));
    total +=
      market === 'UK'
        ? ukFee(amount, p.ukRate, p.ukMinFee)
        : l.dca
          ? usDcaFee(amount, Boolean(etf), p)
          : usTradeFee(amount, Boolean(etf), p.usRate, p.usEtfFee, p.usMinFee);
  }
  return total;
}

const pctText = (rate: number) => `${pyRound(rate * 100, 4)}%`;

/** `fees.us_fee_note` / `fees.uk_fee_note` / `portfolio.fee_note` */
function feeNote(market: string, etf: boolean | null, table: FeeTableLike, lots: readonly FeeLot[] = []): string | null {
  if (market !== 'UK' && market !== 'US') return null;
  const kinds = [
    ...new Set(
      lots.filter((l) => l.shares > 0).map((l) => `${normalizeBroker(l.broker)}|${market === 'US' && l.dca ? 1 : 0}`),
    ),
  ];
  const notes = new Set(
    (kinds.length ? kinds : ['|0']).map((k) => {
      const [c, dca] = k.split('|');
      const p = profileFor(table, c!);
      if (market === 'UK') return pctText(p.ukRate);
      if (dca === '1') {
        if (p.usDcaFee !== null) return `定期定額每筆 US$${p.usDcaFee}`;
        if (p.usDcaRate !== null) return `定期定額 ${pctText(p.usDcaRate)}`;
      }
      const rate = pctText(p.usRate);
      if (p.usEtfFee === null) return rate;
      if (etf) return `ETF 每筆 US$${p.usEtfFee}`;
      return etf === false ? rate : `${rate}（未確認是否為 ETF）`;
    }),
  );
  return notes.size === 1 ? [...notes][0]! : '依券商費率';
}

/** `portfolio.sell_costs_twd`：全部賣出的費稅（台幣），每家券商各算一筆 */
function sellCostsTwd(
  symbol: string,
  market: string,
  category: Category,
  lots: readonly FeeLot[],
  effective: number,
  fxRate: number,
  etf: boolean | null,
  table: FeeTableLike,
  marketValue: number,
): { fee: number; tax: number; total: number; net: number } {
  let fee = 0;
  let tax = 0;
  if (category === 'stock' || market === 'UK' || market === 'US') {
    for (const [code, shares] of brokerGroups(lots)) {
      const p = profileFor(table, code);
      const native = shares * effective;
      if (category === 'stock') {
        const c = sellCosts(native * fxRate, symbol, p.twDiscount, p.twMinFee);
        fee += c.fee;
        tax += c.tax;
      } else if (market === 'UK') {
        fee += ukFee(native, p.ukRate, p.ukMinFee) * fxRate;
      } else {
        fee += usTradeFee(native, Boolean(etf), p.usRate, p.usEtfFee, p.usMinFee) * fxRate;
        tax += usSecFee(native) * fxRate;
      }
    }
  }
  return {
    fee: pyRound(fee, 2),
    tax: pyRound(tax, 2),
    total: pyRound(fee + tax, 2),
    net: pyRound(marketValue - fee - tax, 2),
  };
}

/** `portfolio.preview_holding`：持股視窗的試算（原幣）。mock 沒有 Yahoo，美股的類型一律未知 */
export function previewHolding(
  body: { market?: string; lots?: { shares?: number; cost?: number; broker?: string | null; dca?: boolean }[] },
  table: FeeTableLike = feeTable(),
) {
  const market = String(body.market || 'TSE').trim().toUpperCase() || 'TSE';
  const lots = (body.lots ?? [])
    .map((l) => ({
      shares: Number(l.shares || 0),
      cost: Number(l.cost || 0),
      broker: l.broker ?? '',
      dca: Boolean(l.dca),
    }))
    .filter((l) => l.shares > 0);
  const shares = sum(lots.map((l) => l.shares));
  const amount = sum(lots.map((l) => l.shares * l.cost));
  const fee = buyFeeNative(market, lots, null, table);
  return {
    market,
    currency: quoteCurrency(market),
    isEtf: null,
    feeNote: feeNote(market, null, table, lots),
    shares,
    amount: pyRound(amount, 2),
    fee: pyRound(fee, 2),
    total: pyRound(amount + fee, 2),
    avgCost: shares ? pyRound((amount + fee) / shares, 4) : 0,
  };
}

export function sellCosts(
  amount: number,
  symbol = '',
  discount = 1,
  minFee = 20,
): { fee: number; tax: number; total: number; net: number } {
  if (amount <= 0) return { fee: 0, tax: 0, total: 0, net: 0 };
  const fee = Math.max(minFee, amount * BROKER_FEE_RATE * discount);
  const tax = amount * (isEtf(symbol) ? TAX_RATE_ETF : TAX_RATE_STOCK);
  const total = fee + tax;
  return {
    fee: pyRound(fee, 2),
    tax: pyRound(tax, 2),
    total: pyRound(total, 2),
    net: pyRound(amount - total, 2),
  };
}

// ──────────────────────────────────────────────────────────────────────────
// brokers.py
// ──────────────────────────────────────────────────────────────────────────

const BROKER_ALIASES: Record<string, string> = {
  fubon: 'fubon', 富邦: 'fubon', 富邦證券: 'fubon', 富邦證: 'fubon',
  sinopac: 'sinopac', 永豐: 'sinopac', 永豐金: 'sinopac', 永豐證券: 'sinopac', 永豐金證券: 'sinopac',
  cathay: 'cathay', 國泰: 'cathay', 國泰證券: 'cathay', 國泰綜合證券: 'cathay',
  yuanta: 'yuanta', 元大: 'yuanta', 元大證券: 'yuanta',
  kgi: 'kgi', 凱基: 'kgi', 凱基證券: 'kgi',
  binance: 'binance', 幣安: 'binance',
};
const BROKER_LABELS: Record<string, string> = {
  fubon: '富邦', sinopac: '永豐', cathay: '國泰', yuanta: '元大', kgi: '凱基', binance: '幣安',
};
const API_PROVIDERS = ['fubon', 'sinopac'];
const BROKER_SUGGESTIONS = ['sinopac', 'yuanta', 'cathay', 'fubon', 'kgi', 'binance'];

export function normalizeBroker(value: unknown): string {
  const text = String(value ?? '').trim();
  if (!text) return '';
  return BROKER_ALIASES[text] ?? BROKER_ALIASES[text.toLowerCase()] ?? text;
}

export const brokerLabel = (code: string): string => (code ? (BROKER_LABELS[code] ?? code) : '未指定');
export const brokerHasApi = (code: string): boolean => API_PROVIDERS.includes(code);

/** `GET /api/brokers` 的回應 —— 後端的常數，不是使用者資料。 */
export const brokerSuggestions = (): { suggestions: BrokerOption[] } => ({
  suggestions: BROKER_SUGGESTIONS.map((code) => ({
    code,
    label: brokerLabel(code),
    hasApi: brokerHasApi(code),
  })),
});

// ──────────────────────────────────────────────────────────────────────────
// portfolio.compute
// ──────────────────────────────────────────────────────────────────────────

/** `portfolio.json` 裡一檔股票（normalize 之後的形狀）。 */
export interface RawStockData {
  id: string;
  symbol: string;
  name: string;
  market: string;
  dividends: number;
  lots: (Required<Omit<Lot, 'dca'>> & Pick<Lot, 'dca'>)[];
}

export interface RawCashData {
  id: string;
  institution: string;
  currency: string;
  amount: number;
  note: string;
}

export interface RawLiabilityData {
  id: string;
  kind: 'card' | 'loan';
  institution: string;
  currency: string;
  balance: number;
  rate: number;
  monthlyPayment: number;
  termMonths: number;
  dueDay: number;
  cashId: string;
  dueAckDate: string;
  note: string;
}

export interface RawPortfolio {
  version: number;
  stocks: RawStockData[];
  cash: RawCashData[];
  liabilities: RawLiabilityData[];
  targets: { stock: number; cash: number; usStock?: number; crypto?: number };
}

/** 行情來源回來的一筆報價（`sinopac_client.quotes` 的形狀，加上 hub 補的 source）。 */
export interface Quote {
  symbol: string;
  name: string | null;
  price: number;
  previousClose: number | null;
  change: number | null;
  changePercent: number | null;
  openPrice: number | null;
  highPrice: number | null;
  lowPrice: number | null;
  isClose: boolean | null;
  date: string | null;
  source: string;
  sourceLabel: string;
  /** 海外股（Yahoo）才有：ETF／EQUITY */
  instrumentType?: string | null;
}

const REBALANCE_BAND = 1.0;

// `portfolio.CATEGORIES` / `category_of` / `quote_currency` / `quote_key`
type Category = 'stock' | 'usStock' | 'crypto';
type TargetKey = Category | 'cash';
const CATEGORIES: readonly (readonly [TargetKey, string])[] = [
  ['stock', '台股'],
  ['usStock', '海外股'],
  ['crypto', '加密貨幣'],
  ['cash', '現金'],
];
const HOLDING_DECIMALS: Record<Category, number> = { stock: 0, usStock: 0, crypto: 6 };

export function categoryOf(market: string | null | undefined): Category {
  const m = String(market ?? '').trim().toUpperCase();
  return m === 'US' || m === 'UK' ? 'usStock' : m === 'CRYPTO' ? 'crypto' : 'stock';
}
const quoteCurrency = (market: string) => (categoryOf(market) === 'stock' ? 'TWD' : 'USD');
export const quoteKey = (symbol: string, market: string) =>
  categoryOf(market) === 'stock' ? symbol.trim() : `${market.trim().toUpperCase()}:${symbol.trim().toUpperCase()}`;

function normalizeTargets(targets: Partial<Record<TargetKey, number>> | undefined): Record<TargetKey, number> {
  const clamp = (v: unknown) => Math.max(0, Math.min(100, Number(v) || 0));
  return Object.fromEntries(CATEGORIES.map(([k]) => [k, pyRound(clamp(targets?.[k]), 2)])) as Record<TargetKey, number>;
}

function rebalance(
  targets: RawPortfolio['targets'],
  values: Record<TargetKey, number>,
  total: number,
  stocks: readonly HoldingSource[] = [],
) {
  const t = normalizeTargets(targets);
  const weight = sum(CATEGORIES.map(([k]) => t[k]));
  if (weight <= 0 || total <= 0) {
    return { enabled: false, band: REBALANCE_BAND, targets: t, rows: [], holdings: [] as RebalanceHolding[] };
  }
  const scale = 100 / weight;
  const plan = CATEGORIES.filter(([k]) => k === 'stock' || k === 'cash' || t[k] > 0 || values[k] > 0).map(
    ([key, label]) => [key, label, values[key], t[key] * scale] as const,
  );
  const drifts = new Map<TargetKey, number>(); // 未四捨五入，給 holdings 用
  const rows = plan.map(([key, label, current, targetPct]) => {
    const targetValue = (total * targetPct) / 100;
    const drift = current - targetValue;
    drifts.set(key, drift);
    const driftPct = pct(drift, total);
    const action = Math.abs(driftPct) < REBALANCE_BAND ? 'hold' : drift > 0 ? 'reduce' : 'add';
    return {
      key,
      label,
      current: pyRound(current, 2),
      currentPct: pct(current, total),
      targetPct: pyRound(targetPct, 2),
      targetValue: pyRound(targetValue, 2),
      drift: pyRound(drift, 2),
      driftPct,
      action,
      amount: pyRound(Math.abs(drift), 2),
    } as const;
  });
  const holdings = rows
    .filter((r) => r.key !== 'cash')
    .flatMap((r) =>
      holdingsFor(
        stocks.filter((s) => (s.category ?? 'stock') === r.key),
        r.action,
        Math.abs(drifts.get(r.key)!),
        values[r.key],
        r.key as Category,
      ),
    );
  return {
    enabled: true,
    band: REBALANCE_BAND,
    targets: Object.fromEntries(CATEGORIES.map(([k]) => [k, pyRound(t[k] * scale, 2)])) as Record<TargetKey, number>,
    rows,
    balanced: rows.every((r) => r.action === 'hold'),
    holdings,
  };
}

interface HoldingSource {
  id: string;
  symbol: string;
  name: string;
  shares: number;
  price: number;
  marketValue: number;
  hasLivePrice?: boolean;
  category?: Category;
  currency?: string;
  fxRate?: number;
}

/**
 * `_rebalance_holdings`：某個股票類別要減碼（加碼）的金額依該類各檔市值比例分攤。
 * 按市值比例攤＝每一檔動同一個比例的股數，所以直接 `floor(股數 × 金額 ÷ 類別市值)`
 * （加密貨幣到小數六位），`amount = shares × price × 匯率`。只列 > 0 的，金額大到小；
 * 減碼不超過現有股數。
 */
function holdingsFor(
  stocks: readonly HoldingSource[],
  action: string,
  amount: number,
  stockValue: number,
  category: Category = 'stock',
): RebalanceHolding[] {
  if ((action !== 'reduce' && action !== 'add') || amount <= 0 || stockValue <= 0) return [];
  if (stocks.some((s) => s.marketValue < 0)) return [];
  const fraction = amount / stockValue;
  const step = 10 ** HOLDING_DECIMALS[category];
  const out: RebalanceHolding[] = [];
  for (const s of stocks) {
    const rate = s.fxRate ?? 1;
    if (s.price <= 0 || s.shares <= 0 || s.marketValue <= 0) continue;
    const exact = s.shares * fraction * step;
    let units = Math.floor(exact + 1e-9 * Math.max(1, exact));
    if (action === 'reduce') units = Math.min(units, Math.floor(s.shares * step + 1e-9));
    if (units <= 0) continue;
    const shares = step === 1 ? units : units / step;
    out.push({
      stockId: s.id,
      symbol: s.symbol,
      name: s.name,
      category,
      currency: s.currency ?? 'TWD',
      action,
      shares,
      price: pyRound(s.price, 4),
      amount: pyRound(shares * s.price * rate, 2),
      hasLivePrice: Boolean(s.hasLivePrice),
    });
  }
  return out.sort((a, b) => b.amount - a.amount || byText(a.symbol, b.symbol));
}

/** 從已算好的 `rebalance` 反推個股建議（測試「類別是 hold 就沒有」用） */
export function rebalanceHoldings(
  rb: { enabled: boolean; rows: readonly { key: string; action: string; amount: number }[] },
  stocks: readonly HoldingSource[],
): RebalanceHolding[] {
  const row = rb.rows.find((r) => r.key === 'stock');
  if (!rb.enabled || !row) return [];
  const tw = stocks.filter((s) => (s.category ?? 'stock') === 'stock');
  return holdingsFor(tw, row.action, row.amount, sum(tw.map((s) => s.marketValue)));
}

/** `portfolio._day_profit()`：今日買進的批次只計剩餘股數，其餘用昨收。 */
function dayProfit(stockId: string, lots: readonly Lot[], price: number | null, quote: Quote | null | undefined,
  fxRate: number, trades: readonly { stockId: string; lotId: string; side: string; shares: number; price: number }[]): number | null {
  if (price === null) return null;
  const previous = quote?.previousClose ?? (quote?.change != null ? price - quote.change : null);
  let profit = 0;
  for (const lot of lots) {
    const buys = trades.filter((t) => t.side === 'buy' && t.stockId === stockId && t.lotId && t.lotId === lot.id && t.shares > 0);
    const quantity = sum(buys.map((t) => t.shares));
    const bought = Math.min(lot.shares, quantity);
    if (bought) profit += bought * (price - sum(buys.map((t) => t.shares * t.price)) / quantity);
    if (lot.shares > bought) {
      if (previous === null) return null;
      profit += (lot.shares - bought) * (price - previous);
    }
  }
  return pyRound(profit * fxRate, 2);
}

/** `portfolio.compute()` 的逐行移植。回傳形狀與後端相同（不含 snapshot 層補的欄位）。 */
export function compute(
  data: RawPortfolio,
  quotes: Record<string, Quote | null>,
  rates: Record<string, number>,
  fees: FeeTableLike = feeTable(),
  dayTrades: readonly { stockId: string; lotId: string; side: string; shares: number; price: number }[] = [],
) {
  let stockMarketValue = 0;
  let stockCostValue = 0;
  let stockDividends = 0;
  let stockNetProceeds = 0;
  const byBroker = new Map<string, number>();
  const byCategory: Record<Category, number> = { stock: 0, usStock: 0, crypto: 0 };

  const stocks = data.stocks.map((s) => {
    const market = (s.market || 'TSE').trim().toUpperCase() || 'TSE';
    const category = categoryOf(market);
    const priceDecimals = category === 'crypto' ? 8 : 4;
    const currency = quoteCurrency(market);
    const fxRate = currency !== 'TWD' ? (rates[currency] ?? 1) : 1;

    const lots = s.lots;
    const shares = sum(lots.map((l) => l.shares));
    let costNative = sum(lots.map((l) => l.shares * l.cost));

    const q = quotes[quoteKey(s.symbol, market)] ?? null;
    // 美股的手續費分 ETF／個股；美股、英股的成本含買進手續費
    const etf = category === 'usStock' ? quoteIsEtf(q) : null;
    costNative += buyFeeNative(market, lots, etf, fees);
    const avgCost = shares ? costNative / shares : 0;
    const hasPrice = q !== null && q.price !== null && q.price !== undefined;
    const effective = hasPrice ? q!.price : avgCost;

    const marketValue = shares * effective * fxRate;
    const costValue = costNative * fxRate;
    const unrealized = marketValue - costValue;
    const dividends = s.dividends;
    // 全部賣出的費稅：每家券商各算一筆、各套自己的費率
    const costs = sellCostsTwd(s.symbol, market, category, lots, effective, fxRate, etf, fees, marketValue);

    stockMarketValue += marketValue;
    stockCostValue += costValue;
    stockDividends += dividends;
    stockNetProceeds += costs.net;
    byCategory[category] += marketValue;

    for (const lot of lots) {
      const code = normalizeBroker(lot.broker);
      byBroker.set(code, (byBroker.get(code) ?? 0) + lot.shares * effective * fxRate);
    }

    const opt = (v: number | null | undefined, digits: number) =>
      q && v !== null && v !== undefined ? pyRound(v, digits) : null;

    return {
      id: s.id,
      symbol: s.symbol,
      name: (q?.name ? q.name : s.name) || s.symbol,
      market,
      category,
      currency,
      fxRate: pyRound(fxRate, 6),
      lots,
      shares,
      sheets: pyRound(shares / 1000, 3),
      avgCost: pyRound(avgCost, priceDecimals),
      costValue: pyRound(costValue, 2),
      price: pyRound(effective, priceDecimals),
      hasLivePrice: hasPrice,
      priceSource: (hasPrice && q ? q.source || 'unknown' : 'cost') as
        | 'fubon'
        | 'sinopac'
        | 'yahoo'
        | 'binance'
        | 'twse'
        | 'tpex'
        | 'cost'
        | 'unknown',
      priceSourceLabel: hasPrice && q ? q.sourceLabel || '' : '成本價',
      change: opt(q?.change, priceDecimals),
      changePercent: opt(q?.changePercent, 2),
      previousClose: opt(q?.previousClose, priceDecimals),
      openPrice: opt(q?.openPrice, priceDecimals),
      highPrice: opt(q?.highPrice, priceDecimals),
      lowPrice: opt(q?.lowPrice, priceDecimals),
      isClose: q ? q.isClose : null,
      quoteDate: q ? q.date : null,
      marketValue: pyRound(marketValue, 2),
      sellFee: costs.fee,
      sellTax: costs.tax,
      netProceeds: costs.net,
      netUnrealized: pyRound(costs.net - costValue, 2),
      netUnrealizedPct: pct(costs.net - costValue, costValue),
      isEtf: (category === 'stock' && isEtf(s.symbol)) || Boolean(etf),
      instrumentType: q?.instrumentType ?? null,
      feeNote: feeNote(market, etf, fees, lots),
      unrealized: pyRound(unrealized, 2),
      unrealizedPct: pct(unrealized, costValue),
      dividends: pyRound(dividends, 2),
      totalPl: pyRound(unrealized + dividends, 2),
      totalPlPct: pct(unrealized + dividends, costValue),
      dayPl: dayProfit(s.id, lots, hasPrice ? effective : null, q, fxRate, dayTrades),
      // compute() 算完總資產才補（下面）
      assetPct: 0,
    };
  });
  // Python 的 sort 是穩定排序，JS 的 Array.prototype.sort 也是（ES2019 起）
  stocks.sort((a, b) => b.marketValue - a.marketValue);

  let cashTotalTwd = 0;
  const cash = data.cash.map((c) => {
    const currency = (c.currency || 'TWD').toUpperCase();
    const rate = rates[currency] ?? 1;
    const twd = c.amount * rate;
    cashTotalTwd += twd;
    return {
      id: c.id,
      institution: c.institution,
      currency,
      amount: pyRound(c.amount, 2),
      rate: pyRound(rate, 6),
      twdValue: pyRound(twd, 2),
      note: c.note ?? '',
    };
  });
  cash.sort((a, b) => b.twdValue - a.twdValue);

  let liabilityTotalTwd = 0;
  const liabilities = data.liabilities.map((l) => {
    const currency = (l.currency || 'TWD').toUpperCase();
    const rate = rates[currency] ?? 1;
    const twd = l.balance * rate;
    liabilityTotalTwd += twd;
    return {
      id: l.id,
      kind: l.kind,
      institution: l.institution,
      currency,
      balance: pyRound(l.balance, 2),
      rate: l.rate,
      monthlyPayment: l.monthlyPayment,
      termMonths: Math.trunc(l.termMonths),
      dueDay: Math.trunc(l.dueDay),
      cashId: l.cashId,
      dueAckDate: l.dueAckDate,
      fxRate: pyRound(rate, 6),
      twdValue: pyRound(twd, 2),
      note: l.note,
    };
  });
  liabilities.sort((a, b) => b.twdValue - a.twdValue);

  const total = stockMarketValue + cashTotalTwd;
  const unrealizedTotal = stockMarketValue - stockCostValue;
  const dayPl = sum(stocks.flatMap((s) => (s.dayPl === null ? [] : [s.dayPl])));

  for (const row of stocks) row.assetPct = pct(row.marketValue, total);
  const categoryValues: Record<TargetKey, number> = { ...byCategory, cash: cashTotalTwd };

  const byCurrency = new Map<string, number>();
  for (const c of cash) byCurrency.set(c.currency, (byCurrency.get(c.currency) ?? 0) + c.twdValue);

  return {
    stocks,
    cash,
    liabilities,
    allocation: CATEGORIES.filter(([k]) => k === 'stock' || k === 'cash' || categoryValues[k] > 0).map(
      ([key, label]) => ({
        key,
        label,
        value: pyRound(categoryValues[key], 2),
        percent: pct(categoryValues[key], total),
      }),
    ),
    cashByCurrency: [...byCurrency.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([currency, v]) => ({ currency, twdValue: pyRound(v, 2), percent: pct(v, total) })),
    holdingAllocation: [
      ...stocks.map((s) => ({
        key: s.id,
        label: `${s.name} ${s.symbol}`,
        value: s.marketValue,
        percent: pct(s.marketValue, total),
      })),
      ...cash.map((c) => ({
        key: c.id,
        label: `${c.institution} ${c.currency}`,
        value: c.twdValue,
        percent: pct(c.twdValue, total),
      })),
    ],
    brokerAllocation: [
      ...[...byBroker.entries()]
        .sort((a, b) => b[1] - a[1])
        .filter(([, value]) => value > 0)
        .map(([code, value]) => ({
          key: `broker-${code || 'none'}`,
          label: brokerLabel(code),
          value: pyRound(value, 2),
          percent: pct(value, total),
          hasApi: brokerHasApi(code),
        })),
      ...cash
        .filter((c) => c.twdValue > 0)
        .map((c) => ({
          key: `cash-${c.id}`,
          label: `${c.institution}（現金）`,
          value: c.twdValue,
          percent: pct(c.twdValue, total),
          hasApi: false,
        })),
    ],
    rebalance: rebalance(data.targets, categoryValues, total, stocks),
    totals: {
      total: pyRound(total, 2),
      stockMarketValue: pyRound(stockMarketValue, 2),
      twStockMarketValue: pyRound(byCategory.stock, 2),
      usStockMarketValue: pyRound(byCategory.usStock, 2),
      cryptoMarketValue: pyRound(byCategory.crypto, 2),
      stockCostValue: pyRound(stockCostValue, 2),
      cashTwd: pyRound(cashTotalTwd, 2),
      liabilities: pyRound(liabilityTotalTwd, 2),
      netWorth: pyRound(total - liabilityTotalTwd, 2),
      netProceeds: pyRound(stockNetProceeds, 2),
      netTotal: pyRound(stockNetProceeds + cashTotalTwd, 2),
      sellCosts: pyRound(stockMarketValue - stockNetProceeds, 2),
      netUnrealized: pyRound(stockNetProceeds - stockCostValue, 2),
      netUnrealizedPct: pct(stockNetProceeds - stockCostValue, stockCostValue),
      unrealized: pyRound(unrealizedTotal, 2),
      unrealizedPct: pct(unrealizedTotal, stockCostValue),
      dividends: pyRound(stockDividends, 2),
      totalPl: pyRound(unrealizedTotal + stockDividends, 2),
      totalPlPct: pct(unrealizedTotal + stockDividends, stockCostValue),
      dayPl: pyRound(dayPl, 2),
      dayPlPct: pct(dayPl, stockMarketValue - dayPl),
    },
  };
}

// ──────────────────────────────────────────────────────────────────────────
// liability_logic.due_status / attach_due
// ──────────────────────────────────────────────────────────────────────────

/**
 * 待繳判定。有期別歷史時取最近已過的繳款日；沒有歷史時從本月開始追蹤，
 * 避免剛設定繳款日就憑空產生上個月的逾期。
 */
/** 首次啟用繳款日，以前一期為追蹤水位線（liability_logic.start_due_tracking）。 */
export function startDueTracking<T extends { dueDay?: number; dueAckDate?: string }>(item: T, previous: { dueDay?: number }, today: string): T {
  const day = Math.trunc(item.dueDay || 0);
  if (day < 1 || day > 31 || previous.dueDay) return { ...item };
  const current = parseDay(today);
  const previousMonth = prevMonth(current.y, current.m);
  const cutoff = clampDay(previousMonth.y, previousMonth.m, day);
  return { ...item, dueAckDate: (item.dueAckDate || '') > cutoff ? item.dueAckDate : cutoff };
}

export function dueStatus(
  liability: Pick<RawLiabilityData, 'id' | 'kind' | 'balance' | 'monthlyPayment' | 'dueDay' | 'dueAckDate'> & {
    bankDueDate?: string;
  },
  repayments: Pick<Repayment, 'liabilityId' | 'date'>[],
  today: string,
): DueStatus {
  const day = Math.trunc(liability.dueDay || 0);
  if (day < 1 || day > 31) return { tracked: false };

  const t = parseDay(today);
  const thisMonth = clampDay(t.y, t.m, day);
  let due: string;
  if (thisMonth <= today) {
    due = thisMonth;
  } else {
    const p = prevMonth(t.y, t.m);
    due = clampDay(p.y, p.m, day);
  }
  const dates = repayments
    .filter((r) => r.liabilityId === liability.id && /^\d{4}-\d{2}-\d{2}$/.test(r.date))
    .map((r) => r.date)
    .sort();
  const last = dates.at(-1) ?? null;

  let ack: string | null = /^\d{4}-\d{2}-\d{2}$/.test(liability.dueAckDate || '') ? liability.dueAckDate! : null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(liability.bankDueDate || '')) {
    const bankMark = addDays(liability.bankDueDate!, -1);
    if (ack === null || bankMark > ack) ack = bankMark;
  }
  if (dates.length === 0 && ack === null) due = thisMonth;

  // 還款分配到期別（見 liability_logic.due_status）：每一筆給它自然那一期以前、
  // 最早還沒繳的那一期；遲繳不會把下一期也算成繳了
  const prevDueOf = (iso: string): string => {
    const p = parseDay(iso);
    const pm = prevMonth(p.y, p.m);
    return clampDay(pm.y, pm.m, day);
  };
  const nextDueOf = (iso: string): string => {
    const p = parseDay(iso);
    return p.m === 12 ? clampDay(p.y + 1, 1, day) : clampDay(p.y, p.m + 1, day);
  };
  const naturalDue = (r: string): string => {
    const p = parseDay(r);
    const thisDue = clampDay(p.y, p.m, day);
    return r <= thisDue ? thisDue : nextDueOf(r);
  };

  // 第一筆紀錄從離它最近的那一期開始算（8/11 是晚一天的 8/10，不是提早的 9/10）
  const dayNum = (iso: string): number => {
    const p = parseDay(iso);
    return Date.UTC(p.y, p.m - 1, p.d) / 86_400_000;
  };
  const nearestDue = (r: string): string => {
    const after = naturalDue(r);
    const before = prevDueOf(after);
    return dayNum(r) - dayNum(before) < dayNum(after) - dayNum(r) ? before : after;
  };

  let horizon = due;
  for (let i = 0; i < 60; i += 1) horizon = prevDueOf(horizon);
  let start = dates.length ? nearestDue(dates[0]!) : due;
  if (due < start) start = due;
  if (start < horizon) start = horizon;
  // 「忽略本期」是水位線：那一期（含）以前都算處理過了
  if (ack !== null) {
    let afterAck = naturalDue(ack);
    if (afterAck <= ack) afterAck = nextDueOf(afterAck);
    if (start < afterAck) start = afterAck;
  }
  const end = nextDueOf(due);
  const periods: string[] = [];
  for (let cursor = start; cursor <= end; cursor = nextDueOf(cursor)) periods.push(cursor);

  const covered = new Set<string>();
  for (const r of dates) {
    const natural = naturalDue(r);
    for (const p of periods) {
      if (p > natural) break;
      if (!covered.has(p)) {
        covered.add(p);
        break;
      }
    }
  }

  const paid = covered.has(due) || (ack !== null && ack >= due);

  let overdue = 0;
  if (!paid) {
    let cursor = prevDueOf(due);
    while (cursor >= start && !covered.has(cursor) && overdue < 60) {
      overdue += 1;
      cursor = prevDueOf(cursor);
    }
  }

  let nextDue = due;
  for (let i = 0; i < 60; i += 1) {
    const done = covered.has(nextDue) || (nextDue === due && ack !== null && ack >= due);
    if (!done) break;
    nextDue = nextDueOf(nextDue);
  }

  const balance = liability.balance;
  const suggested =
    liability.kind === 'card'
      ? balance
      : liability.monthlyPayment > 0
        ? Math.min(liability.monthlyPayment, balance)
        : 0;

  return {
    tracked: true,
    dueDate: due,
    paid,
    pending: !paid && balance > 0,
    suggested: pyRound(Math.max(suggested, 0), 4),
    overduePeriods: overdue,
    lastRepaidDate: last ?? '',
    nextDueDate: nextDue,
  };
}

// ──────────────────────────────────────────────────────────────────────────
// trade_logic.summarize
// ──────────────────────────────────────────────────────────────────────────

export function summarizeTrades(rows: Trade[], year: string): TradeSummary {
  let realized = 0;
  let realizedYtd = 0;
  let costTotal = 0;
  let costYtd = 0;
  let realizedForPct = 0;
  let realizedYtdForPct = 0;
  let buyAmount = 0;
  let sellAmount = 0;
  let feeTotal = 0;
  let taxTotal = 0;
  let buys = 0;
  let sells = 0;

  for (const r of rows) {
    feeTotal += r.fee;
    taxTotal += r.tax;
    if (r.side === 'buy') {
      buys += 1;
      buyAmount += r.amount;
      continue;
    }
    sells += 1;
    sellAmount += r.amount;
    if (typeof r.realized !== 'number') continue;
    realized += r.realized;
    const inYtd = r.date.startsWith(year);
    if (inYtd) realizedYtd += r.realized;
    const cost =
      typeof r.costBasis === 'number' && r.shares > 0 && r.costBasis >= 0 ? r.shares * r.costBasis : null;
    if (cost !== null && cost > 0) {
      costTotal += cost;
      realizedForPct += r.realized;
      if (inYtd) {
        costYtd += cost;
        realizedYtdForPct += r.realized;
      }
    }
  }
  const ratio = (num: number, den: number) => (den <= 0 ? null : pyRound((num / den) * 100, 2));
  return {
    count: rows.length,
    buys,
    sells,
    buyAmount: pyRound(buyAmount, 2),
    sellAmount: pyRound(sellAmount, 2),
    feeTotal: pyRound(feeTotal, 2),
    taxTotal: pyRound(taxTotal, 2),
    realized: pyRound(realized, 2),
    realizedYtd: pyRound(realizedYtd, 2),
    realizedCost: pyRound(costTotal, 2),
    realizedPct: ratio(realizedForPct, costTotal),
    realizedYtdCost: pyRound(costYtd, 2),
    realizedYtdPct: ratio(realizedYtdForPct, costYtd),
    year,
  };
}

/** 新到舊：日期、同日再比 ts。trades / dividends / fx / repayments 都是這個排序。 */
export const newestFirst = <T extends { date: string; ts: number }>(rows: T[]): T[] =>
  [...rows].sort((a, b) => byText(b.date, a.date) || b.ts - a.ts);

// ──────────────────────────────────────────────────────────────────────────
// expense_logic
// ──────────────────────────────────────────────────────────────────────────

export const EXPENSE_DEFAULT_CATEGORIES = [
  '房租居住', '3C 家電', '家具家飾', '居家修繕', '汽機車', '交通通勤', '醫療保健', '保險', '稅費',
  '教育進修', '旅遊住宿', '餐飲聚會', '娛樂休閒', '服飾精品', '婚禮喜慶', '育兒', '寵物', '家庭支出',
  '禮物捐贈', '其他',
];

export function filterExpenses(
  rows: Expense[],
  filters: { year?: number; category?: string; q?: string } = {},
): Expense[] {
  const wantCategory = (filters.category ?? '').trim().toLowerCase();
  const wantQuery = (filters.q ?? '').trim().toLowerCase();
  const year = filters.year ?? 0;
  return rows
    .filter((row) => {
      if (year && !row.date.startsWith(`${String(year).padStart(4, '0')}-`)) return false;
      if (wantCategory && row.category.toLowerCase() !== wantCategory) return false;
      if (wantQuery) {
        const hay = [row.title, row.category, row.merchant, row.note].join(' ').toLowerCase();
        if (!hay.includes(wantQuery)) return false;
      }
      return true;
    })
    .sort((a, b) => byText(b.date, a.date) || b.ts - a.ts);
}

export function summarizeExpenses(rows: Expense[]): ExpensesResponse['summary'] {
  // 單筆收入（kind === 'income'）不是消費，不進支出合計。對齊 expense_logic.summarize。
  const spending = rows.filter((row) => row.kind !== 'income');
  const totals = new Map<string, ExpenseCurrencySummary>();
  const largest = new Map<string, Expense>();
  const categories = new Map<string, Map<string, ExpenseCurrencySummary>>();

  for (const row of spending) {
    const currency = (row.currency || 'TWD').trim().toUpperCase() || 'TWD';
    const amount = row.amount;
    const total = totals.get(currency) ?? { currency, amount: 0, count: 0 };
    total.amount += amount;
    total.count += 1;
    totals.set(currency, total);

    const current = largest.get(currency);
    if (!current || amount > current.amount) largest.set(currency, row);

    const category = (row.category || '其他').trim() || '其他';
    const byCurrency = categories.get(category) ?? new Map<string, ExpenseCurrencySummary>();
    const catTotal = byCurrency.get(currency) ?? { currency, amount: 0, count: 0 };
    catTotal.amount += amount;
    catTotal.count += 1;
    byCurrency.set(currency, catTotal);
    categories.set(category, byCurrency);
  }

  const currencyOrder = (a: string, b: string) =>
    (a === 'TWD' ? 0 : 1) - (b === 'TWD' ? 0 : 1) || byText(a, b);

  return {
    count: spending.length,
    byCurrency: [...totals.values()].sort((a, b) => currencyOrder(a.currency, b.currency)),
    largestByCurrency: [...largest.keys()]
      .sort(currencyOrder)
      .map((currency) => ({ currency, expense: largest.get(currency)! })),
    byCategory: [...categories.entries()]
      .sort((a, b) => byText(a[0].toLowerCase(), b[0].toLowerCase()))
      .map(([category, values]) => ({
        category,
        byCurrency: [...values.values()].sort((a, b) => currencyOrder(a.currency, b.currency)),
      })),
  };
}

// ──────────────────────────────────────────────────────────────────────────
// income_logic / recurring_expense_logic
// ──────────────────────────────────────────────────────────────────────────

export const INCOME_DEFAULT_CATEGORIES = ['薪資', '租金', '年金', '津貼', '其他'];

export function periodDueDate(period: string, dayOfMonth: number): string {
  const [y, m] = period.split('-').map(Number) as [number, number];
  return clampDay(y, m, Math.max(1, Math.trunc(dayOfMonth)));
}

/** income_logic.due_items 與 recurring_expense_logic.due_items 是同一套規則，只差 id 欄名。 */
function dueItemsFor(
  rules: { id: string; active: boolean; startMonth: string; endMonth: string; dayOfMonth: number }[],
  handled: Set<string>,
  today: string,
) {
  const current = today.slice(0, 7);
  const out: { ruleId: string; period: string; dueDate: string; state: 'upcoming' | 'due' | 'overdue' }[] = [];
  for (const rule of rules) {
    if (!rule.active && !rule.endMonth) continue;
    let period = rule.startMonth;
    const end = rule.endMonth || current;
    const last = end < current ? end : current;
    while (period && period <= last) {
      if (!handled.has(`${rule.id}|${period}`)) {
        const due = periodDueDate(period, rule.dayOfMonth || 1);
        const state = due > today ? 'upcoming' : due === today ? 'due' : 'overdue';
        out.push({ ruleId: rule.id, period, dueDate: due, state });
      }
      period = nextPeriod(period);
    }
  }
  return out.sort((a, b) => byText(a.dueDate, b.dueDate) || byText(a.ruleId, b.ruleId));
}

export function incomeDueItems(
  rules: RecurringIncome[],
  occurrences: IncomeOccurrence[],
  today: string,
): IncomeDueItem[] {
  const handled = new Set(occurrences.map((o) => `${o.recurringIncomeId}|${o.period}`));
  return dueItemsFor(rules, handled, today).map(({ ruleId, ...rest }) => ({
    recurringIncomeId: ruleId,
    ...rest,
  }));
}

export function recurringExpenseDueItems(
  rules: RecurringExpense[],
  occurrences: ExpenseOccurrence[],
  today: string,
): RecurringExpenseDueItem[] {
  const handled = new Set(occurrences.map((o) => `${o.recurringExpenseId}|${o.period}`));
  return dueItemsFor(rules, handled, today).map(({ ruleId, ...rest }) => ({
    recurringExpenseId: ruleId,
    ...rest,
  }));
}

/** 規則排序：啟用中在前，再依名稱。兩種固定收支相同。 */
export const sortRules = <T extends { active: boolean; name: string }>(rules: T[]): T[] =>
  [...rules].sort(
    (a, b) => Number(!a.active) - Number(!b.active) || byText(a.name.toLowerCase(), b.name.toLowerCase()),
  );

/** 處理紀錄排序：期別新到舊、同期再比 ts。 */
export const sortOccurrences = <T extends { period: string; ts: number }>(rows: T[]): T[] =>
  [...rows].sort((a, b) => byText(b.period, a.period) || b.ts - a.ts);

export function filterIncomeOccurrences(rows: IncomeOccurrence[], year = 0, q = ''): IncomeOccurrence[] {
  const needle = q.trim().toLowerCase();
  return sortOccurrences(
    rows.filter((row) => {
      if (year && !row.period.startsWith(`${String(year).padStart(4, '0')}-`)) return false;
      const hay = [row.sourceName, row.category, row.note].join(' ').toLowerCase();
      return !needle || hay.includes(needle);
    }),
  );
}

export function filterExpenseOccurrences(rows: ExpenseOccurrence[], year = 0, q = ''): ExpenseOccurrence[] {
  const needle = q.trim().toLowerCase();
  return sortOccurrences(
    rows.filter((row) => {
      if (year && !row.period.startsWith(`${String(year).padStart(4, '0')}-`)) return false;
      const hay = [row.itemName, row.category, row.merchant, row.note, row.status].join(' ').toLowerCase();
      return !needle || hay.includes(needle);
    }),
  );
}

export function summarizeIncomes(rows: IncomeOccurrence[]): IncomesResponse['summary'] {
  const totals = new Map<string, { currency: string; amount: number; count: number }>();
  const months = new Map<string, Map<string, { currency: string; amount: number; count: number }>>();
  let skipped = 0;
  let received = 0;
  for (const row of rows) {
    if (row.status !== 'received') {
      skipped += 1;
      continue;
    }
    received += 1;
    const currency = row.currency || 'TWD';
    const total = totals.get(currency) ?? { currency, amount: 0, count: 0 };
    total.amount += row.amount;
    total.count += 1;
    totals.set(currency, total);
    const monthly = months.get(row.period) ?? new Map();
    const m = monthly.get(currency) ?? { currency, amount: 0, count: 0 };
    m.amount += row.amount;
    m.count += 1;
    monthly.set(currency, m);
    months.set(row.period, monthly);
  }
  const order = (a: { currency: string }, b: { currency: string }) =>
    (a.currency === 'TWD' ? 0 : 1) - (b.currency === 'TWD' ? 0 : 1) || byText(a.currency, b.currency);
  return {
    receivedCount: received,
    skippedCount: skipped,
    byCurrency: [...totals.values()].sort(order),
    byMonth: [...months.entries()]
      .sort((a, b) => byText(b[0], a[0]))
      .map(([month, values]) => ({ month, byCurrency: [...values.values()].sort(order) })),
  };
}

// ──────────────────────────────────────────────────────────────────────────
// history.load
// ──────────────────────────────────────────────────────────────────────────

/**
 * `GET /api/history?days=N`。後端以「今天 − N 天」為界（含）；fixture 的最後一點
 * 就是「今天」，所以這裡以最後一點為基準 —— 不必依賴跑測試那台機器的時鐘。
 */
export function sliceHistory(points: HistoryPoint[], days = 0): History {
  let rows = points;
  if (days > 0 && points.length) {
    const cutoff = addDays(points.at(-1)!.date, -days);
    rows = points.filter((p) => p.date >= cutoff);
  }
  const first = rows[0] ?? null;
  const last = rows.at(-1) ?? null;
  let change: number | null = null;
  let changePct: number | null = null;
  if (first && last && typeof first.total === 'number') {
    const base = first.total;
    change = pyRound((last.total ?? 0) - base, 2);
    changePct = base ? pyRound((change / base) * 100, 2) : 0;
  }
  return {
    points: rows,
    count: rows.length,
    firstDate: first ? first.date : null,
    lastDate: last ? last.date : null,
    change,
    changePct,
  };
}
