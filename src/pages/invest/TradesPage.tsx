import { Fragment, useState, type KeyboardEvent } from 'react';
import { useBrokerLabel } from '../../brokers';
import IconButton from '../../components/IconButton';
import Badge from '../../components/wb/Badge';
import MoreMenu from '../../components/wb/MoreMenu';
import Segmented from '../../components/wb/Segmented';
import WbHero from '../../components/wb/WbHero';
import { isEtfSymbol, money, pctParen, signed } from '../../format';
import type { Ledger } from '../../hooks/useLedger';
import { useYearPicker } from '../../hooks/useYearPicker';
import { mmdd } from '../../selectors/dates';
import { trendOf } from '../../selectors/holdings';
import {
  TRADE_FILTERS,
  filterTrades,
  signedAmount,
  summarizeTrades,
  tradeFacts,
  tradePrice,
  tradeYears,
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
import { LEDGER_LABELS, pendingText } from '../../hooks/ledgerStatus';

interface Props extends PageProps {
  trades: Ledger<TradesResponse>;
}

/**
 * 投資 › 交易紀錄（桌機）。hero 是**這一年**的筆數、手續費、已實現；表格可篩
 * 買／賣。每一列點一下就地展開（實付／實收、交易稅、已實現與成本價、連動帳戶、
 * 備註），刪除在列尾的工具鈕 —— 刪除只刪紀錄，不還原持股與現金。
 */
export default function TradesPage({ canEdit, open, ask, handleConflict, snap, trades }: Props) {
  const brokerLabel = useBrokerLabel();
  const [filter, setFilter] = useState<TradeFilter>('all');
  const all = trades.data?.trades ?? [];
  const { current, years, year, setYear } = useYearPicker((c) => tradeYears(all, c));
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(new Set());

  const inYear = tradesInYear(all, year);
  const sum = summarizeTrades(inYear);
  const rows = filterTrades(inYear, filter);
  // 還沒讀到（讀取中或讀取失敗）：數字一律「—」，不是 0；也不說「沒有紀錄」
  const ready = trades.data !== null;
  const loading = !ready && !trades.error;
  // 表格欄數：8 欄 ＋ 能改資料時列尾的操作欄（空白列的 colspan 用）
  const cols = canEdit ? 9 : 8;
  const cashName = (id?: string) => (id ? (snap?.cash.find((c) => c.id === id)?.institution ?? '已刪除的帳戶') : '');

  const toggle = (id: string) =>
    setOpenRows((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const onRowKey = (e: KeyboardEvent, id: string) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle(id);
    }
  };

  return (
    <div className="wb-page iv-page">
      <WbHero
        eyebrow={`投資 › 交易紀錄 · ${year === current ? '今年' : `${year} 年`}`}
        value={ready ? sum.count : '—'}
        kpis={[
          { key: 'fee', value: ready ? money(sum.fees) : '—', caption: '手續費合計', title: '手續費合計（不含交易稅）' },
          {
            key: 'pl',
            value: sum.realized === null ? '—' : signed(sum.realized),
            caption: '已實現損益',
            tone: trendOf(sum.realized),
            title:
              sum.realizedPct === null
                ? '已扣賣出手續費與交易稅，不含當初買進的手續費，也不含股利'
                : `報酬率 ${pctParen(sum.realizedPct)}＝已實現 ÷ 賣出部位成本。已扣賣出費稅，不含買進手續費與股利`,
          },
        ]}
        actions={
          <>
            <MoreMenu items={tradesMenu(open, all.length > 0)} />
            <YearStepper years={years} year={year} onChange={setYear} />
            <Segmented options={TRADE_FILTERS} value={filter} onChange={setFilter} size="lg" label="篩選買賣" />
          </>
        }
      />

      <section className="wb-card iv-tt">
        <LedgerNotices className="iv-notice" books={[{ label: LEDGER_LABELS.trades, ledger: trades }]} />

        <div className="iv-table" role="table" aria-label="交易紀錄">
          <div className="iv-tt-head" role="row">
            <span role="columnheader">日期</span>
            <span role="columnheader">別</span>
            <span role="columnheader">股票</span>
            <span role="columnheader" className="r">股數</span>
            <span role="columnheader" className="r">成交價</span>
            <span role="columnheader" className="r">金額</span>
            <span role="columnheader" className="r">費用</span>
            <span role="columnheader">券商</span>
            {canEdit && <ToolsHead />}
          </div>

          <div className="iv-tt-body" role="rowgroup">
            {loading && <EmptyRow cols={cols}>讀取中…</EmptyRow>}
            {!ready && trades.error && <EmptyRow cols={cols}>{pendingText([trades])}</EmptyRow>}
            {ready && rows.length === 0 && (
              <EmptyRow cols={cols}>
                {inYear.length === 0
                  ? `${year === current ? '今年' : `${year} 年`}還沒有交易紀錄。${canEdit ? '按左側「＋」記一筆。' : ''}`
                  : '沒有符合的紀錄。'}
              </EmptyRow>
            )}
            {rows.map((t) => {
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
                    <span role="cell" className="a">{signed(signedAmount(t))}</span>
                    <span role="cell" className="f" title={t.tax > 0 ? `手續費 ${money(t.fee)} ＋ 交易稅 ${money(t.tax)}` : undefined}>
                      {money(t.fee + t.tax)}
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
                  {expanded && (
                    <div className="iv-tt-detail" role="row">
                      <div role="cell" aria-colspan={cols}>
                        <FactStrip facts={tradeFacts(t, cashName(t.cashId))} />
                      </div>
                    </div>
                  )}
                </Fragment>
              );
            })}
          </div>
        </div>

        <div className="wb-card-foot">
          <span className="k">{ready ? `顯示 ${rows.length} / ${inYear.length} 筆` : '—'}</span>
          <span
            className="iv-foot-v"
            title={ready ? `手續費 ${money(sum.fees)} ＋ 交易稅 ${money(sum.taxes)}` : undefined}
          >
            淨投入 <b>{ready ? money(sum.netInvested) : '—'}</b> · 費用 <b>{ready ? money(sum.costs) : '—'}</b>
          </span>
        </div>
      </section>
    </div>
  );
}
