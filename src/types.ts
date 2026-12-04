export interface Lot {
  id?: string;
  shares: number;
  cost: number;
  /** 這批在哪家券商。空字串代表未指定，同步時會被保護不動。 */
  broker?: string;
  note?: string;
  /** 定期定額買進的批次：美股的買進手續費照券商的定期定額費率 */
  dca?: boolean;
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

/** 目標配置／資產結構的類別。`stock` 是台股（沿用舊鍵名） */
export type AssetCategory = 'stock' | 'usStock' | 'crypto';
export type TargetKey = AssetCategory | 'cash';

export interface StockRow {
  id: string;
  symbol: string;
  name: string;
  /** TSE／OTC／ESB／TIB／PSB（台股）、US（美股）、UK（英股，USD 交易線）、CRYPTO（加密貨幣） */
  market: string;
  /** 舊後端沒有 = 台股 */
  category?: AssetCategory;
  /**
   * 原幣：台股 TWD、美股與加密貨幣 USD。`avgCost`／`price`／`change`／
   * `previousClose`／開高低／`lots[].cost` 是原幣；市值、成本、損益、股利都是台幣。
   */
  currency?: string;
  /** 原幣 → 台幣的匯率（台股 1） */
  fxRate?: number;
  /** 市值佔總資產（不含負債）的 %，兩位小數。舊後端沒有 → 前端用市值 ÷ 總資產 */
  assetPct?: number;
  lots: Lot[];
  shares: number;
  sheets: number;
  avgCost: number;
  costValue: number;
  price: number;
  hasLivePrice: boolean;
  priceSource: 'fubon' | 'sinopac' | 'yahoo' | 'binance' | 'twse' | 'tpex' | 'cost' | 'unknown';
  priceSourceLabel: string;
  change: number | null;
  changePercent: number | null;
  previousClose: number | null;
  /** 日 K：開／高／低；可能為 null（前端會用昨收／現價補） */
  openPrice: number | null;
  highPrice: number | null;
  lowPrice: number | null;
  isClose: boolean | null;
  quoteDate: string | null;
  marketValue: number;
  sellFee: number;
  /**
   * 手續費說明（「0.15%」「0.08%」「ETF 每筆 US$3」），接在「手續費 · 」後面。
   * 台股與加密貨幣是 null；舊後端沒有這一欄 = 海外股不估算
   */
  feeNote?: string | null;
  /** Yahoo 的類型（ETF／EQUITY），海外股才有 */
  instrumentType?: string | null;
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

export type LiabilityKind = 'card' | 'loan';

/**
 * 待繳判定。後端純函式算的（`liability_logic.due_status`），本機與遠端
 * 走同一支 —— **純計算，不寫任何資料**，所以兩邊不會重複扣款。
 */
export interface DueStatus {
  tracked: boolean;
  /** tracked=false 時以下欄位不存在 */
  dueDate?: string;
  paid?: boolean;
  pending?: boolean;
  suggested?: number;
  /** 已過幾期沒記帳。只標示，不自動補記 */
  overduePeriods?: number;
  lastRepaidDate?: string;
  /**
   * 下一次要繳的那一期（還款分配到期別之後，本期起第一個還沒繳的）。雲端 schema 10
   * 起才有；舊映像沒有這個欄位時前端退回自己推算（`liabilityNextDue`）。
   */
  nextDueDate?: string;
}

export interface Liability {
  id: string;
  kind: LiabilityKind;
  institution: string;
  currency: string;
  balance: number;
  /** 年利率 %，0 = 未填。表單可與月付依本息攤還互推後存檔 */
  rate: number;
  /** 月付金，0 = 未填。外加當作貸款待繳的預填金額 */
  monthlyPayment: number;
  /** 剩餘期數（月）。0 = 未填，表單不互推年利率／月付 */
  termMonths: number;
  /** 每月繳款日 1–31，0 = 不追蹤到期 */
  dueDay: number;
  /** 指定扣款帳戶，空 = 每次自己選 */
  cashId: string;
  /**
   * 待繳「忽略本期」寫入的截止日期（YYYY-MM-DD）。
   * 本期 dueDate ≤ 此日則不提示；下期到期日往前走後會再亮。
   * 空字串 = 沒忽略。不扣現金、不改餘額。
   */
  dueAckDate: string;
  fxRate: number;
  twdValue: number;
  note: string;
  due: DueStatus;
  /**
   * 綁定銀行帳單的卡：銀行最近一次回報的卡片資訊（本機 sidecar，只有本機後端會回）。
   * `unposted` 是下期未入帳：`unpostedSource` 為 `bank` 是網銀總覽的數字、`unbilled` 是銀行的
   * 未入帳刷卡明細加總（玉山 App 的數字就是它）、`transactions` 是從授權紀錄反推的估計；
   * 拿不到就是 null（不是 0）。
   */
  bankCard?: {
    source: string | null;
    paymentDueDate: string | null;
    unposted: number | null;
    unpostedSource: 'bank' | 'unbilled' | 'transactions' | null;
    /** epoch 秒 */
    unpostedAsOf: number | null;
  };
}

export interface Repayment {
  id: string;
  ts: number;
  date: string;
  liabilityId: string;
  /** 記錄當下的名稱快照 */
  liabilityName: string;
  cashId: string;
  cashInstitution: string;
  currency: string;
  /** 實付總額，扣現金 */
  amount: number;
  /** 其中利息，只支出不還本 */
  interest: number;
  /** amount − interest，只有這部分減負債 */
  principal: number;
  note: string;
}

export interface RepaymentsResponse {
  repayments: Repayment[];
  summary: { count: number };
}

export interface RepaymentPreview {
  date: string;
  liabilityId: string;
  liabilityName: string;
  cashId: string;
  cashInstitution: string;
  currency: string;
  amount: number;
  interest: number;
  principal: number;
  balanceBefore: number;
  balanceAfter: number;
  cashBefore: number;
  cashAfter: number;
  warning: string;
  note: string;
}

export interface RepaymentResult {
  repayment: Repayment;
}

export interface Slice {
  key: string;
  label: string;
  value: number;
  percent: number;
}

export type RebalanceAction = 'hold' | 'reduce' | 'add';

export interface RebalanceRow {
  /** 台股與現金一定有；美股、加密貨幣只有設了目標或有持股才出現 */
  key: TargetKey;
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

/**
 * 再平衡建議落到個股：股票類別要減碼（加碼）的金額，依各檔市值比例分攤，
 * 換成整股。`amount = shares × price`，所以合計會略小於類別的差額（零股捨去）。
 */
export interface RebalanceHolding {
  stockId: string;
  symbol: string;
  name: string;
  /** 屬於哪一列（舊後端沒有 = 台股） */
  category?: AssetCategory;
  /** `price` 的幣別；`amount` 一律是台幣 */
  currency?: string;
  action: 'reduce' | 'add';
  shares: number;
  price: number;
  amount: number;
  /** false = 沒有即時報價，`price` 是成本價（新後端才有） */
  hasLivePrice?: boolean;
}

export interface Rebalance {
  enabled: boolean;
  band: number;
  /** 換算成加總 100 的目標。舊後端（雲端 schema < 11）只有 stock / cash */
  targets: { stock: number; cash: number; usStock?: number; crypto?: number };
  rows: RebalanceRow[];
  balanced?: boolean;
  /**
   * 個股層級的建議（依金額大到小，只列 ≥ 1 股的）。**舊後端與雲端不會回傳** ——
   * 沒有這個欄位時畫面只講類別層級的金額，不要自己在前端分攤。
   */
  holdings?: RebalanceHolding[];
}

export interface Totals {
  total: number;
  /** 全部持股（台股＋美股＋加密貨幣）的台幣市值 */
  stockMarketValue: number;
  /** 各類別的台幣市值（舊後端沒有） */
  twStockMarketValue?: number;
  usStockMarketValue?: number;
  cryptoMarketValue?: number;
  stockCostValue: number;
  cashTwd: number;
  /** 負債台幣總額。**total 不含它** */
  liabilities: number;
  /** total − liabilities */
  netWorth: number;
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
/** 能查帳務（台股庫存、交割戶餘額）並同步的券商 */
export type AccountProvider = 'sinopac' | 'fubon';

export interface ProviderStatus {
  provider: AccountProvider;
  label: string;
  sdk_installed: boolean;
  logged_in: boolean;
  message: string;
  accounts: string[];
  restartRequired?: boolean;
}

export interface Connection {
  provider: ProviderMode;
  activeProvider: ProviderName | null;
  providers: Record<ProviderName, ProviderStatus>;
  logged_in: boolean;
  message: string;
}

/**
 * 資料有多新鮮。**只有雲端會回傳** —— 桌面版直接連本機，沒有「資料可能是舊的」
 * 這個問題。
 *
 * 刻意是四個彼此獨立的事實而不是一個 `stale` 布林：台股 13:30 收盤，晚上十點
 * 看到「20 小時前的報價」是正常的，那也亮警告的話兩週後就會被無視 —— 而這個
 * 警告是防止靜默出錯的唯一防線。
 */
export interface Freshness {
  quotesAt: string | null;
  agentSeenAt: string | null;
  /** 本機那台電腦還活著嗎。心跳 30 秒一次，超過 2 分鐘沒出現就是 offline */
  agent: 'online' | 'offline';
  /** 市值是報價算的，還是沒有行情來源時退回的**成本價估算** */
  basis: 'quote' | 'cost';
  /** 匯率是線上取得還是離線備援 */
  rates: 'live' | 'fallback';
  /** 完全查不到匯率的幣別 —— 那幾筆會被當成 1.0 換算 */
  missingRates: string[];
}

/**
 * 這個後端能做什麼。**由後端宣告，不是前端偵測環境。**
 *
 * 本機有券商 SDK 所以恆為 true，雲端的 requirements.txt 永遠不會有券商 SDK
 * 所以恆為 false。隱藏 UI 不是安全機制 —— 真正的保證是雲端根本沒有那些端點。
 */
export interface Capabilities {
  /**
   * 能不能**直接**操作券商（登入、當場查庫存）。雲端不安裝任何券商 SDK，
   * 所以恆為 false —— 指令佇列做出來之後也還是 false，因為那裡確實沒有
   * 券商連線，只是能請別台電腦去連。
   */
  brokerActions: boolean;
  /**
   * 能不能改資料（持股／現金／目標／記帳）。雲端已開放寫入（帶 portfolio.version
   * 樂觀鎖）；舊後端不回傳 capabilities 時前端視為 true。
   */
  edit: boolean;
  /**
   * 能不能**請本機**去同步（指令佇列）。雲端 true、本機 false ——
   * 本機直接連得到券商，不需要繞一圈排隊等自己。
   *
   * 跟 `brokerActions` 分開是因為它們是兩件事：「我這裡連得到券商」與
   * 「我可以請那台電腦幫我連」。合成一個布林的話，遠端會顯示出根本不存在的
   * 券商登入面板。舊後端沒有這個欄位，視為 false。
   */
  remoteSync?: boolean;
  /** 遠端行情、銀行快照、集保、幣安與成交同步；舊服務沒有此欄位。 */
  remoteSyncTools?: boolean;
}

/** 指令佇列的一筆指令。 */
export type JobStatus = 'pending' | 'running' | 'done' | 'failed' | 'expired';

export interface Job {
  id: string;
  kind: 'sync.plan' | 'sync.apply' | 'quotes.refresh' | 'cash.plan' | 'cash.apply' |
    'tdcc.reconcile' | 'tdcc.map' | 'binance.status' | 'binance.plan' | 'binance.apply' |
    'deals.sync' | 'card.transactions' | 'card.import';
  payload: Record<string, unknown>;
  status: JobStatus;
  /** 完成才有。形狀由本機與前端約定，雲端只是原樣存 */
  result: Record<string, unknown> | null;
  /** 失敗／逾時才有。是給人看的一行字 */
  error: string;
  createdAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

/**
 * 雲端的 schema 版本落後了。
 *
 * 雲端與本機分開部署，中間的空窗期本機送出去的新欄位會被雲端**靜靜丟掉**
 * （回 200，欄位卻不見了）。這件事發生過三次，每次的急救都是在本機補一個
 * workaround 把值寫回本地快取 —— 對的急救，但不該是常態。
 *
 * 所以改成講出來：沒問題時後端**根本不會回這個欄位**，前端有值才顯示橫幅。
 */
export interface SchemaDrift {
  /** 這台電腦的本機後端需要雲端至少是第幾版 */
  required: number;
  /** 雲端實際回報的版本 */
  actual: number;
  /** 可以直接顯示給使用者的一行字，含要跑的部署指令 */
  message: string;
}

export interface Snapshot {
  stocks: StockRow[];
  cash: CashRow[];
  liabilities: Liability[];
  allocation: Slice[];
  cashByCurrency: { currency: string; twdValue: number; percent: number }[];
  holdingAllocation: Slice[];
  brokerAllocation: (Slice & { hasApi: boolean })[];
  rebalance: Rebalance;
  totals: Totals;
  fees: FeeTable;
  fx: { rates: Record<string, number>; source: 'online' | 'fallback'; updatedAt: number };
  connection: Connection;
  refreshSeconds: number;
  /** 只有從同步端點回來的 snapshot 才有 */
  syncResult?: SyncResult;
  /** 只有從記錄交易的端點回來的 snapshot 才有 */
  tradeResult?: TradeResult;
  /** 只有從記錄還款的端點回來的 snapshot 才有 */
  repaymentResult?: RepaymentResult;
  /** 只有從現金餘額同步端點回來的 snapshot 才有 */
  cashSyncResult?: CashSyncResult;
  cardSyncResult?: CardSyncResult;
  /**
   * 現金帳戶 ↔ 外部來源的綁定。**只有本機後端會回**（是本機 sidecar，不上雲），
   * 前端以它是否存在決定要不要顯示「同步帳戶」入口。
   */
  cashLinks?: Record<string, CashLinkInfo>;
  /** 負債列 ↔ 信用卡帳單來源的綁定。同 cashLinks，只有本機後端會回 */
  liabilityLinks?: Record<string, CashLinkInfo>;
  /** 樂觀鎖版本號。雲端恆有；本機在 cloud 啟用（cloud_meta）時也有。寫入必帶。 */
  version?: number;
  /** 只有雲端會回傳 */
  freshness?: Freshness;
  /** 舊版本機後端不會回傳，視為「可以操作券商」 */
  capabilities?: Capabilities;
  /**
   * 雲端的 schema 版本。瀏覽器版直接由雲端回報；桌面版沒有這個欄位
   * （它連的是本機後端，版本協商的結果在 `schemaDrift`）。
   */
  schemaVersion?: number;
  /** **只有落後時才有。** 有值就代表該去部署雲端了。 */
  schemaDrift?: SchemaDrift;
  /**
   * 每檔最近幾個交易日的收盤（舊→新，最後一點是現價），給個股明細的 7 日走勢線。
   * 本機 `price_history.py` 每天記一次、只記有即時報價的；剛開始用的前幾天
   * 點數不足、或舊後端沒有這個欄位時就是缺的 —— 畫面上不畫線，不補假資料。
   */
  sparklines?: Record<string, number[]>;
}

export type AiRiskLevel = 'low' | 'medium' | 'high';
export type AiInsightTone = 'positive' | 'attention' | 'neutral';
export type AiSuggestionPriority = 'high' | 'medium' | 'low';

export interface AiAnalysis {
  id: string;
  createdAt: string;
  summary: string;
  riskLevel: AiRiskLevel;
  highlights: {
    title: string;
    detail: string;
    tone: AiInsightTone;
  }[];
  suggestions: {
    title: string;
    reason: string;
    action: string;
    priority: AiSuggestionPriority;
  }[];
  disclaimer: string;
  model: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
  };
}

export interface AiAnalysesResponse {
  analyses: AiAnalysis[];
  count: number;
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
  /**
   * 負債台幣總額。**`total` 不含它。**
   *
   * 這兩欄是後來才加進 `history.FIELDS` 的，在那之前的每一天都是
   * `undefined` / `null`。**缺值不等於 0** —— 當成 0 會在走勢圖上畫出一段
   * 「負債從無到有」的假斜坡，而那段期間只是還沒有這個欄位而已。
   */
  liabilities?: number | null;
  /** total − liabilities。缺值的處理同 `liabilities`。 */
  netWorth?: number | null;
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
  /** 券商有、但不會同步的部位（富邦的融券／借券、查不到成本的） */
  unmapped?: SyncUnmapped[];
  /** 券商回 0 筆、本地卻有這家的批次 —— 多半是查詢異常，不是全部賣光 */
  brokerEmpty?: boolean;
}

export interface SyncUnmapped {
  symbol: string;
  orderType?: string;
  shares?: number;
  reason: string;
}

export interface BinanceSyncPlan {
  /** Windows 開始比對時的資料版本；套用不得改用背景重讀的新版本。 */
  version?: number;
  ok: boolean;
  items: {
    symbol: string;
    name: string;
    action: SyncAction;
    localShares: number;
    remoteShares: number | null;
    otherShares: number;
    untaggedShares: number;
    avgCost: number | null;
    removesStock: boolean;
    stockDividends: number;
  }[];
  actionable: string[];
  removable: string[];
}

/** 套用同步後 `/api/sync/{p}/apply` 夾帶在 snapshot 上的結果。 */
/**
 * 現金餘額的來源。**不是** `AccountProvider`：那份是券商庫存，這份是銀行／交割戶
 * 餘額（永豐、富邦交割戶直接問券商；其他走集保或直連銀行）。
 */
export type CashSource = 'sinopac' | 'fubon' | 'tdcc' | 'esun' | 'cathay';

export type CashSyncAction =
  | 'update'
  | 'same'
  | 'unbound'
  | 'ignored'
  | 'link-missing'
  | 'source-missing'
  | 'currency-mismatch'
  | 'no-rate';

/** `GET /api/cash-sync/{source}/plan` 的一列：來源的一個帳戶 */
export interface CashSyncItem {
  key: string;
  label: string;
  currency: string;
  /** 來源回報的餘額；`source-missing` 時是 null */
  sourceAmount: number | null;
  available: number | null;
  asOf: string | null;
  /** 綁定的現金帳戶；`unbound` 時是 null */
  cashId: string | null;
  institution: string | null;
  localAmount: number | null;
  /** 來源 − 本地 */
  diff: number | null;
  /** 本地自上次套用後的變動（記帳造成的） */
  localDrift: number | null;
  /** 近兩個營業日有流水帳連動這列：可能是 T+2 在途，不預設勾選 */
  recentLedger: boolean;
  action: CashSyncAction;
  hint: string;
}

export interface CashSyncPlan {
  version?: number;
  ok: boolean;
  source: CashSource;
  sourceLabel?: string;
  error?: string;
  /**
   * `TDCC_NEEDS_VERIFICATION`：集保沒登入或登入失效，在同步視窗輸入集保密碼重新登入。
   * `<BANK>_NEEDS_QUERY`／`<BANK>_NEEDS_IDENTITY`：要輸入密碼（第一次還要身分證與使用者代號）查詢。
   * `<BANK>_CONFIRM_REQUIRED`：銀行問「另一處已登入／新裝置，要繼續嗎？」，帶 `confirm` 重送。
   * `<BANK>_VERIFICATION`：要到官方 App 完成驗證，這裡做不到。前端只看後綴，不看是哪家。
   */
  errorCode?: string | null;
  /** 這個來源每次查詢都要輸入密碼（沒有可復用的 session） */
  needsCredentials?: boolean;
  /**
   * 錯誤的附加資訊。國泰的 OTP：`CATHAY_OTP_REQUIRED`／`CATHAY_OTP_INVALID` 時是
   * `{ otpChannel: 'sms' | 'email' }`（驗證碼寄到哪）
   */
  /** `otpPrefix`：國泰畫面上這組驗證碼的前四碼英文（背景瀏覽器的畫面看不到，後端讀出來給你核對；讀不到是 null） */
  errorExtra?: { otpChannel?: 'sms' | 'email' | null; otpPrefix?: string | null };
  /** 信用卡帳單 → 卡片負債。只有能回報帳單的來源（玉山、國泰）才有 */
  cards?: CardSyncPlan;
  /**
   * 活存查到了、信用卡帳單沒查到時的原因（例如玉山的信用卡網站逾時）。這時沒有 `cards`，
   * 活存照常比對；畫面在信用卡的位置講這一句，而不是整個同步失敗。
   */
  cardsError?: string;
  /** 來源對這次查詢結果的補充說明（例：玉山的本期剩餘應繳是估計值） */
  notes?: string[];
  items: CashSyncItem[];
  counts: Partial<Record<CashSyncAction, number>>;
  /** 可更新的 key（含 recentLedger 的） */
  actionable: string[];
  /** 預設勾選的 key：update 且沒有近期流水 */
  recommended: string[];
  /** `unbound` 的每個 key 可以綁到哪些既有現金列（同幣別、還沒綁別的來源） */
  candidates: Record<string, { id: string; institution: string; amount: number | null }[]>;
}

export type CardSyncAction = 'update' | 'same' | 'unbound' | 'ignored' | 'link-missing' | 'source-missing' | 'currency-mismatch';

/** 來源的一張卡（依幣別）對應到一筆 kind=card 的負債 */
export interface CardSyncItem {
  key: string;
  label: string;
  currency: string;
  /** 本期剩餘應繳 —— 寫進 `Liability.balance` 的就是這個 */
  sourceAmount: number | null;
  statementAmount: number | null;
  minimumPayment: number | null;
  paymentDueDate: string | null;
  billingPeriod: string | null;
  liabilityId: string | null;
  institution: string | null;
  localAmount: number | null;
  diff: number | null;
  action: CardSyncAction;
  hint: string;
}

export interface CardSyncPlan {
  source: CashSource;
  items: CardSyncItem[];
  counts: Partial<Record<CardSyncAction, number>>;
  actionable: string[];
  recommended: string[];
  candidates: Record<string, { id: string; institution: string; amount: number | null }[]>;
}

export interface CardSyncResult {
  source: CashSource;
  updated: { liabilityId: string; key: string; label: string; before: number; after: number }[];
  created: { liabilityId: string; key: string; label: string; after: number }[];
  count: number;
}

/** `POST /api/cash-sync/{source}/apply` 夾帶在 snapshot 上的結果 */
export interface CashSyncResult {
  source: CashSource;
  updated: { cashId: string; key: string; label: string; before: number; after: number }[];
  created: { cashId: string; key: string; label: string; after: number }[];
  count: number;
}

/** 一筆刷卡交易（`GET /api/card-sync/transactions/{liabilityId}`）。只給畫面看，不影響任何餘額 */
export interface CardTransaction {
  id: string;
  /** 消費日 YYYY-MM-DD */
  date: string;
  /** HH:MM，只有即時消費有 */
  time: string | null;
  /** 入帳日；未入帳是 null */
  postingDate: string | null;
  merchant: string;
  /** 正數＝消費，負數＝退款／回饋 */
  amount: number;
  currency: string;
  /** 外幣消費的原幣金額 */
  foreignAmount: number | null;
  foreignCurrency: string | null;
  /** 卡號末四碼 */
  card: string | null;
  status: 'posted' | 'unposted';
  /** 已經匯入到收支（而且那筆消費還在） */
  imported?: boolean;
  /** 不能匯入的原因（未入帳、退款）；可以匯入是 null */
  blocked?: string | null;
  /** 收支已經有同日、同金額的消費：可能手動記過了，不預設勾選 */
  possibleDuplicate?: boolean;
}

export interface CardTransactionsResponse {
  version?: number;
  ok: boolean;
  /** 這筆負債有沒有綁定銀行帳單來源 */
  linked: boolean;
  source: CashSource | null;
  label?: string | null;
  /** 這個來源抓得到明細（目前只有玉山） */
  supported?: boolean;
  /** 最近一次查詢的時間（epoch 秒）；還沒查過是 null */
  fetchedAt: number | null;
  /** 上次查詢只抓到一部分（例如未入帳那段沒抓到） */
  partial: boolean;
  items: CardTransaction[];
  /** 收支的消費分類（匯入時選） */
  categories?: string[];
}

/** `POST /api/card-sync/transactions/{liabilityId}/import` */
export interface CardImportResult {
  version?: number;
  ok: boolean;
  imported: number;
  /** 選了但不能匯入（已匯入、未入帳、退款） */
  skipped: number;
  /** 中途失敗時沒寫進去的筆數 */
  remaining: number;
  error: string | null;
  items: CardTransaction[];
  fetchedAt: number | null;
  partial: boolean;
}

/** snapshot 的 `cashLinks[cashId]`：這列現金綁到哪個來源。只有本機後端會回 */
export interface CashLinkInfo {
  source: CashSource;
  key: string;
  label: string;
  state: 'pending' | 'unknown' | 'active';
  /** epoch 秒 */
  lastSyncedAt: number | null;
  lastAppliedAmount: number | null;
}

/**
 * 集保 e 存摺的連線狀態（`GET /api/tdcc/status`）。只有布林、時間與錯誤碼 ——
 * 身分證字號、deviceId、token 都不會出現在任何回應裡。
 */
export interface TdccStatus {
  status: 'unconfigured' | 'awaiting_otp' | 'healthy' | 'needs_action' | 'broken';
  configured: boolean;
  hasSession: boolean;
  secretStoreAvailable: boolean;
  cryptoAvailable: boolean;
  awaitingOtp: boolean;
  otpChannel: 'email' | 'sms' | null;
  /** epoch 秒 */
  otpExpiresAt: number | null;
  /** epoch 秒；null = 現在就可以重寄 */
  otpResendAvailableAt: number | null;
  /** epoch 秒；登入當下抓回來、還新鮮的餘額與庫存快照（10 分鐘內同步／對帳都用它） */
  snapshotAt?: number | null;
  lastSyncAt: number | null;
  lastErrorCode: string | null;
  lastError: string | null;
  lastErrorAt: number | null;
}

export type TdccReconcileStatus = 'match' | 'diff' | 'tdcc-only' | 'local-only' | 'untagged' | 'unmapped-broker';

/** `GET /api/tdcc/reconcile`：集保各券商庫存 vs 本地 lot，只比股數、只讀 */
export interface TdccReconcileRow {
  brokerNo: string;
  brokerName: string;
  /** 對應到的 mywallet 券商代碼；空 = 還沒對應 */
  broker: string;
  symbol: string;
  name: string;
  securityType: 'stock' | 'etf' | 'fund';
  tdccShares: number | null;
  localShares: number | null;
  untaggedShares: number;
  /** 近三天有這檔的交易：差異可能是 T+2 在途，只註記不判錯 */
  recentTrade: boolean;
  status: TdccReconcileStatus;
}

export interface TdccReconcile {
  ok: boolean;
  rows: TdccReconcileRow[];
  counts: Partial<Record<TdccReconcileStatus, number>>;
  brokers: { brokerNo: string; brokerName: string; broker: string; brokerLabel: string; suggested: string }[];
  brokerOptions: { code: string; label: string }[];
}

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
    /**
     * 帳號是身分證字號、慣例憑證路徑裡也有一份，**後端只給遮罩後的值**
     * （`A1******89`）。表單留空就沿用已存的值，不需要原值。
     */
    fubon: {
      hasCredentials: boolean;
      accountIdMasked: string;
      certPathMasked: string;
      resolvedCertPathMasked: string;
      autoLogin: boolean;
    };
    sinopac: {
      hasCredentials: boolean;
      apiKeyMasked: string;
      autoLogin: boolean;
    };
  };
  /** 雲端推送的狀態。舊版後端沒有這個欄位 */
  cloud?: CloudStatus;
}

/**
 * 本機 agent 往雲端推送的狀況。
 *
 * 推送失敗**不會**跳錯誤、也不影響任何本機功能，但必須查得到 —— 否則
 * token 打錯之類的問題會安靜地持續好幾週，直到你人在外面才發現，
 * 而那時你既看不到原因也修不了。
 */
export interface CloudStatus {
  enabled: boolean;
  baseUrl: string;
  /** epoch 秒。從沒成功過就是 null */
  lastPushAt: number | null;
  lastPullAt?: number | null;
  lastError: string;
  /** 連續失敗超過 30 分鐘。真的亮起來才值得打擾使用者 */
  alert: boolean;
  /** 這台電腦的本機後端需要雲端至少是第幾版 schema */
  requiredSchema?: number;
  /** 雲端回報的版本。**null = 還沒問到，或雲端是不會回報版本的舊映像** */
  cloudSchema?: number | null;
  /** 只有落後時才有值 */
  schemaDrift?: SchemaDrift | null;
}

/** 單筆收支的方向。舊資料沒有這個欄位，當成支出。 */
export type ExpenseKind = 'expense' | 'income';

/** 單筆收支流水帳；不連動任何資產或負債。金額永遠是正數，方向看 `kind`。 */
export interface Expense {
  id: string;
  ts: number;
  date: string;
  title: string;
  category: string;
  merchant: string;
  currency: string;
  amount: number;
  note: string;
  /** 缺省是支出。`income` 是單筆收入（例如賣掉物品） */
  kind?: ExpenseKind;
}

export interface ExpenseCurrencySummary {
  currency: string;
  amount: number;
  count: number;
}

export interface ExpensesResponse {
  expenses: Expense[];
  categories: string[];
  summary: {
    count: number;
    byCurrency: ExpenseCurrencySummary[];
    largestByCurrency: { currency: string; expense: Expense }[];
    byCategory: {
      category: string;
      byCurrency: ExpenseCurrencySummary[];
    }[];
  };
}

export interface RecurringIncome {
  id: string;
  ts: number;
  name: string;
  category: string;
  currency: string;
  expectedAmount: number;
  dayOfMonth: number;
  startMonth: string;
  endMonth: string;
  active: boolean;
  note: string;
}

export type IncomeOccurrenceStatus = 'received' | 'skipped';

export interface IncomeOccurrence {
  id: string;
  ts: number;
  recurringIncomeId: string;
  period: string;
  status: IncomeOccurrenceStatus;
  receivedDate: string;
  amount: number;
  sourceName: string;
  category: string;
  currency: string;
  note: string;
}

export interface IncomeDueItem {
  recurringIncomeId: string;
  period: string;
  dueDate: string;
  state: 'upcoming' | 'due' | 'overdue';
}

export interface IncomeCurrencySummary {
  currency: string;
  amount: number;
  count: number;
}

export interface IncomesResponse {
  rules: RecurringIncome[];
  occurrences: IncomeOccurrence[];
  due: IncomeDueItem[];
  categories: string[];
  summary: {
    receivedCount: number;
    skippedCount: number;
    byCurrency: IncomeCurrencySummary[];
    byMonth: { month: string; byCurrency: IncomeCurrencySummary[] }[];
  };
}

export interface RecurringExpense {
  id: string;
  ts: number;
  name: string;
  category: string;
  merchant: string;
  currency: string;
  expectedAmount: number;
  dayOfMonth: number;
  startMonth: string;
  endMonth: string;
  active: boolean;
  note: string;
}

export type ExpenseOccurrenceStatus = 'paid' | 'skipped';

export interface ExpenseOccurrence {
  id: string;
  ts: number;
  recurringExpenseId: string;
  period: string;
  status: ExpenseOccurrenceStatus;
  paidDate: string;
  amount: number;
  itemName: string;
  category: string;
  merchant: string;
  currency: string;
  note: string;
}

export interface RecurringExpenseDueItem {
  recurringExpenseId: string;
  period: string;
  dueDate: string;
  state: 'upcoming' | 'due' | 'overdue';
}

export interface RecurringExpensesResponse {
  rules: RecurringExpense[];
  occurrences: ExpenseOccurrence[];
  due: RecurringExpenseDueItem[];
  categories: string[];
}

export type TradeSide = 'buy' | 'sell';

/** 已領股息流水帳：實領入現金並累加 stock.dividends */
export interface Dividend {
  id: string;
  ts: number;
  date: string;
  stockId: string;
  symbol: string;
  name: string;
  cashId: string;
  cashInstitution: string;
  amount: number;
  note: string;
}

export interface DividendsResponse {
  dividends: Dividend[];
  summary: { count: number; totalAmount: number };
}

/** 待領股息：尚未入帳，領取時再選台幣帳戶 */
export interface DividendReward {
  id: string;
  ts: number;
  stockId: string;
  symbol: string;
  name: string;
  amount: number;
  note: string;
}

export interface DividendRewardsResponse {
  rewards: DividendReward[];
  summary: { count: number; totalAmount: number };
}

/**
 * 一筆已記錄的交易。寫下去就不再改 —— 要修正是刪掉重記。
 *
 * `costBasis` / `realized` 只有賣出才有值，而且是**記錄當下**那批的成本，
 * 之後就算持股被同步改掉也不會回頭變動。
 */
export interface Trade {
  id: string;
  ts: number;
  /** 交易日 YYYY-MM-DD，不是記錄時間 */
  date: string;
  side: TradeSide;
  symbol: string;
  name: string;
  shares: number;
  /** 每股成交價，不含手續費 */
  price: number;
  amount: number;
  fee: number;
  tax: number;
  /** 買進 = 實付、賣出 = 實收 */
  net: number;
  broker: string;
  note: string;
  stockId: string;
  lotId: string;
  /** 記帳時有連動的台幣現金帳戶；空字串 = 當下沒調現金 */
  cashId?: string;
  /** 定期定額買進 */
  dca?: boolean;
  costBasis: number | null;
  realized: number | null;
}

export interface TradeSummary {
  count: number;
  buys: number;
  sells: number;
  buyAmount: number;
  sellAmount: number;
  feeTotal: number;
  taxTotal: number;
  /** 已扣賣出費稅，但不含當初買進的手續費（成本基礎是純成交價） */
  realized: number;
  realizedYtd: number;
  /** 有 costBasis 的賣出成本合計（股數 × 成本價） */
  realizedCost?: number;
  /** 累計已實現報酬率 %；無成本資料時為 null */
  realizedPct?: number | null;
  realizedYtdCost?: number;
  realizedYtdPct?: number | null;
  year: string;
}

export interface TradesResponse {
  trades: Trade[];
  summary: TradeSummary;
}

/** 永豐 SDK 回報的已成交資料；費稅與已實現損益未提供，不混入手動記帳統計。 */
export interface BrokerDeal {
  id: string;
  broker: 'sinopac';
  date: string;
  ts: number;
  side: TradeSide;
  symbol: string;
  shares: number;
  price: number;
  orderLot: 'Common' | 'Odd' | 'IntradayOdd' | 'Fixing';
}

export interface BrokerDealsResponse {
  deals: BrokerDeal[];
}

/** 表單即時試算的結果。不寫入任何東西。 */
/** `POST /api/holdings/preview`：持股視窗的試算（原幣）。美股、英股的成本含買進手續費 */
export interface HoldingPreview {
  market: string;
  currency: string;
  /** 美股是不是 ETF（手續費不同）；查不到類型是 null，以個股估 */
  isEtf: boolean | null;
  /** 手續費說明（「0.15%」「ETF 每筆 US$3」）；台股、加密貨幣是 null */
  feeNote: string | null;
  shares: number;
  amount: number;
  fee: number;
  total: number;
  /** 含手續費的均價 */
  avgCost: number;
}

/**
 * 一家券商的手續費率（後端 `fees.py` 的 profile）。費率是小數（0.0008 = 0.08%），
 * 折扣是乘數（0.28 = 2.8 折）。
 */
export interface FeeProfile {
  twDiscount: number;
  /** 台股每筆最低手續費（台幣） */
  twMinFee: number;
  usRate: number;
  /** 美股 ETF 每筆均一價（USD）；null = ETF 也照費率 */
  usEtfFee: number | null;
  usMinFee: number;
  ukRate: number;
  ukMinFee: number;
  /** 台股定期定額每筆扣款的固定手續費（台幣）；null = 照一般台股費率 */
  twDcaFee?: number | null;
  /** 美股定期定額費率（無最低收費）；null = 照一般美股費率 */
  usDcaRate?: number | null;
  /** 美股定期定額每筆固定手續費（USD），有填就優先；null = 看 usDcaRate */
  usDcaFee?: number | null;
}

/** 設定頁上可以各自設定費率的券商（順序 = 畫面順序），其他券商用 default */
export type FeeBroker = 'cathay' | 'sinopac' | 'fubon';

/** snapshot 的 `fees`：各券商費率表。`discount` / `minFee` 是舊欄位（default 的台股） */
export interface FeeTable {
  discount: number;
  minFee: number;
  /** 舊後端／舊雲端沒有這兩欄 */
  default?: FeeProfile;
  brokers?: Partial<Record<FeeBroker, FeeProfile>>;
}

export interface TradePreview {
  side: TradeSide;
  symbol: string;
  shares: number;
  price: number;
  amount: number;
  fee: number;
  tax: number;
  net: number;
  isEtf: boolean;
  /** 手續費佔成交金額的百分比。小額會被最低收費吃掉 */
  feeRate: number;
  /** 照哪一家券商的費率算的（空字串 = 預設費率）；舊後端沒有 */
  feeBroker?: string;
  /** 這筆是不是照定期定額費率算的 */
  dca?: boolean;
  costBasis: number | null;
  realized: number | null;
  realizedPct: number | null;
  /** 選定批次目前的股數，賣出時才有；跨批時為 null */
  lotShares: number | null;
  /** 跨批賣出時各批明細（試算用） */
  lots?: { lotId: string; shares: number; lotShares: number; costBasis: number }[];
  warning: string;
}

/** 記錄成功後夾在 snapshot 上的結果。跨批時 `trades` 有多列。 */
export interface TradeResult {
  trade: Trade;
  /** 跨批賣出時每一批各一列流水；單批可省略 */
  trades?: Trade[];
  /** 那批被賣光了（跨批時任一批賣光） */
  lotClosed: boolean;
  /** 整檔清空，股票一起移除了 */
  stockRemoved: boolean;
  /** 整檔移除時一併消失的累計已領股利 */
  lostDividends: number;
  /** 現金變動：賣出為正（入帳）、買進為負（扣款）；0 = 沒選現金帳戶 */
  cashDelta?: number;
}

/** 一筆換匯或同幣轉帳。 */
export interface FxTransfer {
  id: string;
  ts: number;
  date: string;
  fromCashId: string;
  toCashId: string;
  fromInstitution: string;
  toInstitution: string;
  fromCurrency: string;
  toCurrency: string;
  fromAmount: number;
  toAmount: number;
  /** toAmount / fromAmount */
  rate: number;
  isFx: boolean;
  note: string;
}

export interface FxTransfersResponse {
  transfers: FxTransfer[];
  summary: { count: number; fxCount: number; transferCount: number };
}

export interface FxPreview {
  date: string;
  fromCashId: string;
  toCashId: string;
  fromCurrency: string;
  toCurrency: string;
  fromAmount: number;
  toAmount: number;
  rate: number;
  isFx: boolean;
  fromBalance: number;
  toBalance: number;
  warning: string;
  note: string;
}

/** GET/PUT /api/profile：使用者自己取的顯示名稱與頭貼（160px JPEG data URL） */
export interface Profile {
  displayName: string;
  avatar: string;
  /** 從沒設定過是 null */
  updatedAt: string | null;
}

export type ProfilePatch = Partial<Pick<Profile, 'displayName' | 'avatar'>>;
