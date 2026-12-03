import type { Snapshot, StockRow } from '../types';
import { holdingCurrencyPrice, holdingQty, holdingTwdMoney, holdingTwdSigned, twdMoney, pct, pctParen, ratioPct } from '../format';
import { useBrokerLabel } from '../brokers';
import { useIsMobile } from '../hooks/useMediaQuery';
import { holdingCostPl, holdingViews, investWeight, trendOf } from '../selectors/holdings';
import Modal from './Modal';
import StockDetail from './StockDetail';
import { DetailFigs, DetailHero } from './detail/DetailKit';
import { HoldingMasked } from './TotalsPrivacy';
import { useHoldingAmountsHidden } from '../privacy';

interface Props {
  row: StockRow;
  snap: Snapshot;
  canEdit: boolean;
  onClose: () => void;
  /** 加碼／賣出：轉開記一筆（交易），預先帶好這一檔 */
  onTrade: (side: 'buy' | 'sell') => void;
  onEdit: () => void;
  /** 拆股／反向分割 */
  onSplit: () => void;
  onDelete: () => void;
}

/**
 * 個股明細：桌機置中彈窗，手機底部彈出。
 *
 * 上面一列關鍵數字（市值＋未實現損益，股數／均價／現價／已領股息），下面是分組的
 * 髮絲線列表（批次、報價、全部賣出試算）。桌機與手機同一份內容；手機的批次收成三欄、
 * 試算收進可展開的一列。
 */
export default function StockDetailSheet({ row, snap, canEdit, onClose, onTrade, onEdit, onSplit, onDelete }: Props) {
  const brokerLabel = useBrokerLabel();
  const isMobile = useIsMobile();
  const view = holdingViews(snap, [row])[0]!;
  const pl = holdingCostPl(row);
  const plTone = trendOf(pl.amount);
  const hideAmounts = useHoldingAmountsHidden();

  return (
    <Modal
      title={`${row.symbol} ${row.name}`}
      maxWidth={760}
      head={
        <div className="sd-head">
          <div className="sd-title">
            <span className="code">{row.symbol}</span> <span className="name">{row.name}</span>
          </div>
          <div className="sd-sub">
            佔總資產 <span className="num">{ratioPct(view.weight)}</span> · 佔投資{' '}
            <span className="num">{ratioPct(investWeight(snap, row))}</span>
          </div>
        </div>
      }
      onClose={onClose}
      className="sd-modal sy-modal sy-detail"
      /* 「記錄加碼／記錄賣出」釘在底部的操作列，不是內容的最後一段 —— 批次明細長起來的
         時候它們會被捲出畫面，而它們正是這張彈出的目的。這裡只轉開記一筆，不會下單 */
      footer={
        // 記帳只支援台股（USD 計價的持股直接編輯股數與成本）
        canEdit && row.currency !== 'USD' ? (
          <>
            <button type="button" className="btn" onClick={() => onTrade('buy')}>
              記錄加碼
            </button>
            <button type="button" className="btn primary" onClick={() => onTrade('sell')}>
              記錄賣出
            </button>
          </>
        ) : undefined
      }
    >
      <div className="sd sy-detail-wrap">
        <div className="sy-summary">
          <DetailHero
            className="sd-num"
            label="市值"
            value={<HoldingMasked>{holdingTwdMoney(row.marketValue)}</HoldingMasked>}
            side={
              <span className={`pl ${plTone}`}>
                未實現損益 {hideAmounts ? pct(pl.pct) : `${holdingTwdSigned(pl.amount)} ${pctParen(pl.pct)}`}
              </span>
            }
          />
          <DetailFigs
            className="sd-facts"
            figs={[
              {
                key: 'qty',
                label: row.category === 'crypto' ? '數量' : '股數',
                value: <HoldingMasked>{holdingQty(row.shares, row)}</HoldingMasked>,
              },
              { key: 'avg', label: '均價', value: holdingCurrencyPrice(row.avgCost, row, true) },
              {
                key: 'price',
                label: '現價',
                value: (
                  <>
                    {holdingCurrencyPrice(row.price, row)}
                    {!row.hasLivePrice && '（估）'}
                  </>
                ),
              },
              { key: 'div', label: '已領股息', value: row.dividends ? twdMoney(row.dividends) : '—' },
            ]}
          />
        </div>

        <StockDetail r={row} brokerLabel={brokerLabel} compact={isMobile} />

        {canEdit && (
          <div className="sy-detail-more">
            <button type="button" className="btn sm ghost" onClick={onEdit}>
              編輯持股
            </button>
            <button type="button" className="btn sm ghost" onClick={onSplit}>
              拆股／合股
            </button>
            <button type="button" className="btn sm ghost danger" onClick={onDelete}>
              刪除
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
