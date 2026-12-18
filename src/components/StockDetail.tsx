import type { StockRow } from '../types';
import { ccyAmount, formatFxRateToTwd, holdingCurrencyPrice, holdingTwdMoney, holdingTwdSigned, lotQty, twdMoney, pct, pctParen, ratioPct } from '../format';
import { trendOf } from '../selectors/holdings';
import { useHoldingAmountsHidden } from '../privacy';
import { HoldingMasked } from './TotalsPrivacy';
import { DetailRows, DetailSection, type Row } from './detail/DetailKit';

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
 *
 * `mobile`：費稅跟市值一起遮（稅率是固定的，看得到稅就能除回市值）；沒有即時報價時
 * 實收損益寫「—」—— 用成本價算出來的只是費稅，不是這檔賺賠多少。
 */
export function SellEstimateList({ r, className = 'sy-rows', mobile = false }: { r: StockRow; className?: string; mobile?: boolean }) {
  const cost = (n: number) => (mobile ? <HoldingMasked>−{twdMoney(n)}</HoldingMasked> : <>−{twdMoney(n)}</>);
  const unknown = mobile && !r.hasLivePrice;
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
        <dd className="num">{cost(r.sellFee)}</dd>
      </div>
      {!foreign && (
        <div>
          <dt>證交稅{r.isEtf && ' · ETF 0.1%'}</dt>
          <dd className="num">{cost(r.sellTax)}</dd>
        </div>
      )}
      {r.market === 'US' && (
        <div>
          <dt title="美國證管會向賣方收取，無條件進位到 0.01 美元">證管會徵費 · 0.00206%</dt>
          <dd className="num">{cost(r.sellTax)}</dd>
        </div>
      )}
      <div className="strong">
        <dt>實收淨額</dt>
        <dd className="num"><HoldingMasked>{twdMoney(r.netProceeds)}</HoldingMasked></dd>
      </div>
      <div>
        <dt>實收損益</dt>
        <dd className={unknown ? 'num' : `num ${trendOf(r.netUnrealized)}`}>
          {unknown ? (
            '—'
          ) : hideAmounts ? (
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

/** 報價那一組的列（桌機與手機共用）：價格從哪裡來、什麼時候的、用什麼匯率換算 */
export function quoteRows(r: StockRow): Row[] {
  return [
    {
      key: 'src',
      label: '來源',
      value: r.hasLivePrice ? r.priceSourceLabel || r.priceSource : '無即時報價，以成本價估算',
      text: true,
      tone: r.hasLivePrice ? undefined : 'warn-text',
    },
    { key: 'prev', label: r.category === 'crypto' ? '24 小時前' : '昨收', value: holdingCurrencyPrice(r.previousClose, r) },
    { key: 'time', label: '報價時間', value: quoteTime(r.quoteDate) },
    { key: 'market', label: '市場', value: marketLabel(r.market), text: true },
    ...(r.currency === 'USD'
      ? [
          {
            key: 'fx',
            label: '匯率',
            title: '市值、成本與損益都用這個匯率換成台幣（成本也用現在的匯率，不含匯差）',
            value: r.fxRate == null ? '—' : `1 USD = ${formatFxRateToTwd('USD', r.fxRate)} TWD`,
          },
        ]
      : []),
    { key: 'asset', label: '佔總資產', value: r.assetPct == null ? '—' : ratioPct(r.assetPct / 100) },
  ];
}

/** 批次備註；記一筆自動寫的「2026-09-18 買進」不算備註 */
export const lotNote = (note: string | undefined): string =>
  note && !/^\d{4}-\d{2}-\d{2}\s*買進$/.test(note.trim()) ? note : '';

/** 桌機個股明細的內容：批次 → 報價 → 全部賣出試算。手機的版面在 `detail/MobileStock.tsx` */
export default function StockDetail({ r, brokerLabel }: { r: StockRow; brokerLabel: (b?: string) => string }) {
  return (
    <div className="sy-detail-body">
      {r.lots.length > 0 && (
        <DetailSection title="批次明細" label="批次明細" aside={<span className="num">{r.lots.length} 批</span>}>
          <table className="sy-lots">
            <thead>
              <tr>
                <th>券商</th>
                <th className="r">股數</th>
                <th className="r">成本</th>
                <th className="r">投入</th>
                <th className="r">佔本檔</th>
              </tr>
            </thead>
            <tbody>
              {r.lots.map((l, i) => (
                <tr key={l.id ?? i}>
                  <td>
                    {brokerLabel(l.broker)}
                    {!l.broker?.trim() && <span className="tag warn">不同步</span>}
                    {lotNote(l.note) && <div className="note">{l.note}</div>}
                  </td>
                  <td className="r num"><HoldingMasked>{lotQty(l.shares, r)}</HoldingMasked></td>
                  {/* 跟持股表的均價／現價同一個精度（台股跳動單位），不是一律兩位 */}
                  <td className="r num">{holdingCurrencyPrice(l.cost, r)}</td>
                  <td className="r num">{ccyAmount(l.shares * l.cost, r.currency)}</td>
                  <td className="r num">{r.shares > 0 ? ratioPct(l.shares / r.shares) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </DetailSection>
      )}

      <div className="sy-detail-pair">
        <DetailSection title="報價">
          <DetailRows rows={quoteRows(r)} />
        </DetailSection>
        <DetailSection title="全部賣出試算" aside="只是試算">
          <SellEstimateList r={r} />
        </DetailSection>
      </div>
    </div>
  );
}
