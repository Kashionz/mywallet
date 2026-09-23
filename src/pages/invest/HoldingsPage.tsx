import { useState } from 'react';
import { api } from '../../api';
import { useBrokerLabel } from '../../brokers';
import HoldingsTable from '../../components/HoldingsTable';
import MoreMenu, { type MoreItem } from '../../components/wb/MoreMenu';
import WbHero from '../../components/wb/WbHero';
import { pct, signed } from '../../format';
import { dayPlKnown, holdingViews, sortHoldings, trendOf, type HoldSort, type HoldSortKey } from '../../selectors/holdings';
import { holdingsMenu, syncState } from '../pageActions';
import type { PageProps } from '../types';
import AnimatedNumber from '../../components/AnimatedNumber';

interface Props extends PageProps {
  sort: HoldSort;
  onSort: (key: HoldSortKey) => void;
}

/** 同步庫存的按鈕（能不能按跟 ⋯ 的那一項同一份判斷：`syncState`） */
function SyncButton({ state, onClick }: { state: ReturnType<typeof syncState>; onClick: () => void }) {
  if (!state) return null;
  const { remote, disabled } = state;
  return (
    <button
      type="button"
      className="pill"
      disabled={disabled}
      title={
        remote
          ? disabled
            ? '那台電腦目前沒有開機，指令送出去也沒人領'
            : '下指令請那台電腦去跟券商查庫存'
          : '跟券商比對庫存，只會動該券商的批次'
      }
      onClick={onClick}
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
        <path d="M21 3v5h-5" />
      </svg>
      <span>{remote ? '請本機同步' : '同步庫存'}</span>
    </button>
  );
}

export default function HoldingsPage({
  snap,
  canEdit,
  canBroker,
  canRemoteSync,
  apply,
  open,
  ask,
  handleConflict,
  sort,
  onSort,
}: Props) {
  const brokerLabel = useBrokerLabel();
  const [showSell, setShowSell] = useState(false);
  if (!snap) return null;

  const t = snap.totals;
  // 沒有任何一檔有報價：後端加總出來的 0 是「不知道」（null ≠ 0）
  const dayKnown = dayPlKnown(snap.stocks);
  const views = holdingViews(snap, sortHoldings(snap.stocks, sort));
  const byId = (id: string) => snap.stocks.find((s) => s.id === id);

  const more: MoreItem[] = holdingsMenu({ snap, canEdit, canBroker, canRemoteSync, open, ask, apply, handleConflict }, [
    {
      key: 'sell',
      label: showSell ? '收起全部賣出試算' : '全部賣出試算',
      onSelect: () => setShowSell((v) => !v),
    },
  ]);

  const remove = (id: string) => {
    const row = byId(id);
    if (!row) return;
    ask('刪除持股', `確定要刪除「${row.name} ${row.symbol}」嗎？此動作無法復原。`, async () => {
      try {
        apply(await api.deleteStock(row.id, snap.version));
      } catch (e) {
        if (await handleConflict(e)) return;
        throw e;
      }
    });
  };

  return (
    <div className="wb-page">
      <WbHero
        eyebrow="投資 › 持股 · 市值"
        value={<AnimatedNumber value={t.stockMarketValue} />}
        kpis={[
          {
            key: 'pl',
            value: signed(t.unrealized),
            caption: (
              <>
                未實現 <span className="num">{pct(t.unrealizedPct)}</span>
              </>
            ),
            tone: trendOf(t.unrealized),
          },
          dayKnown
            ? {
                key: 'day',
                value: signed(t.dayPl),
                caption: (
                  <>
                    今日 <span className="num">{pct(t.dayPlPct)}</span>
                  </>
                ),
                tone: trendOf(t.dayPl),
              }
            : { key: 'day', value: '—', caption: '今日', tone: 'flat' },
        ]}
        actions={
          <>
            <MoreMenu items={more} />
            <SyncButton
              state={syncState({ snap, canBroker, canRemoteSync })}
              onClick={() => open({ kind: 'sync' })}
            />
            {canEdit && (
              <button type="button" className="pill primary" onClick={() => open({ kind: 'record', tab: 'trade' })}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 5.5v13M5.5 12h13" />
                </svg>
                <span>新增交易</span>
              </button>
            )}
          </>
        }
      />
      <HoldingsTable
        snap={snap}
        views={views}
        sort={sort}
        onSort={onSort}
        brokerLabel={brokerLabel}
        onEdit={canEdit ? (id) => open({ kind: 'stock', row: byId(id) ?? null }) : undefined}
        onDelete={canEdit ? remove : undefined}
        showSell={showSell}
        onToggleSell={() => setShowSell((v) => !v)}
      />
    </div>
  );
}
