import { api } from '../api';
import DueNotice from '../components/DueNotice';
import LiabilityTable from '../components/LiabilityTable';
import MotionPanel from '../components/MotionPanel';
import RepaymentTable from '../components/RepaymentTable';
import { money } from '../format';
import type { Ledger } from '../hooks/useLedger';
import type { RepaymentsResponse } from '../types';
import type { PageProps } from './types';

interface Props extends PageProps {
  repayments: Ledger<RepaymentsResponse>;
  /** 刪除還款之後要重新拉整份 snapshot（負債餘額變了） */
  reloadSnapshot: () => Promise<void>;
  onError: (message: string) => void;
}

/**
 * 負債與還款。
 *
 * **這一頁的任何東西都不套 `--up` / `--down`** —— 那是漲跌慣例，負債是中性
 * 資訊。欠得多不是「跌」。
 */
export default function LiabilitiesPage({
  snap,
  canEdit,
  apply,
  open,
  ask,
  handleConflict,
  repayments,
  reloadSnapshot,
  onError,
}: Props) {
  const totals = snap?.totals;

  return (
    <>
      <DueNotice
        rows={snap?.liabilities ?? []}
        onPay={
          canEdit
            ? (l) =>
                open({
                  kind: 'repayment',
                  preset: { liabilityId: l.id, amount: l.due.suggested ?? 0 },
                })
            : undefined
        }
        onDismiss={
          canEdit
            ? async (l) => {
                if (!l.due.dueDate) return;
                try {
                  apply(
                    await api.updateLiability(
                      l.id,
                      {
                        kind: l.kind,
                        institution: l.institution,
                        currency: l.currency,
                        balance: l.balance,
                        rate: l.rate,
                        monthlyPayment: l.monthlyPayment,
                        dueDay: l.dueDay,
                        cashId: l.cashId,
                        dueAckDate: l.due.dueDate,
                        note: l.note,
                      },
                      snap?.version,
                    ),
                  );
                } catch (e) {
                  if (await handleConflict(e)) return;
                  onError(e instanceof Error ? e.message : '忽略本期失敗');
                }
              }
            : undefined
        }
      />

      <MotionPanel className="glass panel" index={4}>
        <div className="panel-head">
          <h2>負債</h2>
          <span className="sub">
            合計 {money(totals?.liabilities ?? 0)}
            {totals ? ` · 淨資產 ${money(totals.netWorth)}` : ''}
          </span>
          <span className="grow" />
          {canEdit && (
            <button className="btn primary" onClick={() => open({ kind: 'liability', row: null })}>
              ＋ 新增負債
            </button>
          )}
        </div>
        <LiabilityTable
          rows={snap?.liabilities ?? []}
          cash={snap?.cash ?? []}
          onEdit={canEdit ? (row) => open({ kind: 'liability', row }) : undefined}
          onDelete={
            canEdit
              ? (row) =>
                  ask(
                    '刪除負債',
                    `確定要刪除「${row.institution}」嗎？\n\n既有的還款紀錄會保留。`,
                    async () => {
                      try {
                        apply(await api.deleteLiability(row.id, snap?.version));
                      } catch (e) {
                        if (await handleConflict(e)) return;
                        throw e;
                      }
                    },
                  )
              : undefined
          }
        />
      </MotionPanel>

      <MotionPanel className="glass panel" style={{ marginTop: 16 }} index={5}>
        <div className="panel-head">
          <h2>還款紀錄</h2>
          <span className="sub">
            {repayments.data ? `${repayments.data.summary.count} 筆` : '手動記錄'}
          </span>
          <span className="grow" />
          {canEdit && (
            <button className="btn primary" onClick={() => open({ kind: 'repayment', row: null })}>
              ＋ 記一筆還款
            </button>
          )}
        </div>
        {repayments.notice && <div className="notice info">{repayments.notice}</div>}
        {repayments.error && <div className="notice err">{repayments.error}</div>}
        <RepaymentTable
          rows={repayments.data?.repayments ?? []}
          onEdit={canEdit ? (row) => open({ kind: 'repayment', row }) : undefined}
          onDelete={
            canEdit
              ? (row) =>
                  ask(
                    '刪除還款紀錄',
                    `確定刪除 ${row.date}「${row.liabilityName} ${money(row.amount)} ${row.currency}」？\n\n現金餘額與負債餘額都不會跟著還原。`,
                    async () => {
                      try {
                        await api.deleteRepayment(row.id);
                        repayments.setNotice('');
                        await repayments.reload();
                        await reloadSnapshot();
                      } catch (e) {
                        if (await handleConflict(e)) return;
                        throw e;
                      }
                    },
                  )
              : undefined
          }
        />
      </MotionPanel>
    </>
  );
}
