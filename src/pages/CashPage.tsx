import { api } from '../api';
import CashTable from '../components/CashTable';
import FxTable from '../components/FxTable';
import MotionPanel from '../components/MotionPanel';
import { money } from '../format';
import type { Ledger } from '../hooks/useLedger';
import type { FxTransfersResponse } from '../types';
import type { PageProps } from './types';

interface Props extends PageProps {
  fx: Ledger<FxTransfersResponse>;
}

export default function CashPage({
  snap,
  canEdit,
  apply,
  open,
  ask,
  handleConflict,
  fx,
}: Props) {
  const totals = snap?.totals;

  // 幣別小計。同一幣別可能散在好幾家銀行，這裡併回去看總部位。
  const currencyTotals = Object.values(
    (snap?.cash ?? []).reduce<Record<string, { currency: string; amount: number; rate: number }>>(
      (acc, c) => {
        const hit = acc[c.currency] ?? { currency: c.currency, amount: 0, rate: c.rate };
        hit.amount += c.amount;
        acc[c.currency] = hit;
        return acc;
      },
      {},
    ),
  ).sort((a, b) => (a.currency === 'TWD' ? -1 : b.currency === 'TWD' ? 1 : 0));

  return (
    <>
      <MotionPanel className="glass panel" index={2}>
        <div className="panel-head">
          <h2>現金帳戶</h2>
          <span className="sub">
            合計 {money(totals?.cashTwd ?? 0)}
            {snap?.fx.source === 'fallback' && ' · 匯率為備援值'}
          </span>
          <span className="grow" />
          {canEdit && (
            <button className="btn primary" onClick={() => open({ kind: 'cash', row: null })}>
              ＋ 新增帳戶
            </button>
          )}
        </div>
        <CashTable
          rows={snap?.cash ?? []}
          total={totals?.total ?? 0}
          onEdit={canEdit ? (row) => open({ kind: 'cash', row }) : undefined}
          onDelete={
            canEdit
              ? (row) =>
                  ask('刪除帳戶', `確定要刪除「${row.institution} ${row.currency}」嗎？`, async () => {
                    try {
                      apply(await api.deleteCash(row.id, snap?.version));
                    } catch (e) {
                      if (await handleConflict(e)) return;
                      throw e;
                    }
                  })
              : undefined
          }
        />

        {totals && (snap?.cash.length ?? 0) > 0 && (
          <dl className="stat-strip">
            <div>
              <dt>合計 TWD</dt>
              <dd>{money(totals.cashTwd)}</dd>
            </div>
            {currencyTotals.map((c) => (
              <div key={c.currency}>
                <dt>
                  {c.currency}
                  {c.currency !== 'TWD' && ` · ${c.rate.toFixed(3)}`}
                </dt>
                <dd>{money(c.amount)}</dd>
              </div>
            ))}
            <div>
              <dt>佔總資產</dt>
              <dd>
                {totals.total > 0 ? ((totals.cashTwd / totals.total) * 100).toFixed(1) : '0.0'}%
              </dd>
            </div>
          </dl>
        )}
      </MotionPanel>

      <MotionPanel className="glass panel" style={{ marginTop: 16 }} index={3}>
        <div className="panel-head">
          <h2>換匯／轉帳紀錄</h2>
          <span className="sub">{fx.data ? `${fx.data.summary.count} 筆` : '手動記錄'}</span>
          <span className="grow" />
          {canEdit && (
            <button className="btn primary" onClick={() => open({ kind: 'fx' })}>
              ＋ 記一筆換匯
            </button>
          )}
        </div>
        {fx.notice && <div className="notice info">{fx.notice}</div>}
        {fx.error && <div className="notice err">{fx.error}</div>}
        <FxTable
          rows={fx.data?.transfers ?? []}
          onEdit={canEdit ? (row) => open({ kind: 'fx', row }) : undefined}
          onDelete={
            canEdit
              ? (row) =>
                  ask(
                    '刪除換匯紀錄',
                    `確定刪除 ${row.date}「${row.fromAmount} ${row.fromCurrency} → ${row.toAmount} ${row.toCurrency}」？\n\n現金餘額不會跟著還原。`,
                    async () => {
                      try {
                        await api.deleteFx(row.id);
                        fx.setNotice('');
                        await fx.reload();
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
