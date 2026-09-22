import { useCallback, useId, useState } from 'react';
import * as Dialog from 'radix-ui/dialog';
import type { CashRow, Expense, StockRow, Trade } from '../../types';
import type { RecordTab, TradePreset } from '../../pages/types';
import Modal from '../Modal';
import { TabPanel, Tabs } from '../form';
import TradeForm, { type FormState } from './TradeForm';
import ExpenseForm from './ExpenseForm';

export interface RecordModalProps {
  /** 一開始在哪個分頁（編輯時就是那一種，沒有分頁） */
  tab: RecordTab;
  /** 編輯一筆交易：只有交易表單、標題「編輯交易」 */
  editTrade?: Trade | null;
  /** 編輯一筆消費：只有消費表單、標題「編輯消費」 */
  editExpense?: Expense | null;
  /** 交易分頁的預填（個股明細的加碼／賣出、帳戶頁的記一筆） */
  preset?: TradePreset;
  stocks: StockRow[];
  cash: CashRow[];
  /** 消費分類清單 */
  categories: string[];
  /** 最近的消費（「對象」的常用 chips） */
  expenses: readonly Expense[];
  onClose: () => void;
  onSaveTrade: (payload: Record<string, unknown>) => Promise<void>;
  onSaveExpense: (payload: Record<string, unknown>) => Promise<void>;
}

const TABS = [
  { value: 'trade' as const, label: '交易' },
  { value: 'expense' as const, label: '消費' },
];

/** 操作列左邊那句話：這兩種記帳各自「不會」做什麼 */
const FOOT_NOTE: Record<RecordTab, string> = {
  trade: '只記帳與更新持股，不會對券商下單',
  expense: '只記流水，不動現金',
};

const IDLE: FormState = { canSubmit: false, busy: false };

/**
 * 記一筆：交易／消費 兩個分頁的 Modal（桌機 560px 置中卡片，手機底部彈出）。
 *
 * 兩個表單都一直掛著、不在前面的用 `hidden` 藏起來 —— 交易填到一半切去記一筆
 * 消費再切回來，草稿還在。操作列的「儲存」用 `form=` 指向前面那個表單，
 * Enter 也會送出前面那個。
 *
 * 編輯既有的一筆（`editTrade`／`editExpense`）用同一份表單、同一個外框，
 * 只是沒有分頁、標題換成「編輯交易／編輯消費」。
 */
export default function RecordModal({
  tab: initialTab,
  editTrade,
  editExpense,
  preset,
  stocks,
  cash,
  categories,
  expenses,
  onClose,
  onSaveTrade,
  onSaveExpense,
}: RecordModalProps) {
  const editing = Boolean(editTrade?.id || editExpense?.id);
  const fixedTab: RecordTab | null = editTrade?.id ? 'trade' : editExpense?.id ? 'expense' : null;
  const [tab, setTab] = useState<RecordTab>(fixedTab ?? initialTab);
  const [states, setStates] = useState<Record<RecordTab, FormState>>({ trade: IDLE, expense: IDLE });
  const base = `rec-${useId().replace(/:/g, '')}`;
  const formId = (t: RecordTab) => `${base}-${t}-form`;

  const onTradeState = useCallback((s: FormState) => setStates((cur) => ({ ...cur, trade: s })), []);
  const onExpenseState = useCallback((s: FormState) => setStates((cur) => ({ ...cur, expense: s })), []);

  const state = states[tab];
  const anyBusy = states.trade.busy || states.expense.busy;
  const showTrade = fixedTab === null || fixedTab === 'trade';
  const showExpense = fixedTab === null || fixedTab === 'expense';

  const title = editTrade?.id ? '編輯交易' : editExpense?.id ? '編輯消費' : '記一筆';
  const description = editTrade?.id
    ? '儲存時會先還原這筆對持股／現金的影響，再套用新內容。若持股已被同步改過，可能無法安全編輯。'
    : undefined;

  const tradeForm = showTrade && (
    <TradeForm
      formId={formId('trade')}
      stocks={stocks}
      cash={cash}
      editing={editTrade}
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
      expenses={expenses}
      autoFocus={tab === 'expense'}
      onSave={onSaveExpense}
      onState={onExpenseState}
    />
  );

  return (
    <Modal
      title={title}
      description={description}
      maxWidth={560}
      className="rec-modal"
      onClose={onClose}
      tabs={
        fixedTab === null ? (
          <Tabs
            items={TABS.map((t) => ({ ...t, disabled: anyBusy && t.value !== tab }))}
            value={tab}
            onChange={setTab}
            label="記一筆類型"
            idBase={base}
          />
        ) : undefined
      }
      footer={
        <>
          <span className="footer-note">{FOOT_NOTE[tab]}</span>
          <Dialog.Close asChild>
            <button type="button" className="btn" disabled={state.busy}>
              取消
            </button>
          </Dialog.Close>
          <button type="submit" form={formId(tab)} className="btn primary" disabled={!state.canSubmit}>
            {state.busy ? '儲存中…' : '儲存'}
          </button>
        </>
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
