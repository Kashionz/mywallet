import type {
  AccountProvider,
  CashRow,
  Expense,
  ExpenseOccurrence,
  FxTransfer,
  IncomeOccurrence,
  Liability,
  RecurringExpense,
  RecurringIncome,
  Repayment,
  StockRow,
} from './types';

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
 * 設定頁的分類（2026-12 起設定是整頁，不是 Modal；id 沿用舊 Modal 的檢視）：
 * `main` 是外觀，其餘是券商連線、集保、幣安、更新、雲端同步、資料匯出、手續費。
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
  /**
   * 打開設定**頁**（不是 modal）：App 的 `open` 攔下這個 kind，換成設定頁、停在
   * `view` 那一類（「尚未連上行情」橫幅的前往設定 → 券商連線）。ModalHost 不畫它，
   * 所以呼叫端照舊 `open({ kind: 'settings', view })` 就好。
   */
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
