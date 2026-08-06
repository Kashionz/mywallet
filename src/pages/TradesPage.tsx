import { api } from '../api';
import MotionPanel from '../components/MotionPanel';
import TradesTable from '../components/TradesTable';
import { money, pctParen, signed, trendClass } from '../format';
import type { Ledger } from '../hooks/useLedger';
import type { Trade, TradesResponse } from '../types';
import type { PageProps } from './types';

interface Props extends PageProps {
  trades: Ledger<TradesResponse>;
}

export default function TradesPage({ canEdit, open, ask, handleConflict, trades }: Props) {
  const data = trades.data;

  return (
    <MotionPanel className="glass panel" index={7}>
      <div className="panel-head">
        <h2>交易紀錄</h2>
        <span className="sub">{data ? `${data.summary.count} 筆 · 手動記錄` : '手動記錄'}</span>
        <span className="grow" />
        {canEdit && (
          <button className="btn primary" onClick={() => open({ kind: 'trade' })}>
            ＋ 記一筆交易
          </button>
        )}
      </div>

      {trades.notice && <div className="notice info">{trades.notice}</div>}
      {trades.error && <div className="notice err">{trades.error}</div>}

      <TradesTable
        rows={data?.trades ?? []}
        onEdit={canEdit ? (row: Trade) => open({ kind: 'trade', row }) : undefined}
        onDelete={
          canEdit
            ? (row: Trade) =>
                ask(
                  '刪除交易紀錄',
                  `確定要刪除 ${row.date}「${row.name} ${row.symbol}」這筆${
                    row.side === 'buy' ? '買進' : '賣出'
                  }嗎？\n\n持倉與現金都不會跟著還原 —— 記錯請用「編輯」或自行到持股／現金頁調整。`,
                  async () => {
                    try {
                      await api.deleteTrade(row.id);
                      trades.setNotice('');
                      await trades.reload();
                    } catch (e) {
                      if (await handleConflict(e)) return;
                      throw e;
                    }
                  },
                )
            : undefined
        }
      />

      {data && data.summary.count > 0 && (
        <dl className="stat-strip">
          <div>
            <dt>已實現損益（累計）</dt>
            <dd className={trendClass(data.summary.realized)}>
              {signed(data.summary.realized)}
              {data.summary.realizedPct != null && (
                <span className="pct-in"> {pctParen(data.summary.realizedPct)}</span>
              )}
            </dd>
          </div>
          <div>
            <dt>{data.summary.year} 年已實現</dt>
            <dd className={trendClass(data.summary.realizedYtd)}>
              {signed(data.summary.realizedYtd)}
              {data.summary.realizedYtdPct != null && (
                <span className="pct-in"> {pctParen(data.summary.realizedYtdPct)}</span>
              )}
            </dd>
          </div>
          <div>
            <dt>買進 ／ 賣出</dt>
            <dd>
              {data.summary.buys} ／ {data.summary.sells} 筆
            </dd>
          </div>
          <div>
            <dt>累計手續費</dt>
            <dd>{money(data.summary.feeTotal)}</dd>
          </div>
          <div>
            <dt>累計交易稅</dt>
            <dd>{money(data.summary.taxTotal)}</dd>
          </div>
        </dl>
      )}

      {/* 報酬% 分母是賣出部位的成本合計，講清楚不含什麼 */}
      {data && data.summary.sells > 0 && (
        <div className="notice info" style={{ marginTop: 12, marginBottom: 0 }}>
          已實現損益只涵蓋這份清單裡的賣出；報酬率 = 已實現 ÷ 賣出部位成本（股數 ×
          成本價）。已扣賣出手續費與交易稅，但不含當初買進手續費，也不含股利。
        </div>
      )}
    </MotionPanel>
  );
}
