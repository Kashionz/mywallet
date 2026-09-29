import { holdingTwdMoney, holdingTwdSigned, pct, signed, twdMoney, twdSigned } from '../../format';
import { holdingDayPlPct, sortHoldings, trendOf, type HoldSort } from '../../selectors/holdings';
import type { PageProps } from '../types';

interface Props extends PageProps {
  sort: HoldSort;
}

/**
 * 手機 投資 › 持股：首欄凍結的四欄表，不橫捲（92 + 78/80/64 剛好塞進卡片）。
 * 其餘欄位（股數、均價、現價、7 日、批次）點一列開底部的個股明細。
 */
export default function MobileHoldings({ snap, open, sort }: Props) {
  if (!snap) return null;
  const rows = sortHoldings(snap.stocks, sort);

  return (
    <section className="m-card mh" aria-label="持股">
      <div className="mh-head" aria-hidden="true">
        <span className="mh-freeze">股票</span>
        <span className="mh-cols">
          <span>市值</span>
          <span>未實現</span>
          <span>今日損益</span>
        </span>
      </div>
      <div className="mh-body">
        {rows.length === 0 && <div className="wb-empty">還沒有持股。</div>}
        {rows.map((r) => (
          <button
            key={r.id}
            type="button"
            className="mh-row"
            data-focus-key={`stock:${r.id}`}
            onClick={() => open({ kind: 'stockDetail', stockId: r.id })}
            aria-label={`${r.symbol} ${r.name} 明細：市值 ${holdingTwdMoney(r.marketValue)}，未實現 ${holdingTwdSigned(r.unrealized)}，今日損益 ${holdingTwdSigned(r.dayPl)}${r.dayPl === null ? '' : `（${pct(holdingDayPlPct(r))}）`}`}
          >
            <span className="mh-freeze">
              <span className="code">{r.symbol}</span>
              <span className="name">{r.name}</span>
            </span>
            <span className="mh-cols">
              <span className="mv">{twdMoney(r.marketValue)}</span>
              <span className={`pl ${trendOf(r.unrealized)}`}>{twdSigned(r.unrealized)}</span>
              <span className={`day ${trendOf(r.dayPl)}`}>
                {r.dayPl === null ? '—' : <><span className="unit" aria-hidden="true">NT$</span><span aria-hidden="true">{signed(r.dayPl)}</span><span className="pp" aria-hidden="true">{pct(holdingDayPlPct(r))}</span></>}
              </span>
            </span>
          </button>
        ))}
      </div>
      <div className="m-card-foot">
        <span className="hint">點一列看股數、均價、現價與 7 日走勢</span>
        <span className="v">{twdMoney(snap.totals.stockMarketValue)}</span>
      </div>
    </section>
  );
}
