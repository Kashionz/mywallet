import { api } from '../api';
import BrokerBreakdown from '../components/BrokerBreakdown';
import DividendRewardsPanel from '../components/DividendRewardsPanel';
import DividendsTable from '../components/DividendsTable';
import MotionPanel from '../components/MotionPanel';
import SellEstimate from '../components/SellEstimate';
import StockTable from '../components/StockTable';
import { money } from '../format';
import type { Ledger } from '../hooks/useLedger';
import type {
  Dividend,
  DividendReward,
  DividendRewardsResponse,
  DividendsResponse,
} from '../types';
import type { PageProps } from './types';

interface Props extends PageProps {
  dividends: Ledger<DividendsResponse>;
  rewards: Ledger<DividendRewardsResponse>;
  /** 投資群組把持股與股息拆成兩個子分頁；省略 = 全部顯示 */
  section?: 'all' | 'holdings' | 'dividends';
}

export default function StocksPage({
  snap,
  canEdit,
  canBroker,
  canRemoteSync,
  apply,
  open,
  ask,
  handleConflict,
  dividends,
  rewards,
  section = 'all',
}: Props) {
  const totals = snap?.totals;
  // 沒有即時報價的持股：市值是用平均成本推的，損益必然是 0，要講清楚
  const estimated = (snap?.stocks ?? []).filter((s) => !s.hasLivePrice);
  const showHoldings = section !== 'dividends';
  const showDividends = section !== 'holdings';

  return (
    <>
      {showHoldings && (
      <MotionPanel className="glass panel" index={1}>
        <div className="panel-head">
          <h2>台股持股</h2>
          <span className="sub">
            {snap?.stocks.length ?? 0} 檔 · 市值 {money(totals?.stockMarketValue ?? 0)}
          </span>
          <span className="grow" />
          {canBroker && (
            <button className="btn" onClick={() => open({ kind: 'sync' })}>
              ⇅ 券商同步
            </button>
          )}
          {/* 遠端：憑證不在這裡，只能請那台電腦去查。文案要講清楚是「請」，
              不要讓人以為按下去這裡就連上券商了。 */}
          {!canBroker && canRemoteSync && (
            <button
              className="btn"
              disabled={snap?.freshness?.agent === 'offline'}
              title={
                snap?.freshness?.agent === 'offline'
                  ? '那台電腦目前沒有開機，指令送出去也沒人領'
                  : '下指令請那台電腦去跟券商查庫存'
              }
              onClick={() => open({ kind: 'sync' })}
            >
              ⇅ 請本機同步
            </button>
          )}
          {canEdit && (
            <button className="btn primary" onClick={() => open({ kind: 'stock', row: null })}>
              ＋ 新增持股
            </button>
          )}
        </div>
        <StockTable
          rows={snap?.stocks ?? []}
          total={totals?.total ?? 0}
          onEdit={canEdit ? (row) => open({ kind: 'stock', row }) : undefined}
          onDelete={
            canEdit
              ? (row) =>
                  ask(
                    '刪除持股',
                    `確定要刪除「${row.name} ${row.symbol}」嗎？此動作無法復原。`,
                    async () => {
                      try {
                        apply(await api.deleteStock(row.id, snap?.version));
                      } catch (e) {
                        if (await handleConflict(e)) return;
                        throw e;
                      }
                    },
                  )
              : undefined
          }
        />

        {/* 有幾檔取不到報價要講在前面 —— 這些檔的市值與損益都是估算的 */}
        {estimated.length > 0 && (
          <div className="notice info" style={{ marginTop: 12, marginBottom: 0 }}>
            {estimated.map((s) => s.symbol).join('、')} 取不到即時報價，市值以平均成本估算，
            未實現損益會顯示為 0。
          </div>
        )}
      </MotionPanel>
      )}

      {showDividends && (
      <div className="grid-2 even" style={showHoldings ? { marginTop: 16 } : undefined}>
        <MotionPanel className="glass panel" index={2}>
          <div className="panel-head">
            <h2>待領股息</h2>
            <span className="sub">
              {rewards.data
                ? `${rewards.data.summary.count} 筆 · ${money(rewards.data.summary.totalAmount)}`
                : '—'}
            </span>
            <span className="grow" />
            {canEdit && (
              <button className="btn primary" onClick={() => open({ kind: 'dividendReward' })}>
                ＋ 新增
              </button>
            )}
          </div>
          {rewards.notice && (
            <div className="notice ok" style={{ marginBottom: 12 }}>
              {rewards.notice}
            </div>
          )}
          {rewards.error && <div className="notice err">{rewards.error}</div>}
          <DividendRewardsPanel
            rows={rewards.data?.rewards ?? []}
            canEdit={canEdit}
            onClaim={
              canEdit
                ? (row: DividendReward) => open({ kind: 'dividendClaim', rewardId: row.id })
                : undefined
            }
            onDiscard={
              canEdit
                ? (row: DividendReward) =>
                    ask(
                      '丟棄待領',
                      `確定丟棄「${row.name || row.symbol} ${money(row.amount)}」？\n\n只從佇列移除，不會動到現金。`,
                      async () => {
                        await api.discardDividendReward(row.id);
                        rewards.setNotice('已丟棄待領。');
                        await rewards.reload();
                      },
                    )
                : undefined
            }
          />
        </MotionPanel>

        <MotionPanel className="glass panel" index={3}>
          <div className="panel-head">
            <h2>已領股息</h2>
            <span className="sub">
              {dividends.data
                ? `${dividends.data.summary.count} 筆 · ${money(dividends.data.summary.totalAmount)}`
                : '—'}
            </span>
          </div>
          {dividends.notice && (
            <div className="notice ok" style={{ marginBottom: 12 }}>
              {dividends.notice}
            </div>
          )}
          {dividends.error && <div className="notice err">{dividends.error}</div>}
          <DividendsTable
            rows={dividends.data?.dividends ?? []}
            onDelete={
              canEdit
                ? (row: Dividend) =>
                    ask(
                      '刪除股息紀錄',
                      `確定刪除 ${row.date}「${row.name} ${money(row.amount)}」？\n\n現金餘額與該檔累計已領股利都不會還原。`,
                      async () => {
                        await api.deleteDividend(row.id);
                        dividends.setNotice('已刪除紀錄（現金與累計已領股利未還原）。');
                        await dividends.reload();
                      },
                    )
                : undefined
            }
          />
        </MotionPanel>
      </div>
      )}

      {showHoldings && totals && (snap?.stocks.length ?? 0) > 0 && (
        <div className="grid-2 even">
          <BrokerBreakdown
            rows={snap?.stocks ?? []}
            onSync={canBroker || canRemoteSync ? () => open({ kind: 'sync' }) : undefined}
          />
          <SellEstimate t={totals} rows={snap?.stocks ?? []} />
        </div>
      )}
    </>
  );
}
