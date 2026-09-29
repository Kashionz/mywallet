import type { Snapshot, StockRow } from '../types';
import { holdingCurrencyPrice, holdingQty, holdingTwdMoney, holdingTwdSigned, lotQty, money, pctParen, ratioPct, signed } from '../format';
import { useBrokerLabel } from '../brokers';
import { holdingViews, investWeight, trendOf } from '../selectors/holdings';
import Modal from './Modal';
import Sparkline from './wb/Sparkline';
import { Disclosure } from './form';
import { SellEstimateList } from './StockDetail';

interface Props {
  row: StockRow;
  snap: Snapshot;
  canEdit: boolean;
  onClose: () => void;
  /** 加碼／賣出：轉開記一筆（交易），預先帶好這一檔 */
  onTrade: (side: 'buy' | 'sell') => void;
  onEdit: () => void;
  onDelete: () => void;
}

/**
 * 手機的個股明細（點持股列開的底部彈出）。
 *
 * 設計稿只有股數／均價／現價／已領息；批次明細是多券商設計的核心，
 * 桌機是展開列，手機收在這裡。
 */
export default function StockDetailSheet({ row, snap, canEdit, onClose, onTrade, onEdit, onDelete }: Props) {
  const brokerLabel = useBrokerLabel();
  const view = holdingViews(snap, [row])[0]!;
  const plTone = trendOf(row.unrealized);
  // 價格紀錄還不夠、或這幾天都同一個價：畫出來只是一條平線，佔掉一大塊卻什麼也沒說
  const showSpark = Boolean(view.spark && new Set(view.spark).size > 1);
  const dayTone = trendOf(row.dayPl);

  return (
    <Modal
      title={`${row.symbol} ${row.name}`}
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
      className="sd-modal"
      /* 設計稿的「加碼／賣出」是釘在底部的操作列，不是內容的最後一段 ——
         批次明細長起來的時候它們會被捲出畫面，而它們正是這張彈出的目的 */
      footer={
        // 記帳只支援台股（USD 計價的持股直接編輯股數與成本）
        canEdit && row.currency !== 'USD' ? (
          <>
            <button type="button" className="btn" onClick={() => onTrade('buy')}>
              加碼
            </button>
            <button type="button" className="btn primary" onClick={() => onTrade('sell')}>
              賣出
            </button>
          </>
        ) : undefined
      }
    >
      <div className="sd">
        <div className="sd-num">
          <span className="mv">{holdingTwdMoney(row.marketValue)}</span>
          <span className="side">
            <span className={`pl ${plTone}`}>
              {holdingTwdSigned(row.unrealized)} {pctParen(row.unrealizedPct)}
            </span>
            <span className="day">
              今日 <b className={dayTone}>{row.dayPl === null ? '—' : signed(row.dayPl)}</b>
            </span>
          </span>
        </div>

        {showSpark && (
          <Sparkline
            values={view.spark}
            width={300}
            height={72}
            pad={6}
            strokeWidth={2}
            trend={view.sparkTrend}
            className="sd-spark"
          />
        )}

        <dl className="sd-list sd-facts">
          <div>
            <dt>{row.category === 'crypto' ? '數量' : '股數'}</dt>
            <dd>{holdingQty(row.shares, row)}</dd>
          </div>
          <div>
            <dt>均價</dt>
            <dd>{holdingCurrencyPrice(row.avgCost, row, true)}</dd>
          </div>
          <div>
            <dt>現價</dt>
            <dd>
              {holdingCurrencyPrice(row.price, row)}
              {!row.hasLivePrice && '（估）'}
            </dd>
          </div>
          <div>
            <dt>已領股息</dt>
            <dd>{row.dividends ? money(row.dividends) : '—'}</dd>
          </div>
        </dl>

        {/* 全部賣出試算（桌機在展開列）。唯讀也看得到 —— 它只是試算，不寫入；
            費用是後端算好的逐檔數字 */}
        <Disclosure
          label="全部賣出試算"
          summary={
            <>
              實收 <span className="num">{money(row.netProceeds)}</span>
            </>
          }
          className="sd-sell"
        >
          <SellEstimateList r={row} className="sd-list" />
        </Disclosure>

        {row.lots.length > 0 && (
          <section className="sd-lots" aria-label="批次明細">
            <h4>批次明細</h4>
            {row.lots.map((l, i) => (
              <div key={l.id ?? i} className="sd-lot">
                <span className="who">
                  {brokerLabel(l.broker)}
                  {!l.broker?.trim() && <span className="tag warn">不同步</span>}
                </span>
                <span className="num">{lotQty(l.shares, row)}</span>
                <span className="num muted">@ {holdingCurrencyPrice(l.cost, row)}</span>
              </div>
            ))}
          </section>
        )}

        {canEdit && (
          <div className="sd-more">
            <button type="button" className="m-link" onClick={onEdit}>
              編輯持股
            </button>
            <button type="button" className="m-link danger" onClick={onDelete}>
              刪除
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
