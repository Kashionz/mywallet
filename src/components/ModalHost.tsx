import { lazy, Suspense } from 'react';
import { api } from '../api';
import { money } from '../format';
import type { Ledger } from '../hooks/useLedger';
import type { Pending } from '../pages/types';
import type {
  DividendRewardsResponse,
  DividendsResponse,
  ExpensesResponse,
  FxTransfersResponse,
  Page,
  RepaymentsResponse,
  Snapshot,
  TradesResponse,
} from '../types';

const CashModal = lazy(() => import('./CashModal'));
const ConfirmDialog = lazy(() => import('./ConfirmDialog'));
const DividendClaimModal = lazy(() => import('./DividendClaimModal'));
const DividendRewardModal = lazy(() => import('./DividendRewardModal'));
const ExpenseModal = lazy(() => import('./ExpenseModal'));
const FxModal = lazy(() => import('./FxModal'));
const LiabilityModal = lazy(() => import('./LiabilityModal'));
const RepaymentModal = lazy(() => import('./RepaymentModal'));
const SettingsModal = lazy(() => import('./SettingsModal'));
const StockModal = lazy(() => import('./StockModal'));
const SyncModal = lazy(() => import('./SyncModal'));
const TargetsModal = lazy(() => import('./TargetsModal'));
const TradeModal = lazy(() => import('./TradeModal'));

interface Props {
  modal: Pending;
  snap: Snapshot | null;
  canBroker: boolean;
  close: () => void;
  apply: (snap: Snapshot) => void;
  handleConflict: (e: unknown) => Promise<boolean>;
  reloadSnapshot: (force?: boolean) => Promise<void>;
  goto: (page: Page) => void;
  trades: Ledger<TradesResponse>;
  fx: Ledger<FxTransfersResponse>;
  repayments: Ledger<RepaymentsResponse>;
  dividends: Ledger<DividendsResponse>;
  rewards: Ledger<DividendRewardsResponse>;
  expenses: Ledger<ExpensesResponse>;
}

/**
 * 所有 modal 的掛載點。
 *
 * 一次只會有一個 —— `Pending` 是聯集，不是一堆布林。集中在這裡而不是散在各
 * 分頁裡，是因為好幾個 modal 是跨頁開的（總覽的「編輯目標」與目標頁開的是
 * 同一個），散開會變成同一個 modal 有兩份掛載與兩份 onSave。
 */
export default function ModalHost({
  modal,
  snap,
  canBroker,
  close,
  apply,
  handleConflict,
  reloadSnapshot,
  goto,
  trades,
  fx,
  repayments,
  dividends,
  rewards,
  expenses,
}: Props) {
  if (!modal) return null;

  const claimReward =
    modal.kind === 'dividendClaim'
      ? (rewards.data?.rewards ?? []).find((r) => r.id === modal.rewardId)
      : undefined;

  return (
    <Suspense fallback={<div className="modal-loading">載入視窗中…</div>}>
      <>
      {modal.kind === 'stock' && (
        <StockModal
          row={modal.row}
          onClose={close}
          onSave={async (payload) => {
            try {
              const ver = snap?.version;
              const next = modal.row
                ? await api.updateStock(modal.row.id, payload, ver)
                : await api.createStock(payload, ver);
              apply(next);
              close();
            } catch (e) {
              if (await handleConflict(e)) return;
              throw e;
            }
          }}
        />
      )}

      {modal.kind === 'cash' && (
        <CashModal
          row={modal.row}
          rates={snap?.fx.rates ?? { TWD: 1 }}
          onClose={close}
          onSave={async (payload) => {
            try {
              const ver = snap?.version;
              const next = modal.row
                ? await api.updateCash(modal.row.id, payload, ver)
                : await api.createCash(payload, ver);
              apply(next);
              close();
            } catch (e) {
              if (await handleConflict(e)) return;
              throw e;
            }
          }}
        />
      )}

      {modal.kind === 'targets' && snap && (
        <TargetsModal
          rebalance={snap.rebalance}
          total={snap.totals.total}
          onClose={close}
          onSave={async (targets) => {
            try {
              apply(await api.setTargets(targets, snap.version));
              close();
            } catch (e) {
              if (await handleConflict(e)) return;
              throw e;
            }
          }}
        />
      )}

      {modal.kind === 'fx' && (
        <FxModal
          cash={snap?.cash ?? []}
          rates={snap?.fx.rates ?? { TWD: 1 }}
          editing={modal.row}
          onClose={close}
          onSave={async (payload) => {
            try {
              const next = modal.row?.id
                ? await api.updateFx(modal.row.id, payload, snap?.version)
                : await api.createFx(payload, snap?.version);
              apply(next);
              fx.setNotice(
                modal.row?.id ? '已更新換匯紀錄。' : '已記錄換匯／轉帳，現金餘額已更新。',
              );
              await fx.reload();
              close();
            } catch (e) {
              if (await handleConflict(e)) return;
              throw e;
            }
          }}
        />
      )}

      {modal.kind === 'liability' && (
        <LiabilityModal
          row={modal.row ?? null}
          liabilities={snap?.liabilities ?? []}
          cash={snap?.cash ?? []}
          rates={snap?.fx.rates ?? { TWD: 1 }}
          onClose={close}
          onSave={async (payload) => {
            try {
              const next = modal.row?.id
                ? await api.updateLiability(modal.row.id, payload, snap?.version)
                : await api.createLiability(payload, snap?.version);
              apply(next);
              close();
            } catch (e) {
              if (await handleConflict(e)) return;
              throw e;
            }
          }}
        />
      )}

      {modal.kind === 'repayment' && (
        <RepaymentModal
          liabilities={snap?.liabilities ?? []}
          cash={snap?.cash ?? []}
          editing={modal.row}
          preset={modal.preset}
          onClose={close}
          onSave={async (payload) => {
            try {
              const next = modal.row?.id
                ? await api.updateRepayment(modal.row.id, payload, snap?.version)
                : await api.createRepayment(payload, snap?.version);
              apply(next);
              repayments.setNotice(
                modal.row?.id ? '已更新還款紀錄。' : '已記錄還款，現金與負債餘額已更新。',
              );
              await repayments.reload();
              close();
            } catch (e) {
              if (await handleConflict(e)) return;
              throw e;
            }
          }}
        />
      )}

      {modal.kind === 'dividendReward' && (
        <DividendRewardModal
          stocks={snap?.stocks ?? []}
          presetStockId={modal.stockId}
          onClose={close}
          onSave={async (payload) => {
            await api.createDividendReward(payload);
            rewards.setNotice('已加入待領。入帳時點「領取」選帳戶即可。');
            await rewards.reload();
            close();
          }}
        />
      )}

      {modal.kind === 'dividendClaim' && claimReward && (
        <DividendClaimModal
          reward={claimReward}
          cash={snap?.cash ?? []}
          onClose={close}
          onClaim={async (cashId) => {
            try {
              const next = await api.claimDividendReward(
                claimReward.id,
                { cashId },
                snap?.version,
              );
              apply(next);
              const inst =
                (next.cash ?? []).find((c) => c.id === cashId)?.institution || '';
              const amt = claimReward.amount;
              rewards.setNotice(
                inst ? `已領取 ${money(amt)} → ${inst}` : `已領取 ${money(amt)}`,
              );
              dividends.setNotice('');
              await rewards.reload();
              await dividends.reload();
              close();
            } catch (e) {
              if (await handleConflict(e)) return;
              throw e;
            }
          }}
        />
      )}

      {modal.kind === 'trade' && (
        <TradeModal
          stocks={snap?.stocks ?? []}
          cash={snap?.cash ?? []}
          editing={modal.row}
          onClose={close}
          onSave={async (payload) => {
            try {
              const next = modal.row?.id
                ? await api.updateTrade(modal.row.id, payload, snap?.version)
                : await api.createTrade(payload, snap?.version);
              apply(next);

              // 賣光一批、甚至整檔被移除，都是「按了記錄」的連帶後果。
              // 使用者不會預期記一筆帳會讓某檔從清單上消失，所以要明說。
              const r = next.tradeResult;
              const parts: string[] = [];
              if (modal.row?.id) {
                parts.push('已更新這筆交易紀錄。');
              } else {
                const n = r?.trades?.length ?? 1;
                parts.push(n > 1 ? `已記錄 ${n} 筆賣出（各批一列）。` : '已記錄交易。');
              }
              if (r?.lotClosed) parts.push('有批次已全部賣出並移除。');
              if (r?.stockRemoved) {
                parts.push(
                  `${r.trade.symbol} 已無任何持有批次，該檔一併從持股移除` +
                    (r.lostDividends > 0
                      ? `，累計已領股利 ${money(r.lostDividends)} 元也跟著消失。`
                      : '。'),
                );
              }
              if (r?.cashDelta && r.cashDelta !== 0) {
                parts.push(
                  r.cashDelta > 0
                    ? `已將實收 ${money(r.cashDelta)} 撥入選定的現金帳戶。`
                    : `已從選定的現金帳戶扣除實付 ${money(-r.cashDelta)}。`,
                );
              }
              trades.setNotice(parts.join(''));

              await trades.reload();
              goto('trades');
              close();
            } catch (e) {
              if (await handleConflict(e)) return;
              throw e;
            }
          }}
        />
      )}

      {modal.kind === 'expense' && (
        <ExpenseModal
          row={modal.row}
          categories={expenses.data?.categories ?? []}
          onClose={close}
          onSave={async (payload) => {
            if (modal.row?.id) await api.updateExpense(modal.row.id, payload);
            else await api.createExpense(payload);
            expenses.setNotice(modal.row?.id ? '已更新消費紀錄。' : '已新增消費紀錄。');
            await expenses.reload();
            close();
          }}
        />
      )}

      {modal.kind === 'sync' && (
        <SyncModal
          connection={snap?.connection}
          remote={!canBroker}
          onClose={close}
          onApplied={(next) => apply(next)}
        />
      )}

      {modal.kind === 'settings' && (
        <SettingsModal
          onClose={close}
          onChanged={() => void reloadSnapshot(true)}
          showBrokerSettings={canBroker}
          snapshot={snap}
        />
      )}

      {modal.kind === 'confirm' && (
        <ConfirmDialog
          title={modal.title}
          body={modal.body}
          onCancel={close}
          onConfirm={async () => {
            await modal.run();
            close();
          }}
        />
      )}
      </>
    </Suspense>
  );
}
