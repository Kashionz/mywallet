import { Fragment, useState, type KeyboardEvent } from 'react';
import type { Snapshot } from '../types';
import { avgPrice, money, pctParen, ratioPct, signed, stockPrice } from '../format';
import { trendOf, type HoldSort, type HoldSortKey, type HoldingView } from '../selectors/holdings';
import Sparkline from './wb/Sparkline';
import StockDetail from './StockDetail';

/**
 * 持股表（投資 › 持股）。等寬數字、固定欄寬的 grid，不是 <table>：
 * 欄寬照設計稿固定 px，視窗窄時由殼層橫捲，不壓縮欄位。
 *
 * 表頭、合計列固定，只有中間的列捲動。點一列就地展開批次明細
 * （多券商設計的核心，設計稿沒畫但不能拿掉），編輯／刪除也在展開區。
 */

interface Column {
  key: string;
  label: string;
  align?: 'right';
  sort?: HoldSortKey;
}

const COLUMNS: Column[] = [
  { key: 'code', label: '股票', sort: 'code' },
  { key: 'qty', label: '股數', align: 'right', sort: 'qty' },
  { key: 'avg', label: '均價', align: 'right' },
  { key: 'price', label: '現價', align: 'right' },
  { key: 'spark', label: '7 日 · 佔比' },
  { key: 'mv', label: '市值', align: 'right', sort: 'mv' },
  { key: 'pl', label: '未實現', align: 'right', sort: 'pl' },
  { key: 'day', label: '今日', align: 'right', sort: 'day' },
  { key: 'div', label: '已領息', align: 'right', sort: 'div' },
];

interface Props {
  snap: Snapshot;
  views: readonly HoldingView[];
  sort: HoldSort;
  onSort: (key: HoldSortKey) => void;
  brokerLabel: (code?: string) => string;
  /** 省略 = 唯讀，展開區不放編輯／刪除 */
  onEdit?: (id: string) => void;
  onDelete?: (id: string) => void;
  /** 全部賣出試算那一條要不要展開（狀態在頁面，⋯ 選單也能切） */
  showSell: boolean;
  onToggleSell: () => void;
}

const tone = (n: number | null | undefined) => trendOf(n);

export default function HoldingsTable({
  snap,
  views,
  sort,
  onSort,
  brokerLabel,
  onEdit,
  onDelete,
  showSell,
  onToggleSell,
}: Props) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const t = snap.totals;
  const estimated = views.filter((v) => !v.row.hasLivePrice).map((v) => v.row.symbol);
  const sellFee = snap.stocks.reduce((a, r) => a + r.sellFee, 0);
  const sellTax = snap.stocks.reduce((a, r) => a + r.sellTax, 0);

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const onRowKey = (e: KeyboardEvent, id: string) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle(id);
    }
  };

  return (
    <div className="wb-card ht" role="table" aria-label="持股明細">
      <div className="ht-head" role="row">
        {COLUMNS.map((c) => {
          const active = c.sort && sort.key === c.sort;
          const arrow = active ? (sort.dir === -1 ? ' ↓' : ' ↑') : '';
          return (
            <span
              key={c.key}
              role="columnheader"
              className={`th${c.align ? ' r' : ''}${active ? ' on' : ''}`}
              aria-sort={active ? (sort.dir === -1 ? 'descending' : 'ascending') : undefined}
            >
              {c.sort ? (
                <button type="button" className="th-sort" onClick={() => onSort(c.sort!)}>
                  {c.label}
                  {arrow}
                </button>
              ) : (
                c.label
              )}
            </span>
          );
        })}
      </div>

      <div className="ht-body" role="rowgroup">
        {views.length === 0 && <div className="wb-empty">還沒有持股。按右上「新增交易」記一筆買進。</div>}
        {views.map((v) => {
          const r = v.row;
          const expanded = open.has(r.id);
          return (
            <Fragment key={r.id}>
              <div
                className={`ht-row${expanded ? ' open' : ''}`}
                role="row"
                tabIndex={0}
                aria-expanded={expanded}
                title="點一下看批次明細"
                onClick={() => toggle(r.id)}
                onKeyDown={(e) => onRowKey(e, r.id)}
              >
                <span role="cell" className="c-sym">
                  <span className="code">{r.symbol}</span>
                  <span className="name">{r.name}</span>
                </span>
                <span role="cell" className="c-qty">{r.shares.toLocaleString('zh-TW')}</span>
                <span role="cell" className="c-avg">{avgPrice(r.avgCost)}</span>
                <span role="cell" className="c-price" title={r.hasLivePrice ? undefined : '無即時報價，以成本價估算'}>
                  {stockPrice(r.price, r.isEtf)}
                </span>
                <span role="cell" className="c-spark">
                  <Sparkline values={v.spark} width={72} height={20} pad={2.5} trend={v.sparkTrend} />
                  <span className="heat">
                    <span className="fill" style={{ width: `${(v.heat * 100).toFixed(1)}%` }} />
                    <span className="lbl">{ratioPct(v.weight)}</span>
                  </span>
                </span>
                <span role="cell" className="c-mv">{money(r.marketValue)}</span>
                <span role="cell" className={`c-pl ${tone(r.unrealized)}`}>
                  {signed(r.unrealized)} <span className="pp">{pctParen(r.unrealizedPct)}</span>
                </span>
                <span role="cell" className={`c-day ${tone(r.dayPl)}`}>
                  {r.dayPl === null ? '—' : signed(r.dayPl)}
                </span>
                <span role="cell" className="c-div">{r.dividends ? money(r.dividends) : '—'}</span>
              </div>
              {expanded && (
                <div className="ht-detail" role="row">
                  <div role="cell">
                    <StockDetail r={r} brokerLabel={brokerLabel} />
                    {(onEdit || onDelete) && (
                      <div className="ht-detail-actions">
                        {onEdit && (
                          <button type="button" className="pill sm" onClick={() => onEdit(r.id)}>
                            編輯持股
                          </button>
                        )}
                        {onDelete && (
                          <button type="button" className="pill sm danger" onClick={() => onDelete(r.id)}>
                            刪除
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </Fragment>
          );
        })}
      </div>

      {estimated.length > 0 && (
        <div className="ht-note" role="row">
          <span role="cell">
            {estimated.join('、')} 取不到即時報價，市值以平均成本估算，未實現損益會顯示為 0。
          </span>
        </div>
      )}

      <div
        className="ht-total"
        role="row"
        tabIndex={0}
        aria-expanded={showSell}
        title="點一下看全部賣出試算"
        onClick={onToggleSell}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggleSell();
          }
        }}
      >
        <span role="cell" className="t-label">TOTAL {snap.stocks.length}</span>
        <span role="cell" />
        <span role="cell" />
        <span role="cell" />
        <span role="cell" className="t-cost">投入成本 {money(t.stockCostValue)}</span>
        <span role="cell" className="t-mv">{money(t.stockMarketValue)}</span>
        <span role="cell" className={`t-pl ${tone(t.unrealized)}`}>{signed(t.unrealized)}</span>
        <span role="cell" className={`t-day ${tone(t.dayPl)}`}>{signed(t.dayPl)}</span>
        <span role="cell" className="t-div">{money(t.dividends)}</span>
      </div>

      {showSell && (
        <div className="ht-sell" role="row" aria-label="全部賣出試算">
          <span role="cell" className="k">全部賣出試算</span>
          <span role="cell">
            手續費 <b>−{money(sellFee)}</b>
          </span>
          <span role="cell">
            證交稅 <b>−{money(sellTax)}</b>
          </span>
          <span role="cell">
            實收淨額 <b>{money(t.netProceeds)}</b>
          </span>
          <span role="cell">
            實收損益{' '}
            <b className={tone(t.netUnrealized)}>
              {signed(t.netUnrealized)} {pctParen(t.netUnrealizedPct)}
            </b>
          </span>
        </div>
      )}
    </div>
  );
}
