import { identityStyle } from './wb/identityStyle';
import { type KeyboardEvent, type ReactNode } from 'react';
import type { Snapshot } from '../types';
import { holdingCurrencyPrice, holdingQty, holdingTwdMoney, holdingTwdSigned, twdMoney, pct, pctParen, ratioPct, twdSigned } from '../format';
import { useHoldingAmountsHidden } from '../privacy';
import { holdingCostPl, holdingCostTotals, sellTotals, trendOf, type HoldSort, type HoldSortKey, type HoldingView } from '../selectors/holdings';
import { HoldingMasked } from './TotalsPrivacy';
import DayCandle from './wb/DayCandle';
import { EmptyRow } from './wb/Table';
import Collapse from './Collapse';

/**
 * 持股表（投資 › 持股）。等寬數字、固定欄寬的 grid，不是 <table>：
 * 欄寬照設計稿固定 px，視窗窄時由殼層橫捲，不壓縮欄位。
 *
 * 表頭、合計列固定，只有中間的列捲動。點一列開個股明細彈窗。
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
  { key: 'candle', label: '單日漲跌' },
  { key: 'mv', label: '市值', align: 'right', sort: 'mv' },
  // 市值 ÷ 總資產（不含負債）。排序跟市值一樣，所以不另外給排序鈕
  { key: 'share', label: '佔總資產', align: 'right' },
  { key: 'pl', label: '未實現損益', align: 'right', sort: 'pl' },
  { key: 'div', label: '已領息', align: 'right', sort: 'div' },
];

/**
 * - `invest`（預設）：投資 › 持股的 9 欄，表頭可排序、合計列可展開全部賣出試算；
 * - `overview`：總覽 › 全部的 8 欄（沒有已領息）＋ 合計列；
 * - `overviewFull`：總覽 › 持股的 8 欄，沒有合計列。
 *
 * 總覽的兩種表頭不能點（跟設計稿一樣是靜態的；排序跟著投資頁那一份），
 * 列一樣可以點開個股明細。
 */
export type HoldingsVariant = 'invest' | 'overview' | 'overviewFull';

const VARIANT_COLUMNS: Record<HoldingsVariant, readonly string[] | null> = {
  invest: null,
  overview: ['code', 'qty', 'avg', 'price', 'candle', 'mv', 'share', 'pl'],
  overviewFull: ['code', 'qty', 'avg', 'price', 'candle', 'mv', 'share', 'pl'],
};

/**
 * `invest` 是 2026-12 改版的整寬無框表（`.iv-ht`，樣式在 13-invest.css）；
 * 總覽的兩種沿用卡片外框，由總覽自己的樣式決定要不要拿掉。
 */
const VARIANT_CLASS: Record<HoldingsVariant, string> = {
  invest: 'ht iv-ht',
  overview: 'wb-card ht ov-ht ov-ht8',
  overviewFull: 'wb-card ht ov-ht ov-ht8',
};

interface Props {
  snap: Snapshot;
  views: readonly HoldingView[];
  sort: HoldSort;
  onSort: (key: HoldSortKey) => void;
  canEdit?: boolean;
  /** 全部賣出試算那一條要不要展開（狀態在頁面，⋯ 選單也能切）。只有 `invest` 有 */
  showSell?: boolean;
  onToggleSell?: () => void;
  variant?: HoldingsVariant;
  /** 卡片最上面、表頭之前的一列（總覽的「持股 · 7 檔 ／ 看明細 →」） */
  head?: ReactNode;
  onOpenRow: (id: string) => void;
}

/**
 * 未實現損益格：金額 ＋（%）。設定「持股只看 %」時金額拿掉，% 放進金額的位置
 * （字級與對齊跟金額一樣，不會變成一格空白加一個小括號）。
 */
function PlCell({ amount, pct: p }: { amount: number | null; pct: number | null }) {
  const hidden = useHoldingAmountsHidden();
  if (hidden) return <span className="value">{pct(p)}</span>;
  return (
    <>
      <span className="value">{holdingTwdSigned(amount)}</span>
      <span className="pp">{pctParen(p)}</span>
    </>
  );
}

export default function HoldingsTable({
  snap,
  views,
  sort,
  onSort,
  canEdit = false,
  showSell = false,
  onToggleSell = () => {},
  variant = 'invest',
  head,
  onOpenRow,
}: Props) {
  const invest = variant === 'invest';
  const keys = VARIANT_COLUMNS[variant];
  const has = (key: string) => !keys || keys.includes(key);
  const columns = keys ? COLUMNS.filter((c) => keys.includes(c.key)) : COLUMNS;
  const t = snap.totals;
  const estimated = views.filter((v) => !v.row.hasLivePrice).map((v) => v.row.symbol);
  const sell = sellTotals(snap);
  const hideAmounts = useHoldingAmountsHidden();
  const totalPl = holdingCostTotals(snap);
  // 全部持股合計佔總資產（剩下的是現金）
  const totalShare = t.total > 0 ? ratioPct(t.stockMarketValue / t.total) : '—';
  // 佔比小條以最大的那一檔為滿格（跟改版參考稿一樣），不是以 100% 為滿格
  const maxWeight = views.reduce((m, v) => Math.max(m, v.weight || 0), 0);

  const onRowKey = (e: KeyboardEvent, id: string) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpenRow(id);
    }
  };

  return (
    <div className={VARIANT_CLASS[variant]} role="table" aria-label="持股明細">
      {head}
      <div className="ht-head" role="row">
        {columns.map((c) => {
          // 總覽的表頭是靜態的：沒有排序鈕、沒有箭頭
          const sortKey = invest ? c.sort : undefined;
          const active = sortKey && sort.key === sortKey;
          const arrow = active ? (sort.dir === -1 ? ' ↓' : ' ↑') : '';
          return (
            <span
              key={c.key}
              role="columnheader"
              className={`th${c.align ? ' r' : ''}${active ? ' on' : ''}`}
              title={c.key === 'pl' ? '（今日現價 − 買進成本）× 股數；報酬率以投入成本為分母，不含股息與費稅' : undefined}
              aria-sort={active ? (sort.dir === -1 ? 'descending' : 'ascending') : undefined}
            >
              {sortKey ? (
                <button type="button" className="th-sort" onClick={() => onSort(sortKey)}>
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
        {views.length === 0 && (
          <EmptyRow cols={columns.length}>
            {/* 唯讀時沒有「新增持股」鈕，就不要叫人去按它 */}
            {invest && canEdit ? '還沒有持股。按右上「新增持股」加入第一檔。' : '還沒有持股。'}
          </EmptyRow>
        )}
        {views.map((v) => {
          const r = v.row;
          const pl = holdingCostPl(r);
          return (
            <div
              key={r.id}
              className="ht-row"
              style={identityStyle(r.symbol)}
              role="row"
              tabIndex={0}
              data-focus-key={`stock:${r.id}`}
              aria-haspopup="dialog"
              title="點一下看個股明細"
              onClick={() => onOpenRow(r.id)}
              onKeyDown={(e) => onRowKey(e, r.id)}
            >
              <span role="cell" className="c-sym">
                <span className="code">{r.symbol}</span>
                <span className="name" title={r.name}>
                  {r.name}
                </span>
              </span>
              <span role="cell" className="c-qty"><HoldingMasked>{holdingQty(r.shares, r)}</HoldingMasked></span>
              {has('avg') && <span role="cell" className="c-avg">{holdingCurrencyPrice(r.avgCost, r, true)}</span>}
              <span
                role="cell"
                className="c-price"
                title={
                  !r.hasLivePrice
                    ? '無即時報價，以成本價估算'
                    : r.priceSource === 'twse' || r.priceSource === 'tpex'
                      ? r.priceSourceLabel
                      : r.currency === 'USD'
                        ? '美元報價'
                        : undefined
                }
              >
                {holdingCurrencyPrice(r.price, r)}
              </span>
              <span role="cell" className="c-candle"><DayCandle row={r} /></span>
              <span role="cell" className="c-mv"><HoldingMasked>{holdingTwdMoney(r.marketValue)}</HoldingMasked></span>
              <span role="cell" className="c-share">
                {/* 佔比小條：預設不顯示（`.ht-w` 在 `.iv-ht` 裡才打開），只是視覺輔助 */}
                <i className="ht-w" aria-hidden="true">
                  <i style={{ width: `${maxWeight > 0 ? Math.min(100, ((v.weight || 0) / maxWeight) * 100) : 0}%` }} />
                </i>
                {ratioPct(v.weight)}
              </span>
              <span role="cell" className={`c-pl ${trendOf(pl.amount)}`}>
                <PlCell amount={pl.amount} pct={pl.pct} />
              </span>
              {has('div') && <span role="cell" className="c-div">{r.dividends ? twdMoney(r.dividends) : '—'}</span>}
            </div>
          );
        })}
      </div>

      {estimated.length > 0 && (
        <div className="ht-note" role="row">
          <span role="cell" aria-colspan={columns.length}>
            {estimated.join('、')} 取不到即時報價，市值以平均成本估算，未實現損益顯示為「—」。
          </span>
        </div>
      )}

      {invest && (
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
          <span role="cell" className="t-label">
            合計 {snap.stocks.length} 檔
            {/* 字固定、箭頭轉向（跟「更多」同一個 chevron）；開合狀態由 aria-expanded 報讀 */}
            <span className="ht-sell-cue" aria-hidden="true">
              賣出試算
              <svg viewBox="0 0 24 24">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </span>
          </span>
          <span role="cell" />
          <span role="cell" aria-colspan={3} className="t-cost" />
          {/* 投入成本放在市值底下一行（跟損益的 % 一樣是第二行小字）：成本跟市值本來就是一組 */}
          <span role="cell" className="t-mv">
            <span className="value"><HoldingMasked>{holdingTwdMoney(t.stockMarketValue)}</HoldingMasked></span>
            <span className="sub">成本 <HoldingMasked>{holdingTwdMoney(t.stockCostValue)}</HoldingMasked></span>
          </span>
          <span role="cell" className="t-share">{totalShare}</span>
          <span role="cell" className={`t-pl ${trendOf(totalPl.amount)}`}>
            <PlCell amount={totalPl.amount} pct={totalPl.pct} />
          </span>
          <span role="cell" className="t-div">{twdMoney(t.dividends)}</span>
        </div>
      )}

      {/* 總覽 › 全部的合計列：只是數字，不開賣出試算（那在投資頁） */}
      {variant === 'overview' && (
        <div className="ht-total" role="row">
          <span role="cell" className="t-label">
            合計 <span className="t-n">{snap.stocks.length} 檔</span>
          </span>
          <span role="cell" />
          <span role="cell" aria-colspan={3} className="t-cost" />
          <span role="cell" className="t-mv">
            <span className="value"><HoldingMasked>{holdingTwdMoney(t.stockMarketValue)}</HoldingMasked></span>
            <span className="sub">成本 <HoldingMasked>{holdingTwdMoney(t.stockCostValue)}</HoldingMasked></span>
          </span>
          <span role="cell" className="t-share">{totalShare}</span>
          <span role="cell" className={`t-pl ${trendOf(totalPl.amount)}`}>
            <PlCell amount={totalPl.amount} pct={totalPl.pct} />
          </span>
        </div>
      )}

      {/* 一整格（aria-colspan）：五段文字不對應上面九欄的表頭，拆成五格的話
          螢幕報讀器會把「手續費」唸成「股數」欄 */}
      <Collapse open={invest && showSell}>
        <div className="ht-sell" role="row" aria-label="全部賣出試算">
          {/* 左邊標題，右邊四格「小標在上、數字在下」。小標與數字之間保留一個空白字元：
              排版用 flex 不受影響，報讀與文字內容照舊是「手續費 −NT$…」 */}
          <span role="cell" aria-colspan={columns.length} className="ht-sell-cell">
            <span className="ht-sell-head">
              <span className="k">全部賣出試算</span> <span className="s">今天全部賣出的估算</span>
            </span>
            <span className="ht-sell-item is-cost">
              <span className="c">手續費</span> <b>−{twdMoney(sell.fee)}</b>
            </span>
            <span className="ht-sell-item is-cost">
              <span className="c">證交稅</span> <b>−{twdMoney(sell.tax)}</b>
            </span>
            <span className="ht-sell-item">
              <span className="c">實收淨額</span> <b><HoldingMasked>{twdMoney(sell.netProceeds)}</HoldingMasked></b>
            </span>
            <span className="ht-sell-item">
              <span className="c">實收損益</span>{' '}
              <b className={trendOf(sell.netUnrealized)}>
                {hideAmounts ? (
                  pct(sell.netUnrealizedPct)
                ) : (
                  <>
                    {twdSigned(sell.netUnrealized)} <span className="pp">{pctParen(sell.netUnrealizedPct)}</span>
                  </>
                )}
              </b>
            </span>
          </span>
        </div>
      </Collapse>
    </div>
  );
}
