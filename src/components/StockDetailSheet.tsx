import { useCallback } from 'react';
import type { Snapshot, StockRow } from '../types';
import { holdingCurrencyPrice, holdingQty, holdingTwdMoney, holdingTwdSigned, twdMoney, pct, pctParen, ratioPct } from '../format';
import { useBrokerLabel } from '../brokers';
import { useIsMobile } from '../hooks/useMediaQuery';
import { holdingCostPl, holdingViews, investWeight, trendOf } from '../selectors/holdings';
import Modal from './Modal';
import StockDetail from './StockDetail';
import { DetailFigs, DetailHero } from './detail/DetailKit';
import MobileStock, { StockSheetHead } from './detail/MobileStock';
import { HoldingMasked } from './TotalsPrivacy';
import { useHoldingAmountsHidden } from '../privacy';
import { Icon } from './mx/icons';
import type { QuickAction } from './mx/Kit';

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
 * 從手機明細轉開編輯／拆股／刪除時，這張彈出會整個卸掉，關掉那一個又重新掛上。
 * 記住離開時捲到哪、按的是哪一顆，回來接著看 —— 這幾顆在最下面，每次都從頭滑一遍很煩。
 * 只用一次：正常關掉再打開是從最上面開始。
 */
let leftAt: { id: string; top: number; act: string } | null = null;

/**
 * 個股明細：桌機置中彈窗，手機底部彈出。
 *
 * 桌機：上面一列關鍵數字（市值＋未實現損益，股數／均價／現價／已領股息），下面是分組的
 * 髮絲線列表（批次、報價、全部賣出試算）。手機的內容在 `detail/MobileStock.tsx`。
 */
export default function StockDetailSheet({ row, snap, canEdit, onClose, onTrade, onEdit, onSplit, onDelete }: Props) {
  const brokerLabel = useBrokerLabel();
  const isMobile = useIsMobile();
  const view = holdingViews(snap, [row])[0]!;
  const pl = holdingCostPl(row);
  const plTone = trendOf(pl.amount);
  const hideAmounts = useHoldingAmountsHidden();

  const restore = useCallback((root: HTMLDivElement | null) => {
    const spot = leftAt;
    const body = root?.closest('.modal-body');
    if (!root || !body || spot?.id !== row.id) return;
    body.scrollTop = spot.top;
    // 對話框開好會先把焦點放在自己身上，等它放完再交給剛才那顆
    const frame = requestAnimationFrame(() => {
      leftAt = null;
      root.querySelector<HTMLElement>(`[data-act="${spot.act}"]`)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [row.id]);
  const leave = (act: string, go: () => void) => () => {
    const body = document.querySelector<HTMLElement>('.mx-stock .modal-body');
    leftAt = { id: row.id, top: body?.scrollTop ?? 0, act };
    go();
  };

  /* 「記錄加碼／記錄賣出」釘在底部的操作列，不是內容的最後一段 —— 批次明細長起來的
     時候它們會被捲出畫面，而它們正是這張彈出的目的。這裡只轉開記一筆，不會下單。
     記帳只支援台股（USD 計價的持股直接編輯股數與成本） */
  const footer =
    canEdit && row.currency !== 'USD' ? (
      <>
        {/* 手機：加碼與賣出一樣常用，兩顆同一個樣子、用圖示分；實心主色只會讓人以為該賣 */}
        <button type="button" className={isMobile ? 'btn mx-act' : 'btn'} onClick={() => onTrade('buy')}>
          {isMobile && <Icon name="plus" />}
          記錄加碼
        </button>
        <button type="button" className={isMobile ? 'btn mx-act' : 'btn primary'} onClick={() => onTrade('sell')}>
          {isMobile && <Icon name="minus" />}
          記錄賣出
        </button>
      </>
    ) : undefined;

  if (isMobile) {
    const actions: QuickAction[] = [
      { key: 'edit', label: '編輯持股', icon: 'edit', onSelect: leave('edit', onEdit) },
      { key: 'split', label: '拆股／合股', icon: 'split', onSelect: leave('split', onSplit) },
      { key: 'delete', label: '刪除', icon: 'trash', onSelect: leave('delete', onDelete) },
    ];
    return (
      <Modal title={`${row.symbol} ${row.name}`} head={<StockSheetHead row={row} />} className="mx-stock" onClose={onClose} footer={footer}>
        <MobileStock
          r={row}
          snap={snap}
          brokerLabel={brokerLabel}
          actions={canEdit ? actions : []}
          ref={restore}
        />
      </Modal>
    );
  }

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
      footer={footer}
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

        <StockDetail r={row} brokerLabel={brokerLabel} />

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
