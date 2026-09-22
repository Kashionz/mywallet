import { useBrokerLabel } from '../brokers';
import type { Ledger } from './useLedger';
import { accountEvents, monthSummary, pickAccount } from '../selectors/accounts';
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

/** 選中帳戶的現金異動與本月彙總。桌機「資金 › 帳戶」與手機共用 */
export function useAccountFlow(cashId: string | null, snap: Snapshot | null, ledgers: AccountLedgerProps) {
  const brokerLabel = useBrokerLabel();
  const account = pickAccount(snap, cashId);
  const all = [ledgers.trades, ledgers.dividends, ledgers.repayments, ledgers.fx];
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
  const month = isoMonth(now);
  return {
    account,
    events,
    month,
    monthLabel: `${now.getMonth() + 1} 月`,
    summary: monthSummary(events, month),
    loading: all.some((l) => !l.data && !l.error),
    error: all
      .map((l) => l.error)
      .filter(Boolean)
      .join('；'),
  };
}
