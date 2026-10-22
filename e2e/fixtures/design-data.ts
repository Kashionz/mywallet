/**
 * 設計稿（`design_handoff_workbench_refactor/README.md` 畫面 1–13；已移除，見 `git show 7b71ef0:design_handoff_workbench_refactor/README.md`）的資料集，
 * 整理成**後端真的會回傳的形狀**。
 *
 * 規則：
 * - 聚合欄位（totals / allocation / rebalance / summary / due…）一律用
 *   `backend-logic.ts` 移植的後端公式算出來，不手寫 —— 手寫的數字改一個就會
 *   跟另外五個對不上。
 * - 決定性：不用 `Math.random()`、不讀時鐘。「今天」固定是 {@link DESIGN_TODAY}，
 *   spec 要用 `page.clock.setFixedTime(DESIGN_NOW)` 對齊。
 * - 設計稿本身互相矛盾的地方以後端語意為準，取捨記在檔尾的註解。
 */
import type {
  CloudStatus,
  Connection,
  Dividend,
  DividendReward,
  Expense,
  ExpenseOccurrence,
  FxTransfer,
  HistoryPoint,
  IncomeOccurrence,
  ProviderStatus,
  RecurringExpense,
  RecurringIncome,
  Repayment,
  Snapshot,
  StatusResponse,
  Trade,
} from '../../src/types';
import type { ApiData } from './mock-api';
import {
  EXPENSE_DEFAULT_CATEGORIES,
  INCOME_DEFAULT_CATEGORIES,
  type Quote,
  type RawPortfolio,
  brokerSuggestions,
  compute,
  feeTable,
  dayNumber,
  dueStatus,
  filterExpenses,
  fromDayNumber,
  incomeDueItems,
  newestFirst,
  pyRound,
  recurringExpenseDueItems,
  sellCosts,
  sliceHistory,
  sortOccurrences,
  sortRules,
  summarizeExpenses,
  summarizeIncomes,
  summarizeTrades,
  taipeiTs,
} from './backend-logic';

/** 設計稿的「今天」。 */
export const DESIGN_TODAY = '2026-09-22';
/** 給 `page.clock.setFixedTime()`：台北中午，台股盤中。 */
export const DESIGN_NOW = '2026-09-22T12:00:00+08:00';
export const DESIGN_TIMEZONE = 'Asia/Taipei';

const FEE_DISCOUNT = 0.28; // 2.8 折（config.ini `[fees] discount`，0.1–1.0）
const MIN_FEE = 20;

// ──────────────────────────────────────────────────────────────────────────
// id：後端是 `{prefix}-{uuid4().hex[:8]}`。這裡用 FNV-1a 讓它固定。
// ──────────────────────────────────────────────────────────────────────────

function fakeId(prefix: string, seed: string): string {
  let h = 0x811c9dc5;
  for (const ch of `${prefix}:${seed}`) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${prefix}-${h.toString(16).padStart(8, '0')}`;
}

/** 決定性的 [0, 1) 雜訊（不是 Math.random —— 同一個輸入永遠同一個輸出）。 */
function hash01(n: number): number {
  const x = Math.sin(n * 12.9898 + 78.233) * 43_758.5453;
  return x - Math.floor(x);
}

// ──────────────────────────────────────────────────────────────────────────
// 現金帳戶
// ──────────────────────────────────────────────────────────────────────────

const CASH = {
  taishin: fakeId('cash', 'taishin-0021'),
  cathay: fakeId('cash', 'cathay-8814'),
  sinopac: fakeId('cash', 'sinopac-3302'),
  wallet: fakeId('cash', 'wallet'),
} as const;

// ──────────────────────────────────────────────────────────────────────────
// 持股
// ──────────────────────────────────────────────────────────────────────────

const STOCK = Object.fromEntries(
  ['2330', '2603', '0050', '2882', '2454', '2412', '3008'].map((s) => [s, fakeId('stk', s)]),
) as Record<'2330' | '2603' | '0050' | '2882' | '2454' | '2412' | '3008', string>;

const LOT = {
  tsmcOld: fakeId('lot', '2330-legacy'),
  tsmcNew: fakeId('lot', '2330-2026-09-18'),
  evergreen: fakeId('lot', '2603-main'),
  evergreenSold: fakeId('lot', '2603-2021'), // 09/12 賣光、已從持倉移除的那一批
  etf: fakeId('lot', '0050-2026-09-05'),
  cathayFin: fakeId('lot', '2882-2026-08-20'),
  mediatek: fakeId('lot', '2454-2026-08-11'),
  cht: fakeId('lot', '2412-2026-08-28'),
  largan: fakeId('lot', '3008-2026-07-30'),
} as const;

const NAMES: Record<keyof typeof STOCK, string> = {
  '2330': '台積電',
  '2603': '長榮',
  '0050': '元大台灣50',
  '2882': '國泰金',
  '2454': '聯發科',
  '2412': '中華電',
  '3008': '大立光',
};

const portfolioData: RawPortfolio = {
  version: 1,
  stocks: [
    {
      id: STOCK['2330'],
      symbol: '2330',
      name: '台積電',
      market: 'TSE',
      dividends: 0,
      lots: [
        // 同步功能上線前手動建的批次，沒標券商 —— 同步時會被保護不動
        { id: LOT.tsmcOld, shares: 400, cost: 1062.5, broker: '', note: '早期手動建檔' },
        { id: LOT.tsmcNew, shares: 100, cost: 1150, broker: 'sinopac', note: '' },
      ],
    },
    {
      id: STOCK['2603'],
      symbol: '2603',
      name: '長榮',
      market: 'TSE',
      dividends: 0,
      lots: [{ id: LOT.evergreen, shares: 1000, cost: 236, broker: 'sinopac', note: '' }],
    },
    {
      id: STOCK['0050'],
      symbol: '0050',
      name: '元大台灣50',
      market: 'TSE',
      dividends: 2400,
      lots: [{ id: LOT.etf, shares: 800, cost: 188, broker: 'sinopac', note: '' }],
    },
    {
      id: STOCK['2882'],
      symbol: '2882',
      name: '國泰金',
      market: 'TSE',
      dividends: 2600,
      lots: [{ id: LOT.cathayFin, shares: 2000, cost: 65, broker: 'cathay', note: '國泰證券，手動維護' }],
    },
    {
      id: STOCK['2454'],
      symbol: '2454',
      name: '聯發科',
      market: 'TSE',
      dividends: 0,
      lots: [{ id: LOT.mediatek, shares: 100, cost: 1420, broker: 'sinopac', note: '' }],
    },
    {
      id: STOCK['2412'],
      symbol: '2412',
      name: '中華電',
      market: 'TSE',
      dividends: 0,
      lots: [{ id: LOT.cht, shares: 1000, cost: 124, broker: 'sinopac', note: '' }],
    },
    {
      id: STOCK['3008'],
      symbol: '3008',
      name: '大立光',
      market: 'TSE',
      dividends: 0,
      lots: [{ id: LOT.largan, shares: 20, cost: 2500, broker: 'sinopac', note: '' }],
    },
  ],
  cash: [
    { id: CASH.taishin, institution: '台新銀行', currency: 'TWD', amount: 268_400, note: '活存 0021' },
    { id: CASH.cathay, institution: '國泰世華', currency: 'TWD', amount: 142_000, note: '活存 8814' },
    { id: CASH.sinopac, institution: '永豐證券', currency: 'TWD', amount: 58_600, note: '交割戶 3302' },
    { id: CASH.wallet, institution: '現金', currency: 'TWD', amount: 31_000, note: '手邊現金' },
  ],
  liabilities: [
    {
      id: fakeId('lia', 'card'),
      kind: 'card',
      institution: '信用卡',
      currency: 'TWD',
      balance: 28_457,
      rate: 0,
      monthlyPayment: 0,
      termMonths: 0,
      dueDay: 5,
      cashId: CASH.taishin,
      dueAckDate: '',
      note: '每月 25 日結帳',
    },
    {
      id: fakeId('lia', 'student-loan'),
      kind: 'loan',
      institution: '學貸',
      currency: 'TWD',
      balance: 10_500,
      rate: 1.775,
      monthlyPayment: 1_500,
      // 剩餘期數：共 29 期、已繳 22 期（設計稿「7 / 29 期」）
      termMonths: 7,
      dueDay: 10,
      cashId: CASH.taishin,
      dueAckDate: '',
      note: '就學貸款，共 29 期',
    },
  ],
  targets: { stock: 70, cash: 30 },
};

const CARD_ID = portfolioData.liabilities[0]!.id;
const LOAN_ID = portfolioData.liabilities[1]!.id;

/** 永豐 snapshots 的報價（sinopac_client.quotes + hub 補的 source/sourceLabel）。 */
function quote(
  symbol: keyof typeof STOCK,
  price: number,
  change: number,
  open: number,
  high: number,
  low: number,
): Quote {
  const previousClose = pyRound(price - change, 4);
  return {
    symbol,
    name: NAMES[symbol],
    price,
    previousClose,
    change,
    changePercent: pyRound((change / previousClose) * 100, 2),
    openPrice: open,
    highPrice: high,
    lowPrice: low,
    isClose: null,
    date: DESIGN_TODAY,
    source: 'sinopac',
    sourceLabel: '永豐金',
  };
}

const QUOTES: Record<string, Quote> = {
  '2330': quote('2330', 1180, 8, 1175, 1185, 1170),
  '2603': quote('2603', 205, 2.5, 203, 206.5, 202),
  '0050': quote('0050', 198, 1.2, 197.2, 198.45, 196.9),
  '2882': quote('2882', 68.5, -0.3, 68.8, 69, 68.3),
  '2454': quote('2454', 1310, -13, 1320, 1325, 1305),
  '2412': quote('2412', 128, 0.2, 127.8, 128.5, 127.5),
  '3008': quote('3008', 2310, -9, 2320, 2330, 2300),
};

/** rter.info 線上匯率（對台幣），online 來源時會多抓幾個幣別。 */
const FX_RATES: Record<string, number> = {
  TWD: 1,
  USD: 30.615,
  JPY: 0.20837,
  EUR: 35.7182,
  CNY: 4.29601,
  HKD: 3.93118,
  GBP: 41.0236,
  AUD: 20.1847,
};

// ──────────────────────────────────────────────────────────────────────────
// 負債：學貸攤還表（本息平均攤還，1.775%，每月 10 日 1,500）
// ──────────────────────────────────────────────────────────────────────────

interface LoanPayment {
  date: string;
  before: number;
  interest: number;
  principal: number;
  after: number;
}

const LOAN_DISBURSED = '2024-11-15';
const loanSchedule: LoanPayment[] = (() => {
  const r = 0.01775 / 12;
  // 第 1 期 2024-12-10 … 第 22 期 2026-09-10；從最後一期（繳完剩 10,500）往回推
  const dates: string[] = [];
  for (let i = 0; i < 22; i++) {
    const y = 2024 + Math.floor((11 + i) / 12);
    const m = ((11 + i) % 12) + 1;
    dates.push(`${y}-${String(m).padStart(2, '0')}-10`);
  }
  const out: LoanPayment[] = [];
  let after = 10_500;
  for (const date of [...dates].reverse()) {
    let before = (after + 1500) / (1 + r);
    let interest = pyRound(before * r);
    before = after + 1500 - interest;
    interest = pyRound(before * r);
    before = after + 1500 - interest;
    out.unshift({ date, before, interest, principal: 1500 - interest, after });
    after = before;
  }
  return out;
})();

function loanBalance(date: string): number {
  if (date < LOAN_DISBURSED) return 0;
  let balance = loanSchedule[0]!.before;
  for (const p of loanSchedule) {
    if (p.date <= date) balance = p.after;
  }
  return balance;
}

/**
 * 信用卡：每月 25 日結帳時使用者手動更新餘額，5 日繳款。2026-07 起有還款紀錄。
 * 2026-08 帳單只繳了 5,000，所以現在掛著 28,457。
 */
const CARD_STATEMENTS: Record<string, number> = {
  '2026-07': 22_840,
  '2026-08': 33_457,
};
const CARD_PAYMENTS: Record<string, number> = { '2026-09': 5_000 }; // 其餘月份全額繳清

function cardStatement(period: string): number {
  if (period in CARD_STATEMENTS) return CARD_STATEMENTS[period]!;
  return 12_000 + Math.round(hash01(dayNumber(`${period}-25`)) * 14_000);
}

function cardBalance(date: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const period = date.slice(0, 7);
  const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  if (d >= 25) {
    // 當月結帳；上期若沒繳清要一起帶著
    const carried = cardStatement(prev) - (CARD_PAYMENTS[period] ?? cardStatement(prev));
    return carried + cardStatement(period);
  }
  if (d < 5) return cardStatement(prev);
  return cardStatement(prev) - (CARD_PAYMENTS[period] ?? cardStatement(prev));
}

const liabilitiesAt = (date: string): number => loanBalance(date) + cardBalance(date);

// ──────────────────────────────────────────────────────────────────────────
// 流水帳
// ──────────────────────────────────────────────────────────────────────────

const trades: Trade[] = (() => {
  interface Row {
    date: string;
    side: 'buy' | 'sell';
    symbol: keyof typeof STOCK;
    shares: number;
    price: number;
    fee: number;
    tax?: number;
    broker: string;
    lotId: string;
    cashId: string;
    costBasis?: number;
  }
  // 手續費是使用者照券商對帳單填的原價（折讓月退），不是用 2.8 折自動試算
  const rows: Row[] = [
    { date: '2026-09-18', side: 'buy', symbol: '2330', shares: 100, price: 1150, fee: 164, broker: 'sinopac', lotId: LOT.tsmcNew, cashId: CASH.sinopac },
    { date: '2026-09-12', side: 'sell', symbol: '2603', shares: 500, price: 198, fee: 141, tax: 297, broker: 'sinopac', lotId: LOT.evergreenSold, cashId: CASH.sinopac, costBasis: 180.284 },
    { date: '2026-09-05', side: 'buy', symbol: '0050', shares: 800, price: 188, fee: 214, broker: 'sinopac', lotId: LOT.etf, cashId: CASH.sinopac },
    { date: '2026-08-28', side: 'buy', symbol: '2412', shares: 1000, price: 124, fee: 177, broker: 'sinopac', lotId: LOT.cht, cashId: CASH.sinopac },
    { date: '2026-08-20', side: 'buy', symbol: '2882', shares: 2000, price: 65, fee: 185, broker: 'cathay', lotId: LOT.cathayFin, cashId: CASH.cathay },
    { date: '2026-08-11', side: 'buy', symbol: '2454', shares: 100, price: 1420, fee: 202, broker: 'sinopac', lotId: LOT.mediatek, cashId: CASH.sinopac },
    { date: '2026-07-30', side: 'buy', symbol: '3008', shares: 20, price: 2500, fee: 71, broker: 'sinopac', lotId: LOT.largan, cashId: CASH.sinopac },
  ];
  return newestFirst(
    rows.map((r) => {
      const amount = pyRound(r.shares * r.price, 2);
      const tax = r.side === 'buy' ? 0 : (r.tax ?? 0);
      const net = r.side === 'buy' ? pyRound(amount + r.fee, 2) : pyRound(amount - r.fee - tax, 2);
      const trade: Trade = {
        id: fakeId('trd', `${r.date}-${r.symbol}`),
        ts: taipeiTs(r.date, '14:12'),
        date: r.date,
        side: r.side,
        symbol: r.symbol,
        name: NAMES[r.symbol],
        shares: r.shares,
        price: r.price,
        amount,
        fee: r.fee,
        tax,
        net,
        broker: r.broker,
        note: '',
        stockId: STOCK[r.symbol],
        lotId: r.lotId,
        cashId: r.cashId,
        costBasis: r.costBasis ?? null,
        realized: r.costBasis === undefined ? null : pyRound(net - r.shares * r.costBasis, 2),
      };
      return trade;
    }),
  );
})();

const dividends: Dividend[] = newestFirst([
  {
    id: fakeId('div', '2882-2026'),
    ts: taipeiTs('2026-08-05', '09:30'),
    date: '2026-08-05',
    stockId: STOCK['2882'],
    symbol: '2882',
    name: '國泰金',
    cashId: CASH.cathay,
    cashInstitution: '國泰世華',
    amount: 2600,
    note: '現金股利 每股 1.30 × 2,000 股',
  },
  {
    id: fakeId('div', '0050-2026H1'),
    ts: taipeiTs('2026-07-18', '10:05'),
    date: '2026-07-18',
    stockId: STOCK['0050'],
    symbol: '0050',
    name: '元大台灣50',
    cashId: CASH.sinopac,
    cashInstitution: '永豐證券',
    amount: 2400,
    note: '現金股利 每股 3.00 × 800 股',
  },
]);

const rewards: DividendReward[] = [
  {
    id: fakeId('dvr', '2330-2026Q2'),
    ts: taipeiTs('2026-09-17', '20:15'),
    stockId: STOCK['2330'],
    symbol: '2330',
    name: '台積電',
    amount: 3500,
    note: '現金股利 每股 7.00 × 500 股，預計 2026-09-25 發放',
  },
  {
    id: fakeId('dvr', '2412-2026'),
    ts: taipeiTs('2026-09-10', '21:40'),
    stockId: STOCK['2412'],
    symbol: '2412',
    name: '中華電',
    amount: 4000,
    note: '現金股利 每股 4.00 × 1,000 股，預計 2026-10-12 發放',
  },
].sort((a, b) => b.ts - a.ts);

const repayments: Repayment[] = (() => {
  const loan = (date: string): Repayment => {
    const p = loanSchedule.find((row) => row.date === date)!;
    return {
      id: fakeId('rep', `loan-${date}`),
      ts: taipeiTs(date, '09:10'),
      date,
      liabilityId: LOAN_ID,
      liabilityName: '學貸',
      cashId: CASH.taishin,
      cashInstitution: '台新銀行',
      currency: 'TWD',
      amount: 1500,
      interest: p.interest,
      principal: p.principal,
      note: '',
    };
  };
  const card = (date: string, amount: number): Repayment => ({
    id: fakeId('rep', `card-${date}`),
    ts: taipeiTs(date, '08:45'),
    date,
    liabilityId: CARD_ID,
    liabilityName: '信用卡',
    cashId: CASH.taishin,
    cashInstitution: '台新銀行',
    currency: 'TWD',
    amount,
    interest: 0,
    principal: amount,
    note: amount < 10_000 ? '本期先繳部分' : '',
  });
  return newestFirst([
    loan('2026-09-10'),
    card('2026-09-05', 5_000),
    loan('2026-08-10'),
    card('2026-08-05', 22_840),
    loan('2026-07-10'),
  ]);
})();

const fxTransfers: FxTransfer[] = newestFirst([
  {
    id: fakeId('fx', '2026-09-03'),
    ts: taipeiTs('2026-09-03', '08:55'),
    date: '2026-09-03',
    fromCashId: CASH.taishin,
    toCashId: CASH.sinopac,
    fromInstitution: '台新銀行',
    toInstitution: '永豐證券',
    fromCurrency: 'TWD',
    toCurrency: 'TWD',
    fromAmount: 50_000,
    toAmount: 50_000,
    rate: 1,
    isFx: false,
    note: '補交割款',
  },
  {
    id: fakeId('fx', '2026-08-26'),
    ts: taipeiTs('2026-08-26', '18:20'),
    date: '2026-08-26',
    fromCashId: CASH.cathay,
    toCashId: CASH.wallet,
    fromInstitution: '國泰世華',
    toInstitution: '現金',
    fromCurrency: 'TWD',
    toCurrency: 'TWD',
    fromAmount: 5_000,
    toAmount: 5_000,
    rate: 1,
    isFx: false,
    note: 'ATM 提款',
  },
]);

/** 使用者自訂過的消費分類（expense_categories.json）。 */
const EXPENSE_CATEGORIES = ['餐飲', '交通', '訂閱', '生活', '居住', '其他'];

/**
 * 單筆消費。房租／Netflix／健身房是固定支出，走 recurring occurrence，
 * **不在這裡**重複記一筆（收支流水頁會把兩邊合併顯示，重複就會算兩次）。
 * 付款帳戶沒有專屬欄位，使用者記在備註。
 *
 * 9 月的流水設計稿寫「24 筆」但只列了最新 16 列。其餘 8 列是 9/1–9/5 的：
 * 9/5 信用卡還款（在還款紀錄）＋ 下面 9/1–9/4 的 7 筆。這樣 9 月支出合計
 * 41,280、六個分類金額、淨流入 +20,220、相較 8 月 −3,140 都對得上設計稿 ——
 * 檔尾的 `checkCashflow()` 會驗。
 */
const expenses: Expense[] = (() => {
  const rows: [string, string, string, string, number, string, string][] = [
    // date, title, merchant, category, amount, account(note), time
    ['2026-09-21', '午餐', '自助餐', '餐飲', 180, '台新 0021', '12:35'],
    ['2026-09-21', '捷運', '台北捷運', '交通', 48, '悠遊卡', '08:40'],
    ['2026-09-20', '全聯', '全聯福利中心', '生活', 1240, '信用卡', '19:05'],
    ['2026-09-19', '咖啡', '巷口咖啡', '餐飲', 120, '現金', '10:15'],
    ['2026-09-17', '中油', '中油', '交通', 1100, '信用卡', '18:20'],
    ['2026-09-16', '晚餐', '火鍋', '餐飲', 820, '信用卡', '20:45'],
    ['2026-09-14', 'Uber', 'Uber', '交通', 232, '信用卡', '23:10'],
    ['2026-09-13', '藥局', '社區藥局', '其他', 460, '現金', '16:30'],
    ['2026-09-12', '家樂福', '家樂福', '生活', 2180, '信用卡', '15:50'],
    ['2026-09-11', '早餐', '早餐店', '餐飲', 75, '現金', '07:50'],
    // 設計稿這列標「居住」，但分類卡的居住 18,000 只放得下房租 —— 改記生活
    ['2026-09-10', '電費', '台電', '生活', 1450, '台新 0021', '09:00'],
    // 9 月流水 24 筆裡沒列出來的那幾筆
    ['2026-09-04', '聚餐', '居酒屋', '餐飲', 3280, '信用卡', '20:10'],
    ['2026-09-03', '機車保養', '機車行', '交通', 1900, '現金', '11:20'],
    ['2026-09-03', '日用品', '屈臣氏', '生活', 651, '信用卡', '18:30'],
    ['2026-09-02', '早午餐', '早午餐店', '餐飲', 1625, '信用卡', '11:00'],
    ['2026-09-02', '軟體訂閱', 'App Store', '訂閱', 1510, '信用卡', '09:00'],
    ['2026-09-01', '好市多', '好市多', '生活', 2980, '信用卡', '15:40'],
    ['2026-09-01', '生日禮物', '百貨公司', '其他', 2140, '信用卡', '19:20'],
    // 8 月：含固定支出合計 44,420，比 9 月多 3,140（設計稿「相較 8 月 −3,140」）
    ['2026-08-30', '晚餐', '燒肉', '餐飲', 1680, '信用卡', '21:00'],
    ['2026-08-27', '全聯', '全聯福利中心', '生活', 1520, '信用卡', '18:40'],
    ['2026-08-24', '中油', '中油', '交通', 1050, '信用卡', '08:05'],
    ['2026-08-23', '露營用品', '迪卡儂', '生活', 4280, '信用卡', '16:15'],
    ['2026-08-21', '午餐', '便當', '餐飲', 110, '現金', '12:20'],
    ['2026-08-19', '電影', '影城', '其他', 640, '信用卡', '19:30'],
    ['2026-08-17', '聚餐', '熱炒', '餐飲', 3150, '信用卡', '20:30'],
    ['2026-08-16', '家樂福', '家樂福', '生活', 2460, '信用卡', '14:10'],
    ['2026-08-14', '機票訂金', '旅行社', '其他', 5000, '台新 0021', '13:05'],
    ['2026-08-13', '高鐵', '台灣高鐵', '交通', 1490, '信用卡', '07:15'],
    ['2026-08-11', '咖啡', '巷口咖啡', '餐飲', 135, '現金', '10:40'],
    ['2026-08-09', '電費', '台電', '生活', 1380, '台新 0021', '09:00'],
    ['2026-08-08', '父親節禮物', '百貨公司', '其他', 1656, '信用卡', '18:45'],
    ['2026-08-03', '藥局', '社區藥局', '其他', 580, '現金', '17:25'],
  ];
  return filterExpenses(
    rows.map(([date, title, merchant, category, amount, note, time]) => ({
      id: fakeId('exp', `${date}-${title}-${time}`),
      ts: taipeiTs(date, time),
      date,
      title,
      category,
      merchant,
      currency: 'TWD',
      amount,
      note,
    })),
  );
})();

const incomeRule: RecurringIncome = {
  id: fakeId('rin', 'salary'),
  ts: taipeiTs('2026-07-01', '20:00'),
  name: '薪資',
  category: '薪資',
  currency: 'TWD',
  expectedAmount: 68_000,
  dayOfMonth: 5,
  startMonth: '2026-07',
  endMonth: '',
  active: true,
  note: '台新 0021 薪轉',
};

const incomeOccurrences: IncomeOccurrence[] = sortOccurrences(
  [
    ['2026-09', '2026-09-05'],
    ['2026-08', '2026-08-05'],
    ['2026-07', '2026-07-03'], // 7/5 是週日，提前到週五入帳
  ].map(([period, receivedDate]) => ({
    id: fakeId('inc', `salary-${period}`),
    ts: taipeiTs(receivedDate!, '09:30'),
    recurringIncomeId: incomeRule.id,
    period: period!,
    status: 'received' as const,
    receivedDate: receivedDate!,
    amount: 68_000,
    sourceName: incomeRule.name,
    category: incomeRule.category,
    currency: 'TWD',
    note: '',
  })),
);

const recurringRules: RecurringExpense[] = sortRules([
  {
    id: fakeId('rex', 'rent'),
    ts: taipeiTs('2026-07-01', '20:05'),
    name: '房租',
    category: '居住',
    merchant: '房東',
    currency: 'TWD',
    expectedAmount: 18_000,
    dayOfMonth: 1,
    startMonth: '2026-07',
    endMonth: '',
    active: true,
    note: '台新 0021 轉帳',
  },
  {
    id: fakeId('rex', 'netflix'),
    ts: taipeiTs('2026-07-01', '20:06'),
    name: 'Netflix',
    category: '訂閱',
    merchant: 'Netflix',
    currency: 'TWD',
    expectedAmount: 390,
    dayOfMonth: 20,
    startMonth: '2026-07',
    endMonth: '',
    active: true,
    note: '信用卡',
  },
  {
    // 9 月繳完後停用（archive 會把 endMonth 鎖在停用當月）
    id: fakeId('rex', 'gym'),
    ts: taipeiTs('2026-09-16', '21:00'),
    name: '健身房',
    category: '生活',
    merchant: '健身房',
    currency: 'TWD',
    expectedAmount: 899,
    dayOfMonth: 15,
    startMonth: '2026-07',
    endMonth: '2026-09',
    active: false,
    note: '信用卡，9 月後停用',
  },
]);

const recurringOccurrences: ExpenseOccurrence[] = sortOccurrences(
  (
    [
      ['房租', ['2026-07-01', '2026-08-01', '2026-09-18']], // 9 月晚繳
      ['Netflix', ['2026-07-20', '2026-08-20', '2026-09-20']],
      ['健身房', ['2026-07-15', '2026-08-15', '2026-09-15']],
    ] as const
  ).flatMap(([name, paidDates]) => {
    const rule = recurringRules.find((r) => r.name === name)!;
    return paidDates.map((paidDate) => ({
      id: fakeId('exo', `${name}-${paidDate}`),
      ts: taipeiTs(paidDate, '21:30'),
      recurringExpenseId: rule.id,
      period: paidDate.slice(0, 7),
      status: 'paid' as const,
      paidDate,
      amount: rule.expectedAmount,
      itemName: rule.name,
      category: rule.category,
      merchant: rule.merchant,
      currency: rule.currency,
      note: '',
    }));
  }),
);

// ──────────────────────────────────────────────────────────────────────────
// snapshot
// ──────────────────────────────────────────────────────────────────────────

const providerStatus = (
  provider: 'fubon' | 'sinopac',
  status: Omit<ProviderStatus, 'provider'>,
): ProviderStatus => ({
  // 後端的 fubon.status() 回 provider: "fubon"；types.ts 把這欄窄化成
  // AccountProvider（只有 sinopac），跟實際回傳不符 —— fixture 照後端。
  provider: provider as ProviderStatus['provider'],
  ...status,
});

/** `MarketDataHub.status()`，含前端型別沒宣告的 `relogins`。 */
const connection: Connection & { relogins: Record<string, number> } = {
  provider: 'auto',
  activeProvider: 'sinopac',
  providers: {
    fubon: providerStatus('fubon', {
      label: '富邦',
      sdk_installed: true,
      logged_in: false,
      message: '尚未登入',
      accounts: [],
    }),
    sinopac: providerStatus('sinopac', {
      label: '永豐金',
      sdk_installed: true,
      logged_in: true,
      message: '登入成功',
      accounts: ['9A95-0000123'],
    }),
  },
  logged_in: true,
  message: '永豐行情連線中（登入成功）',
  relogins: {},
};

const core = compute(portfolioData, QUOTES, FX_RATES, feeTable({ twDiscount: FEE_DISCOUNT, twMinFee: MIN_FEE }));

const snapshot: Snapshot = {
  ...core,
  // 待繳掛在 snapshot 層（runtime.snapshot → liability_logic.attach_due）
  liabilities: core.liabilities.map((row) => ({
    ...row,
    due: dueStatus(portfolioData.liabilities.find((l) => l.id === row.id)!, repayments, DESIGN_TODAY),
  })),
  fx: { rates: FX_RATES, source: 'online', updatedAt: taipeiTs(DESIGN_TODAY, '11:41') + 0.482 },
  fees: { discount: FEE_DISCOUNT, minFee: MIN_FEE },
  connection,
  // 設定 1800 秒；永豐的最短快取 15 秒，取大者。長間隔也讓測試期間不會自己重新輪詢
  refreshSeconds: 1800,
  capabilities: { brokerActions: true, edit: true, remoteSync: false },
  version: 1,
  // 7 日收盤（backend/price_history.py → runtime.snapshot 掛上來），README 的序列。
  // 最後一點 = 現價。
  sparklines: {
    '2330': [1040, 1062, 1055, 1090, 1120, 1148, 1180],
    '2603': [236, 228, 219, 210, 201, 200, 205],
    '0050': [188, 190, 189, 193, 195, 196, 198],
    '2882': [65, 66, 67.5, 68, 69, 69.2, 68.5],
    '2454': [1420, 1390, 1360, 1340, 1355, 1323, 1310],
    '2412': [124, 124.5, 125, 126, 127, 127.8, 128],
    '3008': [2500, 2460, 2420, 2380, 2350, 2328, 2310],
  },
};

/** `cloud_agent.status()`（雲端未啟用），含前端型別沒宣告的兩欄。 */
const agentStatus: CloudStatus & { lastJobAt: number | null; lastJobError: string } = {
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

const status: StatusResponse = {
  ...connection,
  settings: {
    refreshSeconds: 1800,
    fubon: {
      hasCredentials: false,
      accountIdMasked: '',
      certPathMasked: '',
      resolvedCertPathMasked: '',
      autoLogin: false,
    },
    sinopac: {
      hasCredentials: true,
      apiKeyMasked: 'Fk3P…q9Zw',
      autoLogin: true,
    },
  },
  cloud: agentStatus,
};

// ──────────────────────────────────────────────────────────────────────────
// 淨值歷史：2023-01-02 起每個交易日一筆
// ──────────────────────────────────────────────────────────────────────────

/** Fritsch–Carlson 單調三次插值：過每個節點、不會在節點之間衝過頭。 */
function pchip(knots: [string, number][]): (date: string) => number {
  const xs = knots.map(([d]) => dayNumber(d));
  const ys = knots.map(([, v]) => v);
  const n = xs.length;
  const h = xs.slice(1).map((x, i) => x - xs[i]!);
  const delta = h.map((hi, i) => (ys[i + 1]! - ys[i]!) / hi);
  const m = xs.map((_, i) => {
    if (i === 0) return delta[0]!;
    if (i === n - 1) return delta[n - 2]!;
    const d0 = delta[i - 1]!;
    const d1 = delta[i]!;
    if (d0 * d1 <= 0) return 0;
    const w1 = 2 * h[i]! + h[i - 1]!;
    const w2 = h[i]! + 2 * h[i - 1]!;
    return (w1 + w2) / (w1 / d0 + w2 / d1);
  });
  return (date: string) => {
    const x = dayNumber(date);
    if (x <= xs[0]!) return ys[0]!;
    if (x >= xs[n - 1]!) return ys[n - 1]!;
    let i = 0;
    while (x > xs[i + 1]!) i++;
    const t = (x - xs[i]!) / h[i]!;
    const t2 = t * t;
    const t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * ys[i]! +
      (t3 - 2 * t2 + t) * h[i]! * m[i]! +
      (-2 * t3 + 3 * t2) * ys[i + 1]! +
      (t3 - t2) * h[i]! * m[i + 1]!
    );
  };
}

const HISTORY_START = '2023-01-02';
/** 這幾天的淨值必須精準（30D / 90D / 1Y / 全部 的起點與今天），雜訊在這裡歸零。 */
const EXACT_DAYS = [HISTORY_START, '2025-09-22', '2026-06-24', '2026-08-24', DESIGN_TODAY];
/** 負債與淨資產是 2025-06 才加進 history.FIELDS 的，之前的每一天都沒有值。 */
const NET_WORTH_FIELDS_SINCE = '2025-06-01';

const netWorthTrend = pchip([
  // 「全部」：第一天還沒有淨值欄位，區間變化以總資產算 → 起點總資產 = 今天 − 676,643
  [HISTORY_START, snapshot.totals.total - 676_643 - liabilitiesAt(HISTORY_START)],
  ['2023-07-31', 1_262_000],
  ['2023-12-29', 1_318_000],
  ['2024-07-11', 1_452_000],
  ['2024-08-05', 1_371_000],
  ['2024-12-31', 1_465_000],
  ['2025-04-09', 1_378_000],
  ['2025-06-02', 1_452_000],
  ['2025-09-22', 1_560_000], // 1Y：+296,643
  ['2025-12-31', 1_607_000],
  ['2026-03-16', 1_648_000],
  ['2026-06-24', 1_712_000], // 90D：+144,643（+8.45%）
  ['2026-07-31', 1_771_000],
  ['2026-08-24', 1_812_000], // 30D：+44,643
  [DESIGN_TODAY, snapshot.totals.netWorth],
]);

const unrealizedTrend = pchip([
  [HISTORY_START, -11_000],
  ['2023-07-31', 16_000],
  ['2024-07-11', 74_000],
  ['2024-08-05', 22_000],
  ['2025-04-09', -48_000],
  ['2025-06-02', -6_000],
  ['2025-09-22', 18_000],
  ['2026-06-24', 9_000],
  ['2026-07-29', -9_000],
  ['2026-08-24', 3_000],
  [DESIGN_TODAY, snapshot.totals.unrealized],
]);

/** 持股成本：早年分批加碼，2026-07-30 起照交易紀錄逐筆變動。 */
const COST_STEPS: [string, number][] = [
  [HISTORY_START, 380_000],
  ['2023-05-15', 60_000],
  ['2023-10-02', 80_000],
  ['2024-03-11', 90_000],
  ['2024-09-09', 70_000],
  ['2025-04-14', 71_142], // → 751,142 ＝ 2330 400 股 ＋ 2603 1,500 股
  ...[...trades]
    .reverse()
    .map((t): [string, number] => [
      t.date,
      t.side === 'buy' ? t.amount : -pyRound(t.shares * (t.costBasis ?? 0), 2),
    ]),
];

const costAt = (date: string): number =>
  COST_STEPS.reduce((acc, [d, delta]) => (d <= date ? acc + delta : acc), 0);

/** 股利累計（totals.dividends）：照股息紀錄的入帳日。 */
const dividendsAt = (date: string): number =>
  dividends.reduce((acc, d) => (d.date <= date ? acc + d.amount : acc), 0);

/** 市場雜訊（佔市值的比例）。幾組不可公約週期的正弦 ＋ 每日小抖動。 */
function marketWiggle(x: number): number {
  const i = x - dayNumber(HISTORY_START);
  return (
    0.012 * Math.sin((2 * Math.PI * i) / 131 + 1.3) +
    0.01 * Math.sin((2 * Math.PI * i) / 37.3 + 0.7) +
    0.006 * Math.sin((2 * Math.PI * i) / 11.9 + 2.1) +
    0.004 * Math.sin((2 * Math.PI * i) / 5.1 + 4.4) +
    0.006 * (hash01(i) - 0.5)
  );
}

/** 雜訊扣掉「精準日之間的線性內插」，精準日當天就剛好是 0。 */
function pinnedWiggle(date: string): number {
  const x = dayNumber(date);
  const pins = EXACT_DAYS.map(dayNumber);
  let k = 0;
  while (k < pins.length - 2 && x > pins[k + 1]!) k++;
  const [a, b] = [pins[k]!, pins[k + 1]!];
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return marketWiggle(x) - ((1 - t) * marketWiggle(a) + t * marketWiggle(b));
}

function tradingDays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let n = dayNumber(from); n <= dayNumber(to); n++) {
    const weekday = new Date(n * 86_400_000).getUTCDay();
    if (weekday !== 0 && weekday !== 6) out.push(fromDayNumber(n));
  }
  return out;
}

const historyPoints: HistoryPoint[] = tradingDays(HISTORY_START, DESIGN_TODAY).map((date) => {
  const cost = costAt(date);
  const base = cost + unrealizedTrend(date);
  const wiggle = base * pinnedWiggle(date);
  const unrealized = Math.round(unrealizedTrend(date) + wiggle);
  const netWorth = Math.round(netWorthTrend(date) + wiggle);
  const liabilities = liabilitiesAt(date);
  const total = netWorth + liabilities;
  const marketValue = cost + unrealized;
  const hasNetWorth = date >= NET_WORTH_FIELDS_SINCE;
  const isToday = date === DESIGN_TODAY;
  return {
    date,
    ts: taipeiTs(date, isToday ? '11:58' : '13:40'),
    source: 'sinopac',
    total: pyRound(total, 2),
    stockMarketValue: pyRound(marketValue, 2),
    stockCostValue: pyRound(cost, 2),
    cashTwd: pyRound(total - marketValue, 2),
    unrealized: pyRound(unrealized, 2),
    // 今天這一點由下面直接換成 snapshot 的精確值
    netUnrealized: pyRound(unrealized - sellCosts(marketValue, '', FEE_DISCOUNT, MIN_FEE).total, 2),
    dividends: pyRound(dividendsAt(date), 2),
    liabilities: hasNetWorth ? pyRound(liabilities, 2) : null,
    netWorth: hasNetWorth ? pyRound(netWorth, 2) : null,
  };
});

// 最後一點就是今天的 snapshot（history.record 從 totals 取值）
{
  const last = historyPoints.at(-1)!;
  const t = snapshot.totals;
  const modeled = [last.total, last.stockMarketValue, last.stockCostValue, last.cashTwd, last.liabilities, last.netWorth];
  const actual = [t.total, t.stockMarketValue, t.stockCostValue, t.cashTwd, t.liabilities, t.netWorth];
  if (modeled.some((v, i) => v !== actual[i])) {
    throw new Error(`design-data: 歷史最後一點與 snapshot 不一致 ${JSON.stringify({ modeled, actual })}`);
  }
  Object.assign(last, {
    unrealized: t.unrealized,
    netUnrealized: t.netUnrealized,
    dividends: t.dividends,
  });
}

/**
 * 設計稿的收支數字（畫面 5／10／12、手機收支 hero）。這些是畫面上的**聚合值**，
 * 後端沒有現成欄位，是 UI 從四本流水帳加出來的 —— 所以在這裡驗，資料一改壞
 * 就在 import 時炸掉，而不是等到截圖對不上。
 */
function checkCashflow(): void {
  const inMonth = (date: string, month: string) => date.startsWith(`${month}-`);
  const spending = (month: string) => [
    ...expenses.filter((e) => inMonth(e.date, month)).map((e) => ({ category: e.category, amount: e.amount })),
    ...recurringOccurrences
      .filter((o) => o.status === 'paid' && inMonth(o.paidDate, month))
      .map((o) => ({ category: o.category, amount: o.amount })),
  ];
  const total = (rows: { amount: number }[]) => rows.reduce((acc, r) => acc + r.amount, 0);

  const sep = spending('2026-09');
  const byCategory: Record<string, number> = {};
  for (const row of sep) byCategory[row.category] = (byCategory[row.category] ?? 0) + row.amount;
  const income = total(incomeOccurrences.filter((o) => o.status === 'received' && inMonth(o.receivedDate, '2026-09')));
  const repaid = total(repayments.filter((r) => inMonth(r.date, '2026-09')));
  const rows =
    sep.length +
    incomeOccurrences.filter((o) => inMonth(o.receivedDate, '2026-09')).length +
    repayments.filter((r) => inMonth(r.date, '2026-09')).length;

  const actual = {
    income,
    spending: total(sep),
    repaid,
    net: income - total(sep) - repaid,
    rows,
    vsAugust: total(sep) - total(spending('2026-08')),
    byCategory,
  };
  const expected: typeof actual = {
    income: 68_000,
    spending: 41_280,
    repaid: 6_500,
    net: 20_220,
    rows: 24,
    vsAugust: -3_140,
    byCategory: { 居住: 18_000, 生活: 9_400, 餐飲: 6_100, 交通: 3_280, 其他: 2_600, 訂閱: 1_900 },
  };
  const bad: string[] = (['income', 'spending', 'repaid', 'net', 'rows', 'vsAugust'] as const).filter(
    (k) => actual[k] !== expected[k],
  );
  for (const c of new Set([...Object.keys(actual.byCategory), ...Object.keys(expected.byCategory)])) {
    if (actual.byCategory[c] !== expected.byCategory[c]) bad.push(`byCategory.${c}`);
  }
  if (bad.length) {
    throw new Error(`design-data: 9 月收支與設計稿不一致（${bad.join(', ')}）${JSON.stringify({ actual, expected })}`);
  }
}
checkCashflow();

// ──────────────────────────────────────────────────────────────────────────
// 組起來
// ──────────────────────────────────────────────────────────────────────────

export const designData: ApiData = {
  snapshot,
  history: sliceHistory(historyPoints, 0),
  status,
  trades: { trades, summary: summarizeTrades(trades, DESIGN_TODAY.slice(0, 4)) },
  dividends: {
    dividends,
    summary: { count: dividends.length, totalAmount: pyRound(dividends.reduce((a, d) => a + d.amount, 0), 2) },
  },
  dividendRewards: {
    rewards,
    summary: { count: rewards.length, totalAmount: pyRound(rewards.reduce((a, d) => a + d.amount, 0), 2) },
  },
  expenses: { expenses, categories: EXPENSE_CATEGORIES, summary: summarizeExpenses(expenses) },
  incomes: {
    rules: [incomeRule],
    occurrences: incomeOccurrences,
    due: incomeDueItems([incomeRule], incomeOccurrences, DESIGN_TODAY),
    categories: INCOME_DEFAULT_CATEGORIES,
    summary: summarizeIncomes(incomeOccurrences),
  },
  recurringExpenses: {
    rules: recurringRules,
    occurrences: recurringOccurrences,
    due: recurringExpenseDueItems(recurringRules, recurringOccurrences, DESIGN_TODAY),
    categories: EXPENSE_DEFAULT_CATEGORIES,
  },
  repayments: { repayments, summary: { count: repayments.length } },
  fxTransfers: {
    transfers: fxTransfers,
    summary: {
      count: fxTransfers.length,
      fxCount: fxTransfers.filter((t) => t.isFx).length,
      transferCount: fxTransfers.filter((t) => !t.isFx).length,
    },
  },
  brokers: brokerSuggestions(),
  aiAnalyses: { analyses: [], count: 0 },
};

/** 給 spec 對照用的幾個 id（例如要點某一列、覆寫某個端點）。 */
export const DESIGN_IDS = { cash: CASH, stock: STOCK, lot: LOT, card: CARD_ID, loan: LOAN_ID } as const;

/*
 * 設計稿與後端語意衝突時的取捨（fixture 以後端為準）：
 *
 * - 信用卡待繳：後端的 dueDate 是「最近一個已過的繳款日」（2026-09-05），
 *   而 9/5 有一筆 5,000 的還款 → `paid: true`。設計稿的「10/05，13 天後」是
 *   下一期，畫面要由 dueDay 自己推，後端不會回傳未來的 dueDate。
 * - 學貸 termMonths 是**剩餘**期數：「7 / 29 期」→ 7，不是 22。
 * - 3008 今日 −180 / 20 股 → 漲跌 −9，昨收 2,319 → −0.39%（設計稿寫 −0.08%）。
 * - 流水 16 筆裡的房租／Netflix／健身房是固定支出 occurrence，不另記單筆消費；
 *   學貸還款在還款紀錄，不在消費。「24 筆」的另外 8 筆補在 9/1–9/5（見 expenses），
 *   9 月收支的聚合值因此都跟設計稿一致（`checkCashflow()`）。唯一改動：電費
 *   記「生活」而不是「居住」—— 居住 18,000 只容得下房租。
 * - 流水把學貸還款寫在 9/05，還款紀錄與「每月 10 日」寫 9/10 —— 照還款紀錄。
 * - 「今年已還 58,500」對不上還款紀錄的 5 筆（合計 32,340）。兩個都是設計稿
 *   明寫的，保留 5 筆；要 58,500 得再補 6 月的兩筆。
 * - 交易紀錄 hero 的「24」筆對不上列出的 7 筆（手續費 1,154、淨投入 612,400、
 *   已實現 8,420 都剛好是這 7 筆的合計）—— 照 7 筆。
 * - 更新間隔設計稿寫 30 秒；現在的設定頁只有 15／30／60 分鐘三檔，用 1800 秒。
 * - 7 日 sparkline 的價格序列後端沒有這個欄位，這裡不放（設計稿的序列第 6 點
 *   也跟昨收對不上，例如 2330 是 1,148，昨收 1,172）。
 * - 帳戶的「本月變動」（台新 +12,400…）沒辦法從資料推：消費沒有扣款帳戶欄位。
 * - 再平衡建議：設計稿列 2330 賣 30 股／2603 賣 100 股／3008 賣 5 股（合計 68,680），
 *   後端的 `rebalance.holdings` 是依市值比例分攤到每一檔、整股捨去，所以是六檔、
 *   合計略小於 68,680（3008 分到的不足一股，不列）。照後端。
 * - 股息 0050（7/18）與 2882（8/5）的入帳日早於交易紀錄的買進日 —— 兩邊都照
 *   設計稿；後端不驗證這個順序。
 */
