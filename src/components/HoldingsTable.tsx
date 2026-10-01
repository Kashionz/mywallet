import { type KeyboardEvent, type ReactNode } from 'react';
import type { Snapshot } from '../types';
import { holdingCurrencyPrice, holdingQty, holdingTwdMoney, holdingTwdSigned, twdMoney, pctParen, ratioPct, twdSigned } from '../format';
import { dayPlKnown, holdingDayPlPct, holdingCostPl, holdingCostTotals, sellTotals, trendOf, type HoldSort, type HoldSortKey, type HoldingView } from '../selectors/holdings';
import DayCandle from './wb/DayCandle';
import { EmptyRow } from './wb/Table';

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
  { key: 'day', label: '今日損益', align: 'right', sort: 'day' },
  { key: 'div', label: '已領息', align: 'right', sort: 'div' },
];

/**
 * - `invest`（預設）：投資 › 持股的 10 欄，表頭可排序、合計列可展開全部賣出試算；
 * - `overview`：總覽 › 全部的 9 欄（沒有已領息）＋ 合計列；
 * - `overviewFull`：總覽 › 持股的 9 欄，沒有合計列。
 *
 * 總覽的兩種表頭不能點（跟設計稿一樣是靜態的；排序跟著投資頁那一份），
 * 列一樣可以點開個股明細。
 */
export type HoldingsVariant = 'invest' | 'overview' | 'overviewFull';

const VARIANT_COLUMNS: Record<HoldingsVariant, readonly string[] | null> = {
  invest: null,
  overview: ['code', 'qty', 'avg', 'price', 'candle', 'mv', 'share', 'pl', 'day'],
  overviewFull: ['code', 'qty', 'avg', 'price', 'candle', 'mv', 'share', 'pl', 'day'],
};

const VARIANT_CLASS: Record<HoldingsVariant, string> = {
  invest: 'wb-card ht',
  overview: 'wb-card ht ov-ht ov-ht9',
  overviewFull: 'wb-card ht ov-ht ov-ht9',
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
  const totalPl = holdingCostTotals(snap);
  const dayKnown = dayPlKnown(snap.stocks);
  // 全部持股合計佔總資產（剩下的是現金）
  const totalShare = t.total > 0 ? ratioPct(t.stockMarketValue / t.total) : '—';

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
              title={c.key === 'pl' ? '（今日現價 − 買進成本）× 股數；報酬率以投入成本為分母，不含股息與費稅' : c.key === 'day' ? '原有部位以昨收、今日記錄買進的部位以成交均價計算；只計仍持有股數，不含已實現損益與費稅' : undefined}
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
            {/* 唯讀時沒有「新增交易」鈕，就不要叫人去按它 */}
            {invest && canEdit ? '還沒有持股。按右上「新增交易」記一筆買進。' : '還沒有持股。'}
          </EmptyRow>
        )}
        {views.map((v) => {
          const r = v.row;
          const pl = holdingCostPl(r);
          return (
            <div
              key={r.id}
              className="ht-row"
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
              <span role="cell" className="c-qty">{holdingQty(r.shares, r)}</span>
              {has('avg') && <span role="cell" className="c-avg">{holdingCurrencyPrice(r.avgCost, r, true)}</span>}
              <span
                role="cell"
                className="c-price"
                title={r.hasLivePrice ? (r.currency === 'USD' ? '美元報價' : undefined) : '無即時報價，以成本價估算'}
              >
                {holdingCurrencyPrice(r.price, r)}
              </span>
              <span role="cell" className="c-candle"><DayCandle row={r} /></span>
              <span role="cell" className="c-mv">{holdingTwdMoney(r.marketValue)}</span>
              <span role="cell" className="c-share">{ratioPct(v.weight)}</span>
              <span role="cell" className={`c-pl ${trendOf(pl.amount)}`}>
                <span className="value">{holdingTwdSigned(pl.amount)}</span>
                <span className="pp">{pctParen(pl.pct)}</span>
              </span>
              <span role="cell" className={`c-day ${trendOf(r.dayPl)}`}>
                <span className="value">{holdingTwdSigned(r.dayPl)}</span>
                <span className="pp">{pctParen(holdingDayPlPct(r))}</span>
              </span>
              {has('div') && <span role="cell" className="c-div">{r.dividends ? twdMoney(r.dividends) : '—'}</span>}
            </div>
          );
        })}
      </div>

      {estimated.length > 0 && (
        <div className="ht-note" role="row">
          <span role="cell" aria-colspan={columns.length}>
            {estimated.join('、')} 取不到即時報價，市值以平均成本估算，未實現損益與今日損益顯示為「—」。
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
          <span role="cell" className="t-label">合計 {snap.stocks.length} 檔</span>
          <span role="cell" />
          <span role="cell" aria-colspan={3} className="t-cost">投入成本 {holdingTwdMoney(t.stockCostValue)}</span>
          <span role="cell" className="t-mv">{holdingTwdMoney(t.stockMarketValue)}</span>
          <span role="cell" className="t-share">{totalShare}</span>
          <span role="cell" className={`t-pl ${trendOf(totalPl.amount)}`}>
            <span className="value">{holdingTwdSigned(totalPl.amount)}</span>
            <span className="pp">{pctParen(totalPl.pct)}</span>
          </span>
          <span role="cell" className={`t-day ${trendOf(dayKnown ? t.dayPl : null)}`}>
            <span className="value">{holdingTwdSigned(dayKnown ? t.dayPl : null)}</span>
            <span className="pp">{pctParen(dayKnown ? t.dayPlPct : null)}</span>
          </span>
          <span role="cell" className="t-div">{twdMoney(t.dividends)}</span>
        </div>
      )}

      {/* 總覽 › 全部的合計列：只是數字，不開賣出試算（那在投資頁） */}
      {variant === 'overview' && (
        <div className="ht-total" role="row">
          <span role="cell" className="t-label">合計</span>
          <span role="cell" />
          <span role="cell" aria-colspan={3} className="t-cost">成本 {holdingTwdMoney(t.stockCostValue)}</span>
          <span role="cell" className="t-mv">{holdingTwdMoney(t.stockMarketValue)}</span>
          <span role="cell" className="t-share">{totalShare}</span>
          <span role="cell" className={`t-pl ${trendOf(totalPl.amount)}`}>
            <span className="value">{holdingTwdSigned(totalPl.amount)}</span>
            <span className="pp">{pctParen(totalPl.pct)}</span>
          </span>
          <span role="cell" className={`t-day ${trendOf(dayKnown ? t.dayPl : null)}`}>
            <span className="value">{holdingTwdSigned(dayKnown ? t.dayPl : null)}</span>
            <span className="pp">{pctParen(dayKnown ? t.dayPlPct : null)}</span>
          </span>
        </div>
      )}

      {/* 一整格（aria-colspan）：五段文字不對應上面十欄的表頭，拆成五格的話
          螢幕報讀器會把「手續費」唸成「股數」欄 */}
      {invest && showSell && (
        <div className="ht-sell" role="row" aria-label="全部賣出試算">
          <span role="cell" aria-colspan={columns.length} className="ht-sell-cell">
            <span className="k">全部賣出試算</span>
            <span>
              手續費 <b>−{twdMoney(sell.fee)}</b>
            </span>
            <span>
              證交稅 <b>−{twdMoney(sell.tax)}</b>
            </span>
            <span>
              實收淨額 <b>{twdMoney(sell.netProceeds)}</b>
            </span>
            <span>
              實收損益{' '}
              <b className={trendOf(sell.netUnrealized)}>
                {twdSigned(sell.netUnrealized)} {pctParen(sell.netUnrealizedPct)}
              </b>
            </span>
          </span>
        </div>
      )}
    </div>
  );
}
