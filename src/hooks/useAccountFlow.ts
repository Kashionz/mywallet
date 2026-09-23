import { useEffect, useRef } from 'react';
import { useBrokerLabel } from '../brokers';
import type { Ledger } from './useLedger';
import { LEDGER_LABELS, ledgerErrors, ledgersReady } from './ledgerStatus';
import { accountEvents, pickAccount } from '../selectors/accounts';
import { isoMonth } from '../selectors/dates';
import type {
  DividendsResponse,
  FxTransfersResponse,
  RepaymentsResponse,
  Snapshot,
  TradesResponse,
} from '../types';

export interface AccountLedgerProps {
  trades: Ledger<TradesResponse>;
  dividends: Ledger<DividendsResponse>;
  repayments: Ledger<RepaymentsResponse>;
  fx: Ledger<FxTransfersResponse>;
}

/**
 * 選中帳戶的現金異動。桌機「資金 › 帳戶」與手機共用。
 *
 * **`ready` 才能算數字**：帳戶的現金異動來自四本帳（交易、股利、還款、換匯轉帳），
 * 任何一本還沒有資料 —— 還在讀，或讀失敗 —— 本月變動、筆數、支出合計都是未知
 * （「—」），不是 0，也不是少算一本的數字（換匯那本失敗時，台新的本月變動會從
 * −56,500 安靜地變成 −6,500）。
 */
export function useAccountFlow(cashId: string | null, snap: Snapshot | null, ledgers: AccountLedgerProps) {
  const brokerLabel = useBrokerLabel();
  const account = pickAccount(snap, cashId);
  const named = [
    { label: LEDGER_LABELS.trades, ledger: ledgers.trades },
    { label: LEDGER_LABELS.dividends, ledger: ledgers.dividends },
    { label: LEDGER_LABELS.repayments, ledger: ledgers.repayments },
    { label: LEDGER_LABELS.fx, ledger: ledgers.fx },
  ];
  const books = named.map((n) => n.ledger);

  // 「已記錄換匯／轉帳」只跟當下看的那個帳戶有關 —— 換到別的帳戶（不一定是轉帳
  // 的兩端）就收掉，不要掛在不相干的帳戶上
  const accountId = account?.id ?? null;
  const shownId = useRef(accountId);
  const fx = ledgers.fx;
  useEffect(() => {
    if (shownId.current !== accountId) fx.setNotice('');
    shownId.current = accountId;
  }, [accountId, fx]);
  const events = account
    ? accountEvents(
        account.id,
        {
          trades: ledgers.trades.data,
          dividends: ledgers.dividends.data,
          repayments: ledgers.repayments.data,
          fxTransfers: ledgers.fx.data,
        },
        brokerLabel,
      )
    : [];
  const now = new Date();
  return {
    account,
    events,
    month: isoMonth(now),
    /** 四本帳都有資料了；否則所有合計都是「—」 */
    ready: ledgersReady(books),
    /** 四本帳（給 `pendingText` 判斷是讀取中還是讀取失敗） */
    books,
    /** 讀取錯誤，同一個訊息只講一次並標出是哪幾本帳；空字串 = 沒事 */
    error: ledgerErrors(named),
    /** 四本帳 ＋ 名字（`LedgerNotices` 畫錯誤那一行與重試用） */
    named,
  };
}
