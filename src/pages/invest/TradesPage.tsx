import { Fragment, useState } from 'react';
import { useBrokerLabel } from '../../brokers';
import IconButton from '../../components/IconButton';
import Badge from '../../components/wb/Badge';
import MoreMenu from '../../components/wb/MoreMenu';
import Segmented from '../../components/wb/Segmented';
import { SkeletonRows } from '../../components/wb/Skeleton';
import PageSummary from '../../components/wb/PageSummary';
import { brokerDealTime, isEtfSymbol, twdMoney, pct, pctParen, twdSigned } from '../../format';
import { useExpandableRows } from '../../hooks/useExpandableRows';
import type { Ledger } from '../../hooks/useLedger';
import { useYearPicker } from '../../hooks/useYearPicker';
import { mmdd } from '../../selectors/dates';
import { trendOf } from '../../selectors/holdings';
import {
  TRADE_FILTERS,
  brokerDealAmount,
  brokerLotLabel,
  realizedPctOf,
  signedAmount,
  summarizeTrades,
  tradeDisplayRows,
  tradeFacts,
  tradePrice,
  tradeYearsWithDeals,
  tradesInYear,
  type TradeFilter,
} from '../../selectors/trades';
import type { TradesResponse } from '../../types';
import { deleteTrade } from './actions';
import { tradesMenu } from './menus';
import { FactStrip } from './parts/Facts';
import { YearStepper } from '../../components/wb/Stepper';
import { EmptyRow, ToolsHead } from '../../components/wb/Table';
import type { PageProps } from '../types';
import LedgerNotices from '../../components/wb/LedgerNotices';
import BrokerDeals, { BrokerDealsSync, useBrokerDeals } from '../../components/BrokerDeals';
import { LEDGER_LABELS, pendingText } from '../../hooks/ledgerStatus';
import { PlusGlyph } from '../../navIcons';
import Collapse from '../../components/Collapse';

interface Props extends PageProps {
  trades: Ledger<TradesResponse>;
}

/**
 * 投資 › 交易（桌機）。摘要列的主數字是**這一年**的已實現損益（標籤講它是
 * 什麼），旁邊是報酬率、筆數（買幾賣幾）、費用。
 *
 * 表格整寬無框，可篩買／賣（篩選在區塊標題列）。淨額（實付／實收）與已實現直接成欄 —— 以前要展開才看得到，
 * 表格右半邊反而空著。展開列放剩下的（交易稅拆分、成本價、連動帳戶、備註），
 * 刪除在列尾的工具鈕 —— 刪除只刪紀錄，不還原持股與現金。
 */
export default function TradesPage({ canEdit, open, ask, handleConflict, snap, trades }: Props) {
  const brokerLabel = useBrokerLabel();
  const broker = useBrokerDeals(snap?.capabilities?.brokerActions === false);
  const [filter, setFilter] = useState<TradeFilter>('all');
  const all = trades.data?.trades ?? [];
  const deals = broker.ledger.data?.deals ?? [];
  const { current, years, year, setYear } = useYearPicker((c) => tradeYearsWithDeals(all, deals, c));
  const { openRows, toggle, onRowKey } = useExpandableRows();

  const inYear = tradesInYear(all, year);
  const sum = summarizeTrades(inYear);
  const allInYear = tradeDisplayRows(all, deals, year, 'all');
  const rows = tradeDisplayRows(all, deals, year, filter);
  // 還沒讀到（讀取中或讀取失敗）：數字一律「—」，不是 0；也不說「沒有紀錄」
  const ready = trades.data !== null;
  const brokerReady = broker.ledger.data !== null;
  const loading = !ready && !trades.error;
  // 表格欄數：10 欄 ＋ 能改資料時列尾的操作欄（空白列的 colspan 用）
  const cols = canEdit ? 11 : 10;
  const cashName = (id?: string) => (id ? (snap?.cash.find((c) => c.id === id)?.institution ?? '已刪除的帳戶') : '');

  const yearLabel = year === current ? '今年' : `${year} 年`;

  return (
    <div className="wb-page iv-page iv-trades">
      <PageSummary
        label={`${yearLabel}已實現損益`}
        value={
          // 沒有帶已實現數字的賣出：「—」，不是 0（0 會被讀成「賣了但打平」）
          ready && sum.realized !== null ? <span className={trendOf(sum.realized)}>{twdSigned(sum.realized)}</span> : '—'
        }
        valueTitle="已扣賣出手續費與交易稅，不含當初買進的手續費，也不含股利"
        stats={[
          {
            key: 'pct',
            value: sum.realizedPct === null ? '—' : pct(sum.realizedPct),
            caption: '報酬率',
            tone: trendOf(sum.realizedPct),
            title: '已實現 ÷ 賣出部位成本（股數 × 成本價）',
          },
          {
            key: 'count',
            value: ready ? `${sum.count} 筆` : '—',
            caption: ready ? `買 ${sum.buys} · 賣 ${sum.sells}` : '交易筆數',
          },
          {
            key: 'fee',
            value: ready ? twdMoney(sum.costs) : '—',
            caption: '手續費＋交易稅',
            title: ready ? `手續費 ${twdMoney(sum.fees)} ＋ 交易稅 ${twdMoney(sum.taxes)}` : undefined,
          },
        ]}
        actions={
          <>
            <YearStepper years={years} year={year} onChange={setYear} />
            <MoreMenu items={tradesMenu(open, all.length > 0)} />
            {(snap?.capabilities?.brokerActions || snap?.capabilities?.remoteSyncTools) && <BrokerDealsSync state={broker} />}
            {canEdit && (
              <button type="button" className="pill primary" onClick={() => open({ kind: 'record', tab: 'trade' })}>
                <PlusGlyph strokeWidth={2.1} />
                <span>新增交易</span>
              </button>
            )}
          </>
        }
      />

      <section className="iv-sec iv-tt" aria-label="交易明細">
        {/* 買賣篩選只管這張表（摘要列的數字是整年的），所以放在區塊標題列 */}
        <div className="iv-sec-head">
          <h2 className="iv-sec-title">交易明細</h2>
          <Segmented options={TRADE_FILTERS} value={filter} onChange={setFilter} label="篩選買賣" />
        </div>
        <LedgerNotices className="iv-notice" books={[{ label: LEDGER_LABELS.trades, ledger: trades }]} />
        <BrokerDeals state={broker} />

        <div className="iv-table" role="table" aria-label="交易紀錄">
          <div className="iv-tt-head" role="row">
            <span role="columnheader">日期</span>
            <span role="columnheader">別</span>
            <span role="columnheader">股票</span>
            <span role="columnheader" className="r">股數</span>
            <span role="columnheader" className="r">成交價</span>
            <span role="columnheader" className="r">金額</span>
            <span role="columnheader" className="r">費用</span>
            <span role="columnheader" className="r" title="買進＝實付（含手續費）、賣出＝實收（扣手續費與交易稅）">
              淨額
            </span>
            <span role="columnheader" className="r">已實現</span>
            <span role="columnheader">券商</span>
            {canEdit && <ToolsHead />}
          </div>

          <div className="iv-tt-body" role="rowgroup">
            {loading && (
              // 跟「讀取中…」那行同一個結構（一列、一格、橫跨所有欄），裡面畫幾列的形狀；
              // 格子的名稱照樣是「讀取中…」（看不見的字），骨架本身 aria-hidden
              <div role="row">
                <div role="cell" aria-colspan={cols} aria-busy="true" className="sk-cell">
                  <span className="visually-hidden">讀取中…</span>
                  <SkeletonRows announce={false} />
                </div>
              </div>
            )}
            {!ready && trades.error && <EmptyRow cols={cols}>{pendingText([trades])}</EmptyRow>}
            {ready && brokerReady && rows.length === 0 && (
              <EmptyRow cols={cols}>
                {allInYear.length === 0
                  ? `${year === current ? '今年' : `${year} 年`}還沒有交易紀錄。${canEdit ? '按右上「新增交易」記一筆。' : ''}`
                  : '沒有符合的紀錄。'}
              </EmptyRow>
            )}
            {ready && !brokerReady && rows.length === 0 && (
              <EmptyRow cols={cols}>{broker.ledger.error ? '永豐成交尚未讀取，請見上方錯誤。' : '正在讀取永豐成交紀錄…'}</EmptyRow>
            )}
            {rows.map((row) => {
              if (row.kind === 'broker') {
                const deal = row.item;
                const key = `broker:${deal.id}`;
                const expanded = openRows.has(key);
                const buy = deal.side === 'buy';
                return (
                  <Fragment key={key}>
                    <div
                      className={`iv-tt-row broker-deal-row${expanded ? ' open' : ''}`}
                      role="row"
                      tabIndex={0}
                      data-focus-key={key}
                      aria-expanded={expanded}
                      title="券商成交僅供查看；點一下看成交時間與交易單位"
                      onClick={() => toggle(key)}
                      onKeyDown={(e) => onRowKey(e, key)}
                    >
                      <span role="cell" className="d">{mmdd(deal.date)}</span>
                      <span role="cell" className="s"><Badge tone={buy ? 'up' : 'down'}>{buy ? '買' : '賣'}</Badge></span>
                      <span role="cell" className="stk"><span className="code">{deal.symbol}</span></span>
                      <span role="cell" className="q">{deal.shares.toLocaleString('zh-TW')}</span>
                      <span role="cell" className="p">{tradePrice(deal.price, isEtfSymbol(deal.symbol))}</span>
                      <span role="cell" className="a" title="成交金額，不含費稅">{twdSigned(brokerDealAmount(deal))}</span>
                      <span role="cell" className="f" title="券商未提供手續費與交易稅">—</span>
                      <span role="cell" className="n" title="券商未提供費稅，無法計算淨額">—</span>
                      <span role="cell" className="r flat" title="券商未提供成本與已實現損益">—</span>
                      <span role="cell" className="b broker-deal-source">永豐成交</span>
                      {canEdit && <span role="cell" className="row-tools" aria-label="券商成交僅供查看" />}
                    </div>
                    <Collapse open={expanded}>
                      <div className="iv-tt-detail" role="row">
                        <div role="cell" aria-colspan={cols}>
                          <FactStrip facts={[
                            { key: 'time', label: '成交時間', value: `${deal.date} ${brokerDealTime(deal.ts)}` },
                            { key: 'lot', label: '交易單位', value: brokerLotLabel(deal.orderLot) },
                            { key: 'source', label: '資料來源', value: '永豐券商' },
                          ]} />
                        </div>
                      </div>
                    </Collapse>
                  </Fragment>
                );
              }
              const t = row.item;
              const expanded = openRows.has(t.id);
              const buy = t.side === 'buy';
              return (
                <Fragment key={t.id}>
                  <div
                    className={`iv-tt-row${expanded ? ' open' : ''}`}
                    role="row"
                    tabIndex={0}
                    data-focus-key={`trade:${t.id}`}
                    aria-expanded={expanded}
                    title="點一下看實付／實收、已實現與備註"
                    onClick={() => toggle(t.id)}
                    onKeyDown={(e) => onRowKey(e, t.id)}
                  >
                    <span role="cell" className="d">{mmdd(t.date)}</span>
                    <span role="cell" className="s">
                      <Badge tone={buy ? 'up' : 'down'}>{buy ? '買' : '賣'}</Badge>
                    </span>
                    <span role="cell" className="stk">
                      <span className="code">{t.symbol}</span>
                      <span className="name">{t.name}</span>
                    </span>
                    <span role="cell" className="q">{t.shares.toLocaleString('zh-TW')}</span>
                    <span role="cell" className="p">{tradePrice(t.price, isEtfSymbol(t.symbol))}</span>
                    <span role="cell" className="a">{twdSigned(signedAmount(t))}</span>
                    <span role="cell" className="f" title={t.tax > 0 ? `手續費 ${twdMoney(t.fee)} ＋ 交易稅 ${twdMoney(t.tax)}` : undefined}>
                      {twdMoney(t.fee + t.tax)}
                    </span>
                    <span role="cell" className="n" title={buy ? '實付' : '實收'}>
                      {twdSigned(buy ? -t.net : t.net)}
                    </span>
                    <span role="cell" className={`r ${buy ? 'flat' : trendOf(t.realized)}`}>
                      {buy || t.realized === null ? (
                        '—'
                      ) : (
                        <>
                          {twdSigned(t.realized)} <span className="pp">{pctParen(realizedPctOf(t))}</span>
                        </>
                      )}
                    </span>
                    <span role="cell" className="b">{brokerLabel(t.broker)}</span>
                    {canEdit && (
                      <span className="row-tools" role="cell" onClick={(e) => e.stopPropagation()}>
                        <IconButton
                          className="danger"
                          label={`刪除 ${t.date} ${t.symbol} 這筆紀錄`}
                          icon="trash"
                          onClick={() => deleteTrade(ask, handleConflict, trades, t)}
                        />
                      </span>
                    )}
                  </div>
                  <Collapse open={expanded}>
                    <div className="iv-tt-detail" role="row">
                      <div role="cell" aria-colspan={cols}>
                        <FactStrip facts={tradeFacts(t, cashName(t.cashId))} />
                      </div>
                    </div>
                  </Collapse>
                </Fragment>
              );
            })}
          </div>
        </div>

        <div className="iv-foot">
          <span className="k">{ready
            ? `顯示 ${rows.length} / ${allInYear.length} 筆${brokerReady ? '' : ' · 永豐未載入'}`
            : '—'}</span>
          <span
            className="v"
            title={ready ? `手續費 ${twdMoney(sum.fees)} ＋ 交易稅 ${twdMoney(sum.taxes)}` : undefined}
          >
            記帳淨投入 <b>{ready ? twdMoney(sum.netInvested) : '—'}</b> · 記帳費用 <b>{ready ? twdMoney(sum.costs) : '—'}</b>
          </span>
        </div>
      </section>
    </div>
  );
}
