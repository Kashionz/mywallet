export interface Lot {
  id?: string;
  shares: number;
  cost: number;
  note?: string;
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

export type ProviderName = 'fubon' | 'sinopac';
export type ProviderMode = 'auto' | ProviderName;

export interface ProviderStatus {
  provider: ProviderName;
  label: string;
  sdk_installed: boolean;
  logged_in: boolean;
  message: string;
  accounts: string[];
}

export interface Connection {
  provider: ProviderMode;
  activeProvider: ProviderName | null;
  providers: Record<ProviderName, ProviderStatus>;
  logged_in: boolean;
  message: string;
}

export interface Snapshot {
  stocks: StockRow[];
  cash: CashRow[];
  allocation: Slice[];
  cashByCurrency: { currency: string; twdValue: number; percent: number }[];
  holdingAllocation: Slice[];
  rebalance: Rebalance;
  totals: Totals;
  fees: { discount: number; minFee: number };
  fx: { rates: Record<string, number>; source: 'online' | 'fallback'; updatedAt: number };
  connection: Connection;
  refreshSeconds: number;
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

export type SyncAction = 'add' | 'update' | 'same' | 'local-only';

export interface SyncItem {
  symbol: string;
  name: string;
  action: SyncAction;
  local: { shares: number; avgCost: number } | null;
  broker: { shares: number; avgCost: number } | null;
  dividends: number | null;
  shrinks?: boolean;
  sharesDelta?: number;
}

export interface SyncPlan {
  ok: boolean;
  provider: ProviderName;
  error?: string;
  items: SyncItem[];
  counts: Partial<Record<SyncAction, number>>;
  actionable: string[];
  recommended?: string[];
  hasShrinking?: boolean;
  balance?: { ok: boolean; currency?: string; amount?: number | null; error?: string };
  unmapped?: unknown[];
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
  };
}
