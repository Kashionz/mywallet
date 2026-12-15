import { identityStyle } from '../../components/wb/identityStyle';
import { holdingTwdMoney, holdingTwdSigned, pct, ratioPct, twdMoney, twdSigned } from '../../format';
import { holdingCostPl, holdingViews, sortHoldings, trendOf, type HoldSort } from '../../selectors/holdings';
import type { PageProps } from '../types';
import { HoldingMasked } from '../../components/TotalsPrivacy';
import { useHoldingAmountsHidden } from '../../privacy';

interface Props extends PageProps {
  sort: HoldSort;
}

/**
 * 手機 投資 › 持股：首欄凍結的三欄表，不橫捲，市值與損益按比例分配寬度。
 * 其餘欄位（股數、均價、現價、7 日、批次）點一列開底部的個股明細。
 */
export default function MobileHoldings({ snap, open, sort }: Props) {
  const hideAmounts = useHoldingAmountsHidden();
  if (!snap) return null;
  const rows = holdingViews(snap, sortHoldings(snap.stocks, sort));

  return (
    <section className="m-card mh iv-flat" aria-label="持股">
      <div className="mh-head" aria-hidden="true">
        <span className="mh-freeze">股票</span>
        <span className="mh-cols">
          <span>市值 / 佔總資產</span>
          <span>未實現損益</span>
        </span>
      </div>
      <div className="mh-body">
        {rows.length === 0 && <div className="wb-empty">還沒有持股。</div>}
        {rows.map(({ row: r, weight }) => {
          const pl = holdingCostPl(r);
          return (
            <button
              key={r.id}
              type="button"
              className="mh-row"
              style={identityStyle(r.symbol)}
              data-focus-key={`stock:${r.id}`}
              onClick={() => open({ kind: 'stockDetail', stockId: r.id })}
              aria-label={
                hideAmounts
                  ? `${r.symbol} ${r.name} 明細：未實現損益 ${pl.amount === null ? '—' : pct(pl.pct)}`
                  : `${r.symbol} ${r.name} 明細：市值 ${holdingTwdMoney(r.marketValue)}，未實現損益 ${holdingTwdSigned(pl.amount)}${pl.amount === null ? '' : `（${pct(pl.pct)}）`}`
              }
            >
              <span className="mh-freeze">
                <span className="code">{r.symbol}</span>
                <span className="name">{r.name}</span>
              </span>
              <span className="mh-cols">
                <span className="mv">
                  <HoldingMasked>{twdMoney(r.marketValue)}</HoldingMasked>
                  <span className="mh-weight">{ratioPct(weight)}</span>
                </span>
                <span className={`pl ${trendOf(pl.amount)}`}>
                  {pl.amount === null ? (
                    '—'
                  ) : hideAmounts ? (
                    <span aria-hidden="true">{pct(pl.pct)}</span>
                  ) : (
                    <>
                      <span className="amt" aria-hidden="true">{twdSigned(pl.amount)}</span>
                      <span className="pp" aria-hidden="true">{pct(pl.pct)}</span>
                    </>
                  )}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      <div className="m-card-foot">
        <span className="hint">點一列看股數、均價、現價與 7 日走勢</span>
        <span className="v"><HoldingMasked>{twdMoney(snap.totals.stockMarketValue)}</HoldingMasked></span>
      </div>
    </section>
  );
}
