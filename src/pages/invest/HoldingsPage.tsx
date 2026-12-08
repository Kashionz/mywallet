import { useState } from 'react';
import HoldingsTable from '../../components/HoldingsTable';
import MoreMenu, { type MoreItem } from '../../components/wb/MoreMenu';
import PageSummary, { type SummaryStat } from '../../components/wb/PageSummary';
import { pct, twdMoney, twdSigned } from '../../format';
import { dayPlKnown, holdingCostTotals, holdingViews, sortHoldings, trendOf, type HoldSort, type HoldSortKey } from '../../selectors/holdings';
import { holdingsMenu, syncState } from '../pageActions';
import type { PageProps } from '../types';
import AnimatedNumber from '../../components/AnimatedNumber';
import { HoldingMasked } from '../../components/TotalsPrivacy';
import { useHoldingAmountsHidden } from '../../privacy';
import { PlusGlyph } from '../../navIcons';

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
          : '比對永豐股票或幣安現貨庫存，只會動選取來源的批次'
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
  const [showSell, setShowSell] = useState(false);
  const hideAmounts = useHoldingAmountsHidden();
  if (!snap) return null;

  const t = snap.totals;
  const pl = holdingCostTotals(snap);
  const views = holdingViews(snap, sortHoldings(snap.stocks, sort));

  const more: MoreItem[] = holdingsMenu(
    { snap, canEdit, canBroker, canRemoteSync, open, ask, apply, handleConflict },
    [
      {
        key: 'sell',
        label: showSell ? '收起全部賣出試算' : '全部賣出試算',
        onSelect: () => setShowSell((v) => !v),
      },
    ],
    // 「新增持股」是 hero 的鈕，選單不重複放
    { withAdd: false },
  );

  // 設定「持股只看 %」：金額換成報酬率，說明不再重複一次 %
  const plStat: SummaryStat = {
    key: 'pl',
    caption: hideAmounts ? '未實現損益' : <>未實現損益 <span className="num">{pct(pl.pct)}</span></>,
    value: hideAmounts ? pct(pl.pct) : twdSigned(pl.amount),
    tone: trendOf(hideAmounts ? pl.pct : pl.amount),
    title: '（今日現價 − 買進成本）× 股數；不含股息與費稅',
  };
  const dayKnown = dayPlKnown(snap.stocks) && snap.stocks.length > 0;
  const dayStat: SummaryStat = {
    key: 'day',
    caption: dayKnown && !hideAmounts ? <>今日 <span className="num">{pct(t.dayPlPct)}</span></> : '今日',
    value: !dayKnown ? '—' : hideAmounts ? pct(t.dayPlPct) : twdSigned(t.dayPl),
    tone: dayKnown ? trendOf(t.dayPl) : undefined,
  };
  const divStat: SummaryStat = {
    key: 'div',
    caption: '累計已領息',
    value: twdMoney(t.dividends),
    title: '各檔持有期間已入帳的現金股利合計',
  };

  return (
    <div className="wb-page iv-page iv-holdings">
      <PageSummary
        maskValue
        label="持股市值"
        value={
          <HoldingMasked>
            <AnimatedNumber value={t.stockMarketValue} delta />
          </HoldingMasked>
        }
        stats={[plStat, dayStat, divStat]}
        actions={
          <>
            <MoreMenu items={more} />
            <SyncButton
              state={syncState({ snap, canBroker, canRemoteSync })}
              onClick={() => open({ kind: 'sync' })}
            />
            {canEdit && (
              <button type="button" className="pill primary" onClick={() => open({ kind: 'stock', row: null })}>
                <PlusGlyph strokeWidth={2.1} />
                <span>新增持股</span>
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
        canEdit={canEdit}
        onOpenRow={(id) => open({ kind: 'stockDetail', stockId: id })}
        showSell={showSell}
        onToggleSell={() => setShowSell((v) => !v)}
      />
    </div>
  );
}
