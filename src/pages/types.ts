import type {
  CashRow,
  Expense,
  ExpenseOccurrence,
  IncomeOccurrence,
  FxTransfer,
  Liability,
  Page,
  Repayment,
  Snapshot,
  RecurringIncome,
  RecurringExpense,
  StockRow,
  Trade,
} from '../types';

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
  | { kind: 'incomeRule'; row?: RecurringIncome | null }
  | { kind: 'incomeReceive'; rule?: RecurringIncome; period?: string; row?: IncomeOccurrence }
  | { kind: 'expenseRule'; row?: RecurringExpense | null }
  | { kind: 'expensePay'; rule?: RecurringExpense; period?: string; row?: ExpenseOccurrence }
  | { kind: 'settings' }
  | { kind: 'targets' }
  | { kind: 'sync' }
  | { kind: 'trade'; row?: Trade | null }
  | { kind: 'dividendReward'; stockId?: string }
  | { kind: 'dividendClaim'; rewardId: string }
  | { kind: 'fx'; row?: FxTransfer | null }
  | { kind: 'liability'; row?: Liability | null }
  | {
      kind: 'repayment';
      row?: Repayment | null;
      preset?: { liabilityId: string; amount: number } | null;
    }
  | { kind: 'confirm'; title: string; body: string; run: () => Promise<void> }
  | null;

/**
 * 每一頁都需要的東西。
 *
 * 刻意不做成 context：分頁只有六個、層級只有一層，context 換來的是「這個值
 * 從哪來的」要翻三個檔案才知道。明著傳反而讀得懂。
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
  goto: (page: Page) => void;
}
