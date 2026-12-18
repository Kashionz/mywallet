import { type ReactNode, useCallback, useId, useMemo, useState } from 'react';
import type { CashRow, Expense, StockRow } from '../../types';
import type { RecordTab, TradePreset } from '../../modalTypes';
import Modal from '../Modal';
import { TabPanel, Tabs } from '../form';
import { FormFooter } from '../modals/parts';
import TradeForm, { type FormState } from './TradeForm';
import ExpenseForm from './ExpenseForm';

export interface RecordModalProps {
  /** 一開始在哪個分頁（編輯消費時沒有分頁） */
  tab: RecordTab;
  /**
   * 編輯一筆消費：只有消費表單、標題「編輯消費」。交易紀錄不可編輯（要修正就
   * 刪掉重記，見 CLAUDE.md「交易紀錄」），所以沒有對應的 editTrade。
   */
  editExpense?: Expense | null;
  /** 交易分頁的預填（個股明細的加碼／賣出、帳戶頁的記一筆） */
  preset?: TradePreset;
  stocks: StockRow[];
  cash: CashRow[];
  /** 消費分類清單；null = 支出流水帳還沒讀到（讀取中或讀取失敗），不是「沒有分類」 */
  categories: string[] | null;
  /** 分類讀取失敗的訊息 */
  categoriesError?: string;
  /** 重抓支出流水帳 */
  onRetryCategories?: () => void;
  /** 最近的消費（「對象」的常用 chips） */
  expenses: readonly Expense[];
  onClose: () => void;
  onSaveTrade: (payload: Record<string, unknown>) => Promise<void>;
  onSaveExpense: (payload: Record<string, unknown>, opts?: { addCategory?: boolean }) => Promise<void>;
}

/** 分頁標籤前的小圖示（24×24 線條，跟 navIcons 同一套筆觸）：交易 = 一來一往的箭頭、消費 = 收據 */
function TabGlyph({ children }: { children: ReactNode }) {
  return (
    <svg
      className="fm-tab-ico"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const TABS = [
  {
    value: 'trade' as const,
    label: (
      <>
        <TabGlyph>
          <path d="M4 8.5h15l-3.5-3.5" />
          <path d="M20 15.5H5l3.5 3.5" />
        </TabGlyph>
        交易
      </>
    ),
  },
  {
    value: 'expense' as const,
    label: (
      <>
        <TabGlyph>
          <path d="M6 3.5h12v17l-2-1.3-2 1.3-2-1.3-2 1.3-2-1.3-2 1.3z" />
          <path d="M9 8.5h6M9 12h6M9 15.5h3.5" />
        </TabGlyph>
        收支
      </>
    ),
  },
];

/** 操作列左邊那句話：這兩種記帳各自「不會」做什麼 */
const FOOT_NOTE: Record<RecordTab, string> = {
  trade: '只記帳與更新持股，不會對券商下單',
  expense: '只記流水，不動現金',
};

const IDLE: FormState = { canSubmit: false, busy: false };

/**
 * 記一筆：交易／收支 兩個分頁的 Modal（桌機 560px 置中卡片，手機底部彈出）。
 *
 * 兩個表單都一直掛著、不在前面的用 `hidden` 藏起來 —— 交易填到一半切去記一筆
 * 收支再切回來，草稿還在。操作列的「儲存」用 `form=` 指向前面那個表單，
 * Enter 也會送出前面那個。收支分頁裡再選支出或收入。
 *
 * 編輯既有的一筆（`editExpense`）用同一份表單、同一個外框，只是沒有分頁、
 * 標題換成「編輯消費」或「編輯收入」。
 */
export default function RecordModal({
  tab: initialTab,
  editExpense,
  preset,
  stocks,
  cash,
  categories,
  categoriesError,
  onRetryCategories,
  expenses,
  onClose,
  onSaveTrade,
  onSaveExpense,
}: RecordModalProps) {
  const editing = Boolean(editExpense?.id);
  const fixedTab: RecordTab | null = editing ? 'expense' : null;
  const [tab, setTab] = useState<RecordTab>(fixedTab ?? initialTab);
  const [states, setStates] = useState<Record<RecordTab, FormState>>({ trade: IDLE, expense: IDLE });
  const base = `rec-${useId().replace(/:/g, '')}`;
  const formId = (t: RecordTab) => `${base}-${t}-form`;

  const onTradeState = useCallback((s: FormState) => setStates((cur) => ({ ...cur, trade: s })), []);
  const onExpenseState = useCallback((s: FormState) => setStates((cur) => ({ ...cur, expense: s })), []);

  const state = states[tab];
  const anyBusy = states.trade.busy || states.expense.busy;
  // 編輯消費時只有消費表單；新增時兩個分頁都在
  const showTrade = fixedTab === null;
  const showExpense = true;

  const title = editing ? (editExpense?.kind === 'income' ? '編輯收入' : '編輯消費') : '記一筆';

  // 記帳只支援台股：美股與加密貨幣以 USD 計價，台股費率與台幣現金連動套不上去
  // （後端 trade_logic 也會擋）。那些持股在持股頁直接編輯股數與成本。
  const twStocks = useMemo(() => stocks.filter((s) => s.currency !== 'USD'), [stocks]);

  const tradeForm = showTrade && (
    <TradeForm
      formId={formId('trade')}
      stocks={twStocks}
      cash={cash}
      preset={editing ? undefined : preset}
      autoFocus={tab === 'trade'}
      onSave={onSaveTrade}
      onState={onTradeState}
    />
  );
  const expenseForm = showExpense && (
    <ExpenseForm
      formId={formId('expense')}
      row={editExpense}
      categories={categories}
      categoriesError={categoriesError}
      onRetryCategories={onRetryCategories}
      expenses={expenses}
      autoFocus={tab === 'expense'}
      onSave={onSaveExpense}
      onState={onExpenseState}
    />
  );

  return (
    <Modal
      title={title}
      maxWidth={560}
      className="rec-modal"
      dirty={Boolean(states.trade.dirty || states.expense.dirty)}
      busy={anyBusy}
      onClose={onClose}
      tabs={
        fixedTab === null ? (
          <Tabs
            items={TABS.map((t) => ({ ...t, disabled: anyBusy && t.value !== tab }))}
            value={tab}
            onChange={setTab}
            label="記一筆類型"
            idBase={base}
            segmented
          />
        ) : undefined
      }
      footer={
        <FormFooter
          formId={formId(tab)}
          busy={state.busy}
          disabled={!state.canSubmit}
          label="儲存"
          note={FOOT_NOTE[tab]}
        />
      }
    >
      {fixedTab === null ? (
        <>
          <TabPanel idBase={base} value="trade" active={tab === 'trade'}>
            {tradeForm}
          </TabPanel>
          <TabPanel idBase={base} value="expense" active={tab === 'expense'}>
            {expenseForm}
          </TabPanel>
        </>
      ) : (
        (tradeForm || expenseForm)
      )}
    </Modal>
  );
}
