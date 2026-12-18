import type { ReactNode } from 'react';
import { HoldingMasked } from '../../../components/TotalsPrivacy';
import { KvRows, Receipt } from '../../../components/detail/MobileKit';
import { pct, pctParen, twdMoney, twdSigned } from '../../../format';
import { useHoldingAmountsHidden } from '../../../privacy';
import { holdingCostPl, sellTotals, trendOf } from '../../../selectors/holdings';
import type { Snapshot } from '../../../types';

/**
 * 投資彈出在手機的內容：手機只開得到「全部賣出試算」（持股頁首的 ⋯）。
 * 資料與外框在 `InvestSheet.tsx`，這裡只排版。
 */

/** 收據最下面的合計：全張最大的數字 */
const Total = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="mx-receipt-total">
    <span>{label}</span>
    <b>{children}</b>
  </div>
);

/* ---------- 全部賣出試算 ---------- */

export function SellAllReceipt({ snap }: { snap: Snapshot }) {
  const hide = useHoldingAmountsHidden();
  const s = sellTotals(snap);
  // 沒報價的那幾檔，後端是拿成本價當市價算的：淨額還能參考，損益不能當真
  const unpriced = snap.stocks.filter((r) => holdingCostPl(r).amount === null).length;
  const us = snap.stocks.some((r) => r.market === 'US');
  const foreign = snap.stocks.some((r) => r.currency === 'USD' && r.feeNote);
  const unestimated = snap.stocks.some((r) => r.currency === 'USD' && !r.feeNote);
  const hint = [
    foreign ? '台股照設定裡的手續費折扣與證交稅（ETF 0.1%），海外股照各家券商的費率。' : '費率照設定裡的手續費折扣與證交稅（ETF 0.1%）。',
    unestimated && '加密貨幣的平台手續費沒有估算。',
    '每一檔的明細在個股明細裡。',
  ].filter(Boolean).join('');
  return (
    <div className="mx-td">
      <Receipt
        stub={
          <KvRows
            rows={[
              {
                key: 'pl',
                label: '實收損益',
                value: unpriced > 0 ? '—' : hide ? pct(s.netUnrealizedPct) : `${twdSigned(s.netUnrealized)} ${pctParen(s.netUnrealizedPct)}`,
                tone: unpriced > 0 ? undefined : trendOf(s.netUnrealized),
              },
            ]}
          />
        }
      >
        <KvRows
          rows={[
            {
              key: 'mv',
              label: (
                <>
                  市值 · {snap.stocks.length} 檔
                  {unpriced > 0 && <small className="warn-text">{unpriced} 檔沒有即時報價，以成本價估算</small>}
                </>
              ),
              value: <HoldingMasked>{twdMoney(snap.totals.stockMarketValue)}</HoldingMasked>,
            },
            // 稅率是固定的，看得到稅就能除回市值：一起遮
            { key: 'fee', label: '手續費', value: <HoldingMasked>−{twdMoney(s.fee)}</HoldingMasked> },
            { key: 'tax', label: us ? '交易稅與規費' : '證交稅', value: <HoldingMasked>−{twdMoney(s.tax)}</HoldingMasked> },
          ]}
        />
        <Total label="實收淨額"><HoldingMasked>{twdMoney(s.netProceeds)}</HoldingMasked></Total>
      </Receipt>
      <p className="mx-hint">{hint}</p>
    </div>
  );
}
