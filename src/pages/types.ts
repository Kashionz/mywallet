import type {
  AccountProvider,
  CashRow,
  DividendRewardsResponse,
  DividendsResponse,
  Expense,
  ExpensesResponse,
  FxTransfersResponse,
  IncomesResponse,
  RecurringExpensesResponse,
  RepaymentsResponse,
  TradesResponse,
  ExpenseOccurrence,
  IncomeOccurrence,
  FxTransfer,
  Liability,
  Repayment,
  Snapshot,
  RecurringIncome,
  RecurringExpense,
  StockRow,
} from '../types';
import type { SubId, View } from '../nav';
import type { Ledger } from '../hooks/useLedger';
import type { HistoryState } from '../hooks/useHistory';
import type { FlowRow } from '../selectors/cashflow';
import type { TrendSeries } from '../selectors/history';
import type { HoldSort, HoldSortKey } from '../selectors/holdings';

/** 從別處開「記一筆交易」時預先帶好的值（個股明細的加碼／賣出、帳戶頁的記一筆） */
export interface TradePreset {
  side?: 'buy' | 'sell';
  symbol?: string;
  /** 連動的台幣現金帳戶 */
  cashId?: string;
}

/** 記一筆 Modal 的兩個分頁。`expense` 是單筆收支（支出或收入），不是只有消費。 */
export type RecordTab = 'trade' | 'expense';

/**
 * 設定 Modal 的檢視：`main` 是設計稿那一頁（主題／漲跌色／密度／行情與帳務／費率），
 * 其餘是從它鑽進去的舊設定（‹ 返回）。
 */
export type SettingsView = 'main' | 'connection' | 'tdcc' | 'binance' | 'updates' | 'cloud' | 'export' | 'fees';

/**
 * 目前開著哪一個 modal。`null` = 沒有。
 *
 * 用一個聯集而不是一堆 `showXxx` 布林：同時開兩個 modal 是不存在的狀態，
 * 用布林表達的話那個不可能的狀態就變成可能，而且要靠紀律維持。
 */
export type Pending =
  /** `back`：從手機個股明細開的編輯，取消時回到那張明細（不是整個關掉） */
  | { kind: 'stock'; row: StockRow | null; back?: Pending }
  /** 拆股／反向分割（個股明細開的；`back` 同上） */
  | { kind: 'split'; row: StockRow; back?: Pending }
  | { kind: 'cash'; row: CashRow | null }
  /**
   * 記一筆（交易／收支兩個分頁，預設交易）。窄軌 ＋、手機 FAB、各頁的記一筆／
   * 新增交易／加碼／賣出都開這個；`preset` 帶進交易分頁。
   * 收支分頁裡再選支出或收入。
   */
  | { kind: 'record'; tab?: RecordTab; preset?: TradePreset }
  /**
   * 編輯一筆單筆收支：同一個記一筆視窗、同一份表單，但沒有分頁。
   * 沒帶 `row` 的舊寫法等同 `{ kind: 'record', tab: 'expense' }`。
   */
  | { kind: 'expense'; row?: Expense | null }
  /** 收支：新增／刪除消費分類 */
  | { kind: 'expenseCategories' }
  | { kind: 'incomeRule'; row?: RecurringIncome | null }
  | { kind: 'incomeReceive'; rule?: RecurringIncome; period?: string; row?: IncomeOccurrence }
  | { kind: 'expenseRule'; row?: RecurringExpense | null }
  | { kind: 'expensePay'; rule?: RecurringExpense; period?: string; row?: ExpenseOccurrence }
  /** `view`：直接開在某個鑽入檢視（「尚未連上行情」橫幅的前往設定 → 券商連線） */
  | { kind: 'settings'; view?: SettingsView }
  | { kind: 'targets' }
  | { kind: 'sync'; source?: AccountProvider | 'binance' }
  /**
   * 從券商／銀行更新現金帳戶餘額（資金 › 帳戶的「同步帳戶」）。只有本機後端有。
   * `target: 'liabilities'`：負債頁的「同步負債」—— 只列有信用卡的銀行、只套用卡片
   */
  | { kind: 'cashSync'; target?: 'liabilities' }
  /** 集保庫存 vs 本地持股的唯讀對帳（投資 › 持股的 ⋯）。只有本機後端有 */
  | { kind: 'tdccReconcile' }
  /** 點持股列開的個股明細；桌機置中彈窗，手機底部彈出 */
  | { kind: 'stockDetail'; stockId: string }
  | { kind: 'dividendReward'; stockId?: string }
  | { kind: 'dividendClaim'; rewardId: string }
  /** 投資：手機點交易／股息列開的明細（桌機是就地展開）、累計統計、再平衡試算、全部賣出試算 */
  | { kind: 'tradeDetail'; tradeId: string }
  | { kind: 'dividendDetail'; status: 'pending' | 'received'; id: string }
  | { kind: 'tradeStats' }
  | { kind: 'rebalanceSim' }
  /** 手機：持股 ⋯ 的「全部賣出試算」（桌機是 TOTAL 列展開的那一條） */
  | { kind: 'sellEstimate' }
  | { kind: 'fx'; row?: FxTransfer | null }
  | { kind: 'liability'; row?: Liability | null }
  /** 綁定銀行帳單的卡片負債：最近一次查詢存下的刷卡明細（唯讀）。只有本機後端有 */
  | { kind: 'cardTransactions'; liabilityId: string }
  | {
      kind: 'repayment';
      row?: Repayment | null;
      preset?: { liabilityId: string; amount: number } | null;
    }
  | {
      kind: 'confirm';
      title: string;
      body: string;
      run: () => Promise<void>;
      /** 確認鈕的字；省略 =「確定刪除」。略過、停用這種不是刪除的動作要改寫 */
      confirmLabel?: string;
      /**
       * 從哪一張明細開的（手機的交易／股息／個股明細）。按「取消」回到那張明細，
       * 不是連明細一起關掉；確定之後照常關（那一列多半已經刪掉了）。
       */
      back?: Pending;
    }
  | null;

/**
 * 每一頁都需要的東西。
 *
 * 刻意不做成 context：頁面只有一層（群組 × 子分頁由 App 選好才渲染），
 * context 換來的是「這個值從哪來的」要翻三個檔案才知道。明著傳反而讀得懂。
 */
export interface PageProps {
  snap: Snapshot | null;
  /** 能不能改資料。雲端與本機都可以，舊後端沒宣告時視為可以 */
  canEdit: boolean;
  /** 能不能**直接**操作券商。雲端恆為 false */
  canBroker: boolean;
  /** 能不能請本機去同步（指令佇列）。本機恆為 false */
  canRemoteSync: boolean;
  /** 換掉整份 snapshot。寫入端點回的就是完整快照，不做局部 patch */
  apply: (snap: Snapshot) => void;
  /** 開一個 modal */
  open: (modal: Pending) => void;
  /** 開確認框；`run` 按下確定才會跑 */
  ask: (title: string, body: string, run: () => Promise<void>) => void;
  /** 樂觀鎖衝突的統一處理。回 true 代表已經處理掉了，呼叫端不要再往上丟 */
  handleConflict: (e: unknown) => Promise<boolean>;
  /** 跳到另一個群組／子分頁 */
  goto: (view: View) => void;
}

/** 八本流水帳。要載哪幾本由 `nav.ledgerNeeds()` 決定；沒載的 `data` 是 null */
export interface Ledgers {
  trades: Ledger<TradesResponse>;
  expenses: Ledger<ExpensesResponse>;
  incomes: Ledger<IncomesResponse>;
  recurringExpenses: Ledger<RecurringExpensesResponse>;
  fx: Ledger<FxTransfersResponse>;
  repayments: Ledger<RepaymentsResponse>;
  dividends: Ledger<DividendsResponse>;
  rewards: Ledger<DividendRewardsResponse>;
}

/**
 * 子分頁路由（`pages/{group}/routes.tsx`）拿到的整包：每一頁的 `PageProps`
 * ＋ App 持有、跨子分頁要記得住的狀態。各群組的路由檔自己挑要傳哪些給頁面。
 */
export interface ScreenProps extends PageProps {
  sub: SubId;
  isMobile: boolean;
  ledgers: Ledgers;
  /** 四本收支帳合成的一份流水（台幣）。任一本還沒回來就是 null */
  flow: FlowRow[] | null;
  /** 報價或歷史有意義地變化時才換，給走勢圖決定要不要重抓 */
  historyRevision: string;
  /** 淨資產 90 天（只在總覽群組抓） */
  history90: HistoryState;
  trend90: TrendSeries | null;
  /** 持股表排序（總覽／投資／手機共用一份） */
  holdSort: HoldSort;
  onHoldSort: (key: HoldSortKey) => void;
  /** 資金群組選中的帳戶（第二層側欄與帳戶頁共用） */
  cashId: string | null;
  onCashId: (cashId: string) => void;
  /** 重新拉整份 snapshot（刪了會動餘額的紀錄之後） */
  reloadSnapshot: () => Promise<void>;
  /** 頁面層級的錯誤，顯示在橫幅 */
  onError: (message: string) => void;
  /** 殼層的一行提示（幾秒後消失） */
  notify: (text: string) => void;
}
