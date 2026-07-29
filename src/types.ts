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

export interface Totals {
  total: number;
  stockMarketValue: number;
  stockCostValue: number;
  cashTwd: number;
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
  totals: Totals;
  fx: { rates: Record<string, number>; source: 'online' | 'fallback'; updatedAt: number };
  connection: Connection;
  refreshSeconds: number;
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
