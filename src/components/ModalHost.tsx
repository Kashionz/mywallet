import { lazy, Suspense, useRef } from 'react';
import { api } from '../api';
import { qtyLabel, twdMoney } from '../format';
import type { Ledger } from '../hooks/useLedger';
import type { Pending } from '../modalTypes';
import { isInvestSheet } from '../pages/invest/parts/sheetKinds';
import CloseNow from './CloseNow';
import { tradeNotice } from './record/notices';
import type {
  DividendRewardsResponse,
  DividendsResponse,
  ExpensesResponse,
  IncomesResponse,
  RecurringExpensesResponse,
  FxTransfersResponse,
  RepaymentsResponse,
  Snapshot,
  TradesResponse,
} from '../types';

const CashModal = lazy(() => import('./CashModal'));
const CashSyncModal = lazy(() => import('./CashSyncModal'));
const TdccReconcileModal = lazy(() => import('./TdccReconcileModal'));
const CardTransactionsModal = lazy(() => import('./CardTransactionsModal'));
const CategoriesModal = lazy(() => import('../pages/flow/parts/CategoriesModal'));
const ConfirmDialog = lazy(() => import('./ConfirmDialog'));
const DividendClaimModal = lazy(() => import('./DividendClaimModal'));
const DividendRewardModal = lazy(() => import('./DividendRewardModal'));
const ExpensePayModal = lazy(() => import('./ExpensePayModal'));
const IncomeReceiveModal = lazy(() => import('./IncomeReceiveModal'));
const RecurringIncomeModal = lazy(() => import('./RecurringIncomeModal'));
const RecurringExpenseModal = lazy(() => import('./RecurringExpenseModal'));
const FxModal = lazy(() => import('./FxModal'));
const LiabilityModal = lazy(() => import('./LiabilityModal'));
const RepaymentModal = lazy(() => import('./RepaymentModal'));
const StockDetailSheet = lazy(() => import('./StockDetailSheet'));
const StockModal = lazy(() => import('./StockModal'));
const SplitModal = lazy(() => import('./SplitModal'));
const SyncModal = lazy(() => import('./SyncModal'));
const BinanceSyncModal = lazy(() => import('./BinanceSyncModal'));
const TargetsModal = lazy(() => import('./TargetsModal'));
const RecordModal = lazy(() => import('./record/RecordModal'));
const InvestSheet = lazy(() => import('../pages/invest/parts/InvestSheet'));

/**
 * 會寫入的視窗（記一筆另外在下面擋）。同步不在這裡：它看的是 canBroker／remoteSync，
 * 不是 edit。
 */
const WRITE_KINDS: ReadonlySet<NonNullable<Pending>['kind']> = new Set([
  'stock',
  'split',
  'cash',
  'targets',
  'fx',
  'liability',
  'repayment',
  'dividendReward',
  'dividendClaim',
  'incomeRule',
  'incomeReceive',
  'expenseRule',
  'expensePay',
  'expenseCategories',
]);

interface Props {
  modal: Pending;
  snap: Snapshot | null;
  canBroker: boolean;
  canEdit: boolean;
  /** 從一個 modal 轉開另一個（個股明細 → 記一筆／編輯／刪除確認） */
  open: (modal: Pending) => void;
  /**
   * 殼層層級的提示（右下角）。記帳入口現在散在好幾頁（窄軌 ＋、持股、帳戶、
   * 手機明細），存完不能再把人帶去交易紀錄頁才看得到結果。
   */
  notify: (text: string) => void;
  close: () => void;
  apply: (snap: Snapshot) => void;
  handleConflict: (e: unknown) => Promise<boolean>;
  reloadSnapshot: (force?: boolean) => Promise<void>;
  trades: Ledger<TradesResponse>;
  fx: Ledger<FxTransfersResponse>;
  repayments: Ledger<RepaymentsResponse>;
  dividends: Ledger<DividendsResponse>;
  rewards: Ledger<DividendRewardsResponse>;
  expenses: Ledger<ExpensesResponse>;
  incomes: Ledger<IncomesResponse>;
  recurringExpenses: Ledger<RecurringExpensesResponse>;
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
  canEdit,
  open,
  notify,
  close,
  apply,
  handleConflict,
  reloadSnapshot,
  trades,
  fx,
  repayments,
  dividends,
  rewards,
  expenses,
  incomes,
  recurringExpenses,
}: Props) {
  // 目前開著的是哪一個（寫入失敗時用來判斷：發起存檔的那個表單還在不在）
  const current = useRef(modal);
  current.current = modal;
  if (!modal) return null;
  // 唯讀（edit:false）時會寫入的視窗不該開得起來；入口都有擋，這裡再擋一次
  if (!canEdit && WRITE_KINDS.has(modal.kind)) return <CloseNow close={close} />;

  /**
   * 寫入失敗的統一出口。409 照舊交給 `handleConflict`（它自己會提示重新整理）。
   *
   * 其餘錯誤**往上丟**，讓還開著的表單把錯誤畫在自己裡面。表單要是在送出中被
   * Esc／點外面關掉了（Esc 與遮罩關閉是 Modal 的硬規定，不能為了這件事擋掉），
   * `setErr` 會落在已經卸掉的樹上 —— 那時才改由殼層的提示講。表單還開著就不送
   * 殼層提示：同一句話會畫兩次，而且手機上提示就疊在表單的錯誤上面。
   */
  const started = modal;
  const formStillOpen = () =>
    current.current === started &&
    typeof document !== 'undefined' &&
    document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]') !== null;
  const writeFailed = async (e: unknown): Promise<void> => {
    if (await handleConflict(e)) return;
    if (!formStillOpen()) notify(e instanceof Error && e.message ? e.message : '儲存失敗');
    throw e;
  };

  const claimReward =
    modal.kind === 'dividendClaim'
      ? (rewards.data?.rewards ?? []).find((r) => r.id === modal.rewardId)
      : undefined;

  return (
    <Suspense fallback={null}>
      <>
      {modal.kind === 'stockDetail' &&
        snap &&
        (() => {
          const row = snap.stocks.find((s) => s.id === modal.stockId);
          // 開著的時候這檔被同步或別的裝置移除了：正常關掉，不要留一個看不到的 modal
          if (!row) return <CloseNow close={close} />;
          return (
            <StockDetailSheet
              row={row}
              snap={snap}
              canEdit={canEdit}
              onClose={close}
              onTrade={(side) => open({ kind: 'record', tab: 'trade', preset: { side, symbol: row.symbol } })}
              // 編輯／刪除取代這張明細；按「取消」要回到明細，不是整個關掉
              onEdit={() => open({ kind: 'stock', row, back: { kind: 'stockDetail', stockId: row.id } })}
              onSplit={() => open({ kind: 'split', row, back: { kind: 'stockDetail', stockId: row.id } })}
              onDelete={() =>
                open({
                  kind: 'confirm',
                  title: '刪除持股',
                  body: `「${row.name} ${row.symbol}」與它的所有批次會一起刪除。\n\n刪除後無法復原。`,
                  back: { kind: 'stockDetail', stockId: row.id },
                  run: async () => {
                    try {
                      apply(await api.deleteStock(row.id, snap.version));
                    } catch (e) {
                      await writeFailed(e);
                    }
                  },
                })
              }
            />
          );
        })()}

      {modal.kind === 'stock' && (
        <StockModal
          row={modal.row}
          // 從個股明細開的：取消回到明細（存檔成功走下面的 close()）
          onClose={modal.back ? () => open(modal.back!) : close}
          onSave={async (payload) => {
            try {
              const ver = snap?.version;
              const next = modal.row
                ? await api.updateStock(modal.row.id, payload, ver)
                : await api.createStock(payload, ver);
              apply(next);
              close();
            } catch (e) {
              await writeFailed(e);
            }
          }}
        />
      )}

      {modal.kind === 'split' && (
        <SplitModal
          row={modal.row}
          onClose={modal.back ? () => open(modal.back!) : close}
          onSave={async (ratio) => {
            try {
              const before = modal.row;
              const next = await api.splitStock(before.id, ratio, snap?.version);
              apply(next);
              // 換算結果以後端回的快照為準，前端只負責講出來
              const after = next.stocks.find((s) => s.id === before.id);
              notify(
                after
                  ? `${before.symbol} 已依 ${ratio.ratioFrom} → ${ratio.ratioTo} 調整：${qtyLabel(before.shares, before)} → ${qtyLabel(after.shares, after)}`
                  : `${before.symbol} 已依 ${ratio.ratioFrom} → ${ratio.ratioTo} 調整`,
              );
              // 回到個股明細看調整後的批次
              if (modal.back) open(modal.back);
              else close();
            } catch (e) {
              await writeFailed(e);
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
              await writeFailed(e);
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
              await writeFailed(e);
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
              await writeFailed(e);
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
              await writeFailed(e);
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
              await writeFailed(e);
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
            try {
              await api.createDividendReward(payload);
              rewards.setNotice('已加入待領。入帳時點「領取」選帳戶即可。');
              await rewards.reload();
              close();
            } catch (e) {
              await writeFailed(e);
            }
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
                inst ? `已領取 ${twdMoney(amt)} → ${inst}` : `已領取 ${twdMoney(amt)}`,
              );
              dividends.setNotice('');
              await rewards.reload();
              await dividends.reload();
              close();
            } catch (e) {
              await writeFailed(e);
            }
          }}
        />
      )}

      {(modal.kind === 'record' || modal.kind === 'expense') &&
        // 唯讀（edit:false）時不該開得起來；入口都有擋，這裡再擋一次
        (!canEdit ? (
          <CloseNow close={close} />
        ) : (
          <RecordModal
            tab={modal.kind === 'record' ? (modal.tab ?? 'trade') : 'expense'}
            editExpense={modal.kind === 'expense' ? modal.row : null}
            preset={modal.kind === 'record' ? modal.preset : undefined}
            stocks={snap?.stocks ?? []}
            cash={snap?.cash ?? []}
            // null ≠ 空清單：支出流水帳還在讀或讀失敗時，分類欄要講出來、給重試
            categories={expenses.data?.categories ?? null}
            categoriesError={expenses.error}
            onRetryCategories={() => void expenses.reload()}
            expenses={expenses.data?.expenses ?? []}
            onClose={close}
            onSaveTrade={async (payload) => {
              try {
                const next = await api.createTrade(payload, snap?.version);
                apply(next);

                // 賣光一批、甚至整檔被移除，都是「按了記錄」的連帶後果。
                // 使用者不會預期記一筆帳會讓某檔從清單上消失，所以要明說。
                const text = tradeNotice(next.tradeResult);
                trades.setNotice(text);
                notify(text);

                await trades.reload();
                close();
              } catch (e) {
                await writeFailed(e);
              }
            }}
            onSaveExpense={async (payload, opts) => {
              const editing = modal.kind === 'expense' ? modal.row : null;
              try {
                // 用「＋」新打的消費分類先加進分類清單（已存在時後端不重複加），
                // 這樣下次記帳、固定支出、管理分類都看得到；失敗就整筆不送，不留半套
                if (opts?.addCategory) await api.createExpenseCategory(String(payload.category));
                if (editing?.id) await api.updateExpense(editing.id, payload);
                else await api.createExpense(payload);
              } catch (e) {
                await writeFailed(e);
                return;
              }
              const income = payload.kind === 'income';
              const text = editing?.id
                ? income
                  ? '已更新收入。'
                  : '已更新支出。'
                : income
                  ? '已新增收入；現金餘額未變更。'
                  : '已新增支出；現金餘額未變更。';
              expenses.setNotice(text);
              notify(text);
              await expenses.reload();
              close();
            }}
          />
        ))}

      {modal.kind === 'expenseCategories' && <CategoriesModal expenses={expenses} onClose={close} />}

      {modal.kind === 'incomeRule' && (
        <RecurringIncomeModal
          row={modal.row}
          categories={incomes.data?.categories ?? ['薪資', '租金', '年金', '津貼', '其他']}
          onClose={close}
          onSave={async (payload) => {
            try {
              if (modal.row?.id) await api.updateRecurringIncome(modal.row.id, payload);
              else await api.createRecurringIncome(payload);
              incomes.setNotice(modal.row?.id ? '已更新固定收入。' : '已新增固定收入。');
              await incomes.reload();
              close();
            } catch (e) {
              await writeFailed(e);
            }
          }}
        />
      )}

      {modal.kind === 'incomeReceive' && (
        <IncomeReceiveModal
          rule={modal.rule}
          period={modal.period}
          row={modal.row}
          onClose={close}
          onSave={async (payload) => {
            try {
              if (modal.row) await api.updateIncomeOccurrence(modal.row.id, payload);
              else if (modal.rule && modal.period) await api.receiveIncome(modal.rule.id, modal.period, payload);
              incomes.setNotice(modal.row ? '已更新收入流水。' : '已確認收到收入；現金餘額未變更。');
              await incomes.reload();
              close();
            } catch (e) {
              await writeFailed(e);
            }
          }}
        />
      )}

      {modal.kind === 'expenseRule' && (
        <RecurringExpenseModal
          row={modal.row}
          // 使用者自己維護的消費分類優先：固定支出端點回的是後端寫死的預設清單，
          // 用它的話「管理分類」新增的分類永遠不會出現在建議裡
          categories={expenses.data?.categories ?? recurringExpenses.data?.categories ?? ['房租居住', '其他']}
          onClose={close}
          onSave={async (payload) => {
            try {
              if (modal.row?.id) await api.updateRecurringExpense(modal.row.id, payload);
              else await api.createRecurringExpense(payload);
              recurringExpenses.setNotice(modal.row?.id ? '已更新固定支出。' : '已新增固定支出。');
              await recurringExpenses.reload();
              close();
            } catch (e) {
              await writeFailed(e);
            }
          }}
        />
      )}

      {modal.kind === 'expensePay' && (
        <ExpensePayModal
          rule={modal.rule}
          period={modal.period}
          row={modal.row}
          onClose={close}
          onSave={async (payload) => {
            try {
              if (modal.row) await api.updateExpenseOccurrence(modal.row.id, payload);
              else if (modal.rule && modal.period) await api.payRecurringExpense(modal.rule.id, modal.period, payload);
              recurringExpenses.setNotice(modal.row ? '已更新固定支出流水。' : '已確認支付；現金餘額未變更。');
              await recurringExpenses.reload();
              close();
            } catch (e) {
              await writeFailed(e);
            }
          }}
        />
      )}

      {modal.kind === 'sync' && (
        modal.source === 'binance' ? (
          (canBroker || snap?.capabilities?.remoteSyncTools) && canEdit ? (
            <BinanceSyncModal
              remote={!canBroker}
              version={snap?.version}
              connection={snap?.connection}
              onSourceChange={(source) => open({ kind: 'sync', source })}
              onOpenSettings={canBroker ? () => open({ kind: 'settings', view: 'binance' }) : undefined}
              onClose={close}
              onApplied={apply}
            />
          ) : <CloseNow close={close} />
        ) : (
          <SyncModal
            provider={modal.source}
            connection={snap?.connection}
            remote={!canBroker}
            onSourceChange={(canBroker || snap?.capabilities?.remoteSyncTools) && canEdit ? (source) => open({ kind: 'sync', source }) : undefined}
            onLogin={canBroker ? () => open({ kind: 'settings', view: 'connection' }) : undefined}
            onClose={close}
            onApplied={(next) => apply(next)}
          />
        )
      )}

      {modal.kind === 'cashSync' &&
        // 來源憑證只在本機（跟券商同步一樣看 canBroker）；雲端 snapshot 也沒有 cashLinks
        (!canBroker && !snap?.capabilities?.remoteSyncTools ? (
          <CloseNow close={close} />
        ) : (
          <CashSyncModal
            remote={!canBroker}
            version={snap?.version}
            target={modal.target}
            liabilityLinks={snap?.liabilityLinks}
            onClose={close}
            onApplied={(next) => apply(next)}
          />
        ))}

      {modal.kind === 'cardTransactions' &&
        // 明細只存在本機（跟同步帳戶一樣看 canBroker）
        (!canBroker && !snap?.capabilities?.remoteSyncTools ? (
          <CloseNow close={close} />
        ) : (
          <CardTransactionsModal
            remote={!canBroker}
            liability={snap?.liabilities?.find((l) => l.id === modal.liabilityId) ?? null}
            onClose={close}
            onOpenCashSync={() => open({ kind: 'cashSync', target: 'liabilities' })}
            onImported={() => { void expenses.reload(); void reloadSnapshot(); }}
          />
        ))}

      {modal.kind === 'tdccReconcile' &&
        (!canBroker && !snap?.capabilities?.remoteSyncTools ? <CloseNow close={close} /> : <TdccReconcileModal remote={!canBroker} onClose={close} />)}

      {isInvestSheet(modal) && (
        <InvestSheet
          modal={modal}
          snap={snap}
          canEdit={canEdit}
          open={open}
          close={close}
          handleConflict={handleConflict}
          trades={trades}
          dividends={dividends}
          rewards={rewards}
        />
      )}

      {modal.kind === 'confirm' && (
        <ConfirmDialog
          title={modal.title}
          body={modal.body}
          confirmLabel={modal.confirmLabel}
          // 關閉交給 ConfirmDialog 自己（退場結束後才 onCancel／onAfterConfirm），
          // 這裡收掉的話會跳過退場、焦點也回不到原本那顆鈕。
          // 從明細開的確認框：取消回到那張明細；確定之後照常關（那一列多半已經刪了）
          onCancel={modal.back ? () => open(modal.back!) : close}
          onAfterConfirm={close}
          onConfirm={() => modal.run()}
        />
      )}
      </>
    </Suspense>
  );
}
