import { useState } from 'react';
import LedgerNotices from '../../components/wb/LedgerNotices';
import { LEDGER_LABELS, pendingText } from '../../hooks/ledgerStatus';
import Badge from '../../components/wb/Badge';
import Segmented from '../../components/wb/Segmented';
import { SkeletonRows } from '../../components/wb/Skeleton';
import { brokerDealTime, isEtfSymbol, pct, twdMoney, twdSigned } from '../../format';
import { trendOf } from '../../selectors/holdings';
import MobileStats from '../invest/parts/MobileStats';
import type { Ledger } from '../../hooks/useLedger';
import { useYearPicker } from '../../hooks/useYearPicker';
import { mmdd } from '../../selectors/dates';
import {
  TRADE_FILTERS,
  brokerDealAmount,
  brokerLotLabel,
  signedAmount,
  summarizeTrades,
  tradeDisplayRows,
  tradePrice,
  tradeYearsWithDeals,
  tradesInYear,
  type TradeFilter,
} from '../../selectors/trades';
import type { TradesResponse } from '../../types';
import { YearStepper } from '../../components/wb/Stepper';
import type { PageProps } from '../types';
import BrokerDeals, { BrokerDealsSync, useBrokerDeals } from '../../components/BrokerDeals';
import Collapse from '../../components/Collapse';

interface Props extends PageProps {
  trades: Ledger<TradesResponse>;
}

/**
 * 手機 投資 › 交易：一張卡（標題 ＋ 全部／買進／賣出），四欄列
 * （日期／別／代號＋名稱＋「股數 @ 價」／金額）。點一列開底部明細（實付、
 * 已實現、備註、刪除）。有往年的紀錄時標題旁多一組 ‹ 年份 ›。
 */
export default function MobileTrades({ open, trades, snap }: Props) {
  const broker = useBrokerDeals(snap?.capabilities?.brokerActions === false);
  const [filter, setFilter] = useState<TradeFilter>('all');
  const [openBroker, setOpenBroker] = useState<string | null>(null);
  const all = trades.data?.trades ?? [];
  const deals = broker.ledger.data?.deals ?? [];
  const { current, years, year, setYear } = useYearPicker((c) => tradeYearsWithDeals(all, deals, c));
  const inYear = tradesInYear(all, year);
  const sum = summarizeTrades(inYear);
  const allInYear = tradeDisplayRows(all, deals, year, 'all');
  const rows = tradeDisplayRows(all, deals, year, filter);
  // 讀取中／讀取失敗：數字「—」，不說「沒有紀錄」
  const ready = trades.data !== null;
  const brokerReady = broker.ledger.data !== null;
  const loading = !ready && !trades.error;

  return (
    <>
    <MobileStats
      label={`${year === current ? '今年' : `${year} 年`}交易摘要`}
      stats={[
        {
          key: 'realized',
          caption: `${year === current ? '今年' : `${year} 年`}已實現`,
          value: ready && sum.realized !== null ? twdSigned(sum.realized) : '—',
          tone: ready ? trendOf(sum.realized) : undefined,
        },
        { key: 'pct', caption: '報酬率', value: sum.realizedPct === null ? '—' : pct(sum.realizedPct), tone: trendOf(sum.realizedPct) },
        { key: 'count', caption: ready ? `買 ${sum.buys} · 賣 ${sum.sells}` : '交易筆數', value: ready ? `${sum.count} 筆` : '—' },
      ]}
    />
    <section className="m-card iv-m iv-m-trades iv-flat" aria-label="交易">
      <div className="m-card-title">
        <span className="iv-m-title">
          交易明細
          <YearStepper years={years} year={year} onChange={setYear} />
        </span>
        {(snap?.capabilities?.brokerActions || snap?.capabilities?.remoteSyncTools) && <BrokerDealsSync state={broker} />}
        <Segmented options={TRADE_FILTERS} value={filter} onChange={setFilter} label="篩選買賣" />
      </div>
      <LedgerNotices books={[{ label: LEDGER_LABELS.trades, ledger: trades }]} />
      <BrokerDeals state={broker} />

      <div className="iv-m-body">
        {loading && <SkeletonRows mobile />}
        {!ready && trades.error && <div className="wb-empty">{pendingText([trades])}</div>}
        {ready && brokerReady && rows.length === 0 && (
          <div className="wb-empty">{allInYear.length === 0 ? '這一年還沒有交易紀錄。' : '沒有符合的紀錄。'}</div>
        )}
        {ready && !brokerReady && rows.length === 0 && (
          <div className="wb-empty">{broker.ledger.error ? '永豐成交尚未讀取，請見上方錯誤。' : '正在讀取永豐成交紀錄…'}</div>
        )}
        {rows.map((row) => {
          if (row.kind === 'broker') {
            const deal = row.item;
            const buy = deal.side === 'buy';
            const expanded = openBroker === deal.id;
            return (
              <div className="iv-mt-broker" key={'broker:' + deal.id}>
                <button
                  type="button"
                  className="iv-mt-row broker-deal-row"
                  aria-expanded={expanded}
                  aria-label={`${deal.date} ${buy ? '買進' : '賣出'} ${deal.symbol} 永豐成交明細`}
                  onClick={() => setOpenBroker(expanded ? null : deal.id)}
                >
                  <span className="d">{mmdd(deal.date)}</span>
                  <Badge tone={buy ? 'up' : 'down'}>{buy ? '買' : '賣'}</Badge>
                  <span className="who">
                    <span className="l1"><span className="code">{deal.symbol}</span><span className="name">永豐成交</span></span>
                    <span className="l2">{deal.shares.toLocaleString('zh-TW')} 股 @ {tradePrice(deal.price, isEtfSymbol(deal.symbol))}</span>
                  </span>
                  <span className="a">{twdSigned(brokerDealAmount(deal))}</span>
                </button>
                <Collapse open={expanded}>
                  <div className="iv-mt-broker-detail">
                    <span>成交時間 <b>{deal.date} {brokerDealTime(deal.ts)}</b></span>
                    <span>交易單位 <b>{brokerLotLabel(deal.orderLot)}</b></span>
                    <span>費稅與淨額 <b>券商未提供</b></span>
                    <small>券商成交僅供查看，不調整持股或現金。</small>
                  </div>
                </Collapse>
              </div>
            );
          }
          const t = row.item;
          const buy = t.side === 'buy';
          return (
            <button
              key={t.id}
              type="button"
              className="iv-mt-row"
              data-focus-key={`trade:${t.id}`}
              onClick={() => open({ kind: 'tradeDetail', tradeId: t.id })}
              aria-label={`${t.date} ${buy ? '買進' : '賣出'} ${t.symbol} ${t.name} 明細`}
            >
              <span className="d">{mmdd(t.date)}</span>
              <Badge tone={buy ? 'up' : 'down'}>{buy ? '買' : '賣'}</Badge>
              <span className="who">
                <span className="l1">
                  <span className="code">{t.symbol}</span>
                  <span className="name">{t.name}</span>
                </span>
                <span className="l2">
                  {t.shares.toLocaleString('zh-TW')} 股 @ {tradePrice(t.price, isEtfSymbol(t.symbol))}
                </span>
              </span>
              <span className="a">{twdSigned(signedAmount(t))}</span>
            </button>
          );
        })}
      </div>

      <div className="m-card-foot">
        <span className="k">{ready
          ? `顯示 ${rows.length} / ${allInYear.length} 筆${brokerReady ? '' : ' · 永豐未載入'}`
          : '—'}</span>
        {/* 手續費／交易稅的拆帳在桌機掛 title，手機沒有 hover —— 畫在數字底下 */}
        <span className="v">
          記帳費用 {ready ? twdMoney(sum.costs) : '—'}
          {ready && (sum.fees > 0 || sum.taxes > 0) && (
            <span className="s">
              手續費 {twdMoney(sum.fees)} ＋ 稅 {twdMoney(sum.taxes)}
            </span>
          )}
        </span>
      </div>
    </section>
    </>
  );
}
