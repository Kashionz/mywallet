import type {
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
  Trade,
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

/**
 * 目前開著哪一個 modal。`null` = 沒有。
 *
 * 用一個聯集而不是一堆 `showXxx` 布林：同時開兩個 modal 是不存在的狀態，
 * 用布林表達的話那個不可能的狀態就變成可能，而且要靠紀律維持。
 */
export type Pending =
  | { kind: 'stock'; row: StockRow | null }
  | { kind: 'cash'; row: CashRow | null }
  | { kind: 'expense'; row?: Expense | null }
  /** 收支：新增／刪除消費分類 */
  | { kind: 'expenseCategories' }
  | { kind: 'incomeRule'; row?: RecurringIncome | null }
  | { kind: 'incomeReceive'; rule?: RecurringIncome; period?: string; row?: IncomeOccurrence }
  | { kind: 'expenseRule'; row?: RecurringExpense | null }
  | { kind: 'expensePay'; rule?: RecurringExpense; period?: string; row?: ExpenseOccurrence }
  | { kind: 'settings' }
  | { kind: 'targets' }
  | { kind: 'sync' }
  | { kind: 'trade'; row?: Trade | null; preset?: TradePreset }
  /** 手機：點持股列開的個股明細（底部彈出）。桌機是就地展開，不用這個 */
  | { kind: 'stockDetail'; stockId: string }
  | { kind: 'dividendReward'; stockId?: string }
  | { kind: 'dividendClaim'; rewardId: string }
  /** 投資：手機點交易／股息列開的明細（桌機是就地展開）、累計統計、再平衡試算 */
  | { kind: 'tradeDetail'; tradeId: string }
  | { kind: 'dividendDetail'; status: 'pending' | 'received'; id: string }
  | { kind: 'tradeStats' }
  | { kind: 'rebalanceSim' }
  | { kind: 'fx'; row?: FxTransfer | null }
  | { kind: 'liability'; row?: Liability | null }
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
  /** 圓環檢視（舊總覽用） */
  donutMode: 'class' | 'holding' | 'broker';
  onDonutMode: (mode: 'class' | 'holding' | 'broker') => void;
  /** 重新拉整份 snapshot（刪了會動餘額的紀錄之後） */
  reloadSnapshot: () => Promise<void>;
  /** 頁面層級的錯誤，顯示在橫幅 */
  onError: (message: string) => void;
  /** 殼層的一行提示（幾秒後消失） */
  notify: (text: string) => void;
  openSettings: () => void;
}
