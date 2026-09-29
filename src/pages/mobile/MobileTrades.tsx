import { useState } from 'react';
import LedgerNotices from '../../components/wb/LedgerNotices';
import { LEDGER_LABELS, pendingText } from '../../hooks/ledgerStatus';
import Badge from '../../components/wb/Badge';
import Segmented from '../../components/wb/Segmented';
import { isEtfSymbol, twdMoney, twdSigned } from '../../format';
import type { Ledger } from '../../hooks/useLedger';
import { useYearPicker } from '../../hooks/useYearPicker';
import { mmdd } from '../../selectors/dates';
import {
  TRADE_FILTERS,
  filterTrades,
  signedAmount,
  summarizeTrades,
  tradePrice,
  tradeYears,
  tradesInYear,
  type TradeFilter,
} from '../../selectors/trades';
import type { TradesResponse } from '../../types';
import { YearStepper } from '../../components/wb/Stepper';
import type { PageProps } from '../types';
import BrokerDeals from '../../components/BrokerDeals';

interface Props extends PageProps {
  trades: Ledger<TradesResponse>;
}

/**
 * 手機 投資 › 交易：一張卡（標題 ＋ 全部／買進／賣出），四欄列
 * （日期／別／代號＋名稱＋「股數 @ 價」／金額）。點一列開底部明細（實付、
 * 已實現、備註、刪除）。有往年的紀錄時標題旁多一組 ‹ 年份 ›。
 */
export default function MobileTrades({ open, trades, snap }: Props) {
  const [filter, setFilter] = useState<TradeFilter>('all');
  const all = trades.data?.trades ?? [];
  const { years, year, setYear } = useYearPicker((c) => tradeYears(all, c));
  const inYear = tradesInYear(all, year);
  const sum = summarizeTrades(inYear);
  const rows = filterTrades(inYear, filter);
  // 讀取中／讀取失敗：數字「—」，不說「沒有紀錄」
  const ready = trades.data !== null;
  const loading = !ready && !trades.error;

  return (
    <>
    <section className="m-card iv-m" aria-label="交易">
      <div className="m-card-title">
        <span className="iv-m-title">
          交易
          <YearStepper years={years} year={year} onChange={setYear} />
        </span>
        <Segmented options={TRADE_FILTERS} value={filter} onChange={setFilter} label="篩選買賣" />
      </div>
      <LedgerNotices books={[{ label: LEDGER_LABELS.trades, ledger: trades }]} />

      <div className="iv-m-body">
        {loading && <div className="wb-empty">讀取中…</div>}
        {!ready && trades.error && <div className="wb-empty">{pendingText([trades])}</div>}
        {ready && rows.length === 0 && (
          <div className="wb-empty">{inYear.length === 0 ? '這一年還沒有交易紀錄。' : '沒有符合的紀錄。'}</div>
        )}
        {rows.map((t) => {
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
        <span className="k">{ready ? `顯示 ${rows.length} / ${inYear.length} 筆` : '—'}</span>
        {/* 手續費／交易稅的拆帳在桌機掛 title，手機沒有 hover —— 畫在數字底下 */}
        <span className="v">
          費用 {ready ? twdMoney(sum.costs) : '—'}
          {ready && (sum.fees > 0 || sum.taxes > 0) && (
            <span className="s">
              手續費 {twdMoney(sum.fees)} ＋ 稅 {twdMoney(sum.taxes)}
            </span>
          )}
        </span>
      </div>
    </section>
    <BrokerDeals canSync={snap?.capabilities?.brokerActions ?? false} />
    </>
  );
}
