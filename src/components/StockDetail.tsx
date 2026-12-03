import type { StockRow } from '../types';
import { ccyAmount, formatFxRateToTwd, holdingCurrencyPrice, holdingTwdMoney, holdingTwdSigned, lotQty, twdMoney, pct, pctParen, ratioPct } from '../format';
import { trendOf } from '../selectors/holdings';
import { useHoldingAmountsHidden } from '../privacy';
import { HoldingMasked } from './TotalsPrivacy';

/** 報價時間戳。券商回的格式不一，能當日期解析就格式化，不行就原樣顯示。 */
function quoteTime(raw: string | null): string {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw.trim());
  return dateOnly
    ? d.toLocaleDateString('zh-TW')
    : d.toLocaleString('zh-TW', { hour12: false });
}

const MARKET_LABELS: Record<string, string> = { US: '美股', UK: '英股', CRYPTO: '加密貨幣' };

/** 市場代碼 → 顯示：台股照原代碼（TSE、OTC…），美股／英股／加密貨幣寫中文 */
export const marketLabel = (market: string | null | undefined): string =>
  market ? (MARKET_LABELS[market] ?? market) : '—';

/**
 * 一檔的全部賣出試算（市值、手續費、證交稅、實收淨額、實收損益）。費用都是後端
 * `compute()` 算好的 —— 前端不算費率。桌機與手機個股明細共用這一份。
 */
export function SellEstimateList({ r, className = 'kv-list' }: { r: StockRow; className?: string }) {
  // 海外股的費用說明由後端給（`feeNote`：英股 0.15%、美股 0.08%／ETF 每筆 US$3）；
  // 沒有說明的（加密貨幣、舊後端）不估算 —— 列出 0 會像是真的免費
  const foreign = r.currency === 'USD';
  const hideAmounts = useHoldingAmountsHidden();
  if (foreign && !r.feeNote) {
    return (
      <dl className={className}>
        <div>
          <dt>市值</dt>
          <dd className="num"><HoldingMasked>{holdingTwdMoney(r.marketValue)}</HoldingMasked></dd>
        </div>
        <div>
          <dt>手續費、稅</dt>
          <dd>不估算（依平台而定）</dd>
        </div>
      </dl>
    );
  }
  return (
    <dl className={className}>
      <div>
        <dt>市值</dt>
        <dd className="num"><HoldingMasked>{holdingTwdMoney(r.marketValue)}</HoldingMasked></dd>
      </div>
      <div>
        <dt>手續費{r.feeNote && ` · ${r.feeNote}`}</dt>
        <dd className="num">−{twdMoney(r.sellFee)}</dd>
      </div>
      {!foreign && (
        <div>
          <dt>證交稅{r.isEtf && ' · ETF 0.1%'}</dt>
          <dd className="num">−{twdMoney(r.sellTax)}</dd>
        </div>
      )}
      {r.market === 'US' && (
        <div>
          <dt title="美國證管會向賣方收取，無條件進位到 0.01 美元">證管會徵費 · 0.00206%</dt>
          <dd className="num">−{twdMoney(r.sellTax)}</dd>
        </div>
      )}
      <div className="strong">
        <dt>實收淨額</dt>
        <dd className="num"><HoldingMasked>{twdMoney(r.netProceeds)}</HoldingMasked></dd>
      </div>
      <div>
        <dt>實收損益</dt>
        <dd className={`num ${trendOf(r.netUnrealized)}`}>
          {hideAmounts ? (
            pct(r.netUnrealizedPct)
          ) : (
            <>
              {holdingTwdSigned(r.netUnrealized)} <span className="pct-in">{pctParen(r.netUnrealizedPct)}</span>
            </>
          )}
        </dd>
      </div>
    </dl>
  );
}

export default function StockDetail({
  r,
  brokerLabel,
}: {
  r: StockRow;
  brokerLabel: (b?: string) => string;
}) {
  return (
    <div className="detail">
      <div className="detail-block">
        <h4>批次明細</h4>
        <table className="mini">
          <thead>
            <tr>
              <th>券商</th>
              <th>股數</th>
              <th>成本</th>
              <th>投入</th>
              <th>佔本檔</th>
            </tr>
          </thead>
          <tbody>
            {r.lots.map((l, i) => (
              <tr key={l.id ?? i}>
                <td>
                  {brokerLabel(l.broker)}
                  {!l.broker?.trim() && <span className="tag warn">不同步</span>}
                  {l.note && !/^\d{4}-\d{2}-\d{2}\s*買進$/.test(l.note.trim()) && (
                    <div className="note">{l.note}</div>
                  )}
                </td>
                <td className="num"><HoldingMasked>{lotQty(l.shares, r)}</HoldingMasked></td>
                {/* 跟持股表的均價／現價同一個精度（台股跳動單位），不是一律兩位 */}
                <td className="num">{holdingCurrencyPrice(l.cost, r)}</td>
                <td className="num">{ccyAmount(l.shares * l.cost, r.currency)}</td>
                <td className="num">{r.shares > 0 ? ratioPct(l.shares / r.shares) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="detail-block">
        <h4>報價</h4>
        <dl className="kv-list">
          <div>
            <dt>來源</dt>
            <dd className={r.hasLivePrice ? undefined : 'warn-text'}>
              {r.hasLivePrice
                ? r.priceSourceLabel || r.priceSource
                : '無即時報價，以成本價估算'}
            </dd>
          </div>
          <div>
            <dt>{r.category === 'crypto' ? '24 小時前' : '昨收'}</dt>
            <dd className="num">{holdingCurrencyPrice(r.previousClose, r)}</dd>
          </div>
          <div>
            <dt>報價時間</dt>
            <dd className="num">{quoteTime(r.quoteDate)}</dd>
          </div>
          <div>
            <dt>市場</dt>
            <dd>{marketLabel(r.market)}</dd>
          </div>
          {r.currency === 'USD' && (
            <div>
              <dt>匯率</dt>
              <dd className="num" title="市值、成本與損益都用這個匯率換成台幣（成本也用現在的匯率，不含匯差）">
                {r.fxRate == null ? '—' : `1 USD = ${formatFxRateToTwd('USD', r.fxRate)} TWD`}
              </dd>
            </div>
          )}
          <div>
            <dt>佔總資產</dt>
            <dd className="num">{r.assetPct == null ? '—' : ratioPct(r.assetPct / 100)}</dd>
          </div>
        </dl>
      </div>

      <div className="detail-block">
        <h4>全部賣出試算</h4>
        <SellEstimateList r={r} />
      </div>
    </div>
  );
}
