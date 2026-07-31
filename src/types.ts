export interface Lot {
  id?: string;
  shares: number;
  cost: number;
  /** 這批在哪家券商。空字串代表未指定，同步時會被保護不動。 */
  broker?: string;
  note?: string;
}

export interface BrokerOption {
  code: string;
  label: string;
  hasApi: boolean;
}

export interface RawStock {
  id: string;
  symbol: string;
  name: string;
  market: string;
  dividends: number;
  lots: Lot[];
}

export interface RawCash {
  id: string;
  institution: string;
  currency: string;
  amount: number;
  note?: string;
}

export interface StockRow {
  id: string;
  symbol: string;
  name: string;
  market: string;
  lots: Lot[];
  shares: number;
  sheets: number;
  avgCost: number;
  costValue: number;
  price: number;
  hasLivePrice: boolean;
  priceSource: 'fubon' | 'sinopac' | 'cost' | 'unknown';
  priceSourceLabel: string;
  change: number | null;
  changePercent: number | null;
  previousClose: number | null;
  isClose: boolean | null;
  quoteDate: string | null;
  marketValue: number;
  sellFee: number;
  sellTax: number;
  netProceeds: number;
  netUnrealized: number;
  netUnrealizedPct: number;
  isEtf: boolean;
  unrealized: number;
  unrealizedPct: number;
  dividends: number;
  totalPl: number;
  totalPlPct: number;
  dayPl: number | null;
}

export interface CashRow {
  id: string;
  institution: string;
  currency: string;
  amount: number;
  rate: number;
  twdValue: number;
  note: string;
}

export interface Slice {
  key: string;
  label: string;
  value: number;
  percent: number;
}

export type RebalanceAction = 'hold' | 'reduce' | 'add';

export interface RebalanceRow {
  key: 'stock' | 'cash';
  label: string;
  current: number;
  currentPct: number;
  targetPct: number;
  targetValue: number;
  drift: number;
  driftPct: number;
  action: RebalanceAction;
  amount: number;
}

export interface Rebalance {
  enabled: boolean;
  band: number;
  targets: { stock: number; cash: number };
  rows: RebalanceRow[];
  balanced?: boolean;
}

export interface Totals {
  total: number;
  stockMarketValue: number;
  stockCostValue: number;
  cashTwd: number;
  netProceeds: number;
  netTotal: number;
  sellCosts: number;
  netUnrealized: number;
  netUnrealizedPct: number;
  unrealized: number;
  unrealizedPct: number;
  dividends: number;
  totalPl: number;
  totalPlPct: number;
  dayPl: number;
  dayPlPct: number;
}

/** 能提供行情的券商 */
export type ProviderName = 'fubon' | 'sinopac';
export type ProviderMode = 'auto' | ProviderName;
/** 能查帳務（庫存、餘額）的券商。元大只做帳務，不取行情。 */
export type AccountProvider = ProviderName | 'yuanta';

export interface ProviderStatus {
  provider: AccountProvider;
  label: string;
  sdk_installed: boolean;
  logged_in: boolean;
  message: string;
  accounts: string[];
}

export interface Connection {
  provider: ProviderMode;
  activeProvider: ProviderName | null;
  providers: Record<ProviderName, ProviderStatus> & { yuanta?: ProviderStatus };
  logged_in: boolean;
  message: string;
}

export interface Snapshot {
  stocks: StockRow[];
  cash: CashRow[];
  allocation: Slice[];
  cashByCurrency: { currency: string; twdValue: number; percent: number }[];
  holdingAllocation: Slice[];
  brokerAllocation: (Slice & { hasApi: boolean })[];
  rebalance: Rebalance;
  totals: Totals;
  fees: { discount: number; minFee: number };
  fx: { rates: Record<string, number>; source: 'online' | 'fallback'; updatedAt: number };
  connection: Connection;
  refreshSeconds: number;
  /** 只有從同步端點回來的 snapshot 才有 */
  syncResult?: SyncResult;
}

export interface HistoryPoint {
  date: string;
  ts?: number;
  source?: string;
  total: number | null;
  stockMarketValue?: number | null;
  stockCostValue?: number | null;
  cashTwd?: number | null;
  unrealized?: number | null;
  netUnrealized?: number | null;
  dividends?: number | null;
}

export interface History {
  points: HistoryPoint[];
  count: number;
  firstDate: string | null;
  lastDate: string | null;
  change: number | null;
  changePct: number | null;
}

export type SyncAction = 'add' | 'update' | 'same' | 'local-only' | 'untagged';

export interface SyncItem {
  symbol: string;
  name: string;
  action: SyncAction;
  local: { shares: number; avgCost: number } | null;
  broker: { shares: number; avgCost: number } | null;
  /** 這檔在其他券商的股數，僅供參考，同步不會動到 */
  otherShares: number;
  /** 尚未標記券商的股數，有值就會擋住同步 */
  untaggedShares: number;
  dividends: number | null;
  /** 僅 local-only：移掉這家券商的批次後整檔會不會空掉（空了就連股票一起刪） */
  removesStock?: boolean;
  /** 僅 local-only：整檔一起刪時會失去的累計股利 */
  stockDividends?: number;
}

export interface SyncPlan {
  ok: boolean;
  provider: AccountProvider;
  providerLabel?: string;
  error?: string;
  items: SyncItem[];
  counts: Partial<Record<SyncAction, number>>;
  /** 可新增／更新的代碼 */
  actionable: string[];
  recommended?: string[];
  /** local-only 的代碼。刻意不進 recommended —— 移除要使用者自己勾。 */
  removable?: string[];
  needsTagging?: string[];
  balance?: { ok: boolean; currency?: string; amount?: number | null; error?: string };
  unmapped?: unknown[];
}

/** 套用同步後 `/api/sync/{p}/apply` 夾帶在 snapshot 上的結果。 */
export interface SyncResult {
  applied: string[];
  count: number;
  skipped: string[];
  removed: {
    symbol: string;
    name: string;
    shares: number;
    avgCost: number;
    removedStock: boolean;
    dividends?: number;
  }[];
  removedCount: number;
}

export interface StatusResponse extends Connection {
  settings: {
    refreshSeconds: number;
    fubon: {
      hasCredentials: boolean;
      accountId: string;
      certPath: string;
      resolvedCertPath: string;
      autoLogin: boolean;
    };
    sinopac: {
      hasCredentials: boolean;
      apiKeyMasked: string;
      simulation: boolean;
      autoLogin: boolean;
    };
    yuanta: {
      hasCredentials: boolean;
      account: string;
      sdkPath: string;
      simulation: boolean;
      autoLogin: boolean;
    };
  };
}

/** 側邊欄的分頁。 */
export type Page = 'overview' | 'stocks' | 'cash' | 'targets' | 'history';
