import { useState } from 'react';
import Badge from '../../components/wb/Badge';
import { money } from '../../format';
import type { Ledger } from '../../hooks/useLedger';
import { mmdd } from '../../selectors/dates';
import { dividendView, dividendYears, perShareText } from '../../selectors/dividends';
import { hasOtherYears, shownYear } from '../../selectors/trades';
import type { DividendRewardsResponse, DividendsResponse } from '../../types';
import { YearStepper } from '../../components/wb/Stepper';
import type { PageProps } from '../types';

interface Props extends PageProps {
  dividends: Ledger<DividendsResponse>;
  rewards: Ledger<DividendRewardsResponse>;
}

/**
 * 手機 投資 › 股息：一張卡，三欄列（代號＋名稱＋「每股 x × 股數」／狀態／
 * 金額＋日期）。點一列開底部明細：待領可領取／丟棄、已領可刪除。
 * 登記股利在 hero 的 ⋯（手機沒有 hero 按鈕列）。
 */
export default function MobileDividends({ open, dividends, rewards }: Props) {
  const current = String(new Date().getFullYear());
  const [picked, setYear] = useState(current);
  const years = dividendYears(dividends.data?.dividends ?? [], current);
  const year = shownYear(years, picked, current);
  const view = dividendView(dividends.data?.dividends ?? null, rewards.data?.rewards ?? null, year, current);
  const loading = (!dividends.data && !dividends.error) || (!rewards.data && !rewards.error);

  return (
    <section className="m-card iv-m" aria-label="股息">
      <div className="m-card-title">
        <span className="iv-m-title">
          股息 ·{' '}
          {hasOtherYears(years, year) ? (
            <YearStepper years={years} year={year} onChange={setYear} />
          ) : (
            <span className="num">{year}</span>
          )}
        </span>
      </div>
      {rewards.notice && <div className="wb-inline-notice">{rewards.notice}</div>}
      {dividends.notice && <div className="wb-inline-notice">{dividends.notice}</div>}
      {(rewards.error || dividends.error) && (
        <div className="wb-inline-notice err">{rewards.error || dividends.error}</div>
      )}

      <div className="iv-m-body">
        {loading && view.rows.length === 0 && <div className="wb-empty">讀取中…</div>}
        {view.complete && view.rows.length === 0 && <div className="wb-empty">這一年還沒有股息。</div>}
        {view.rows.map((d) => {
          const pending = d.status === 'pending';
          const per = d.perShare === null || d.shares === null ? null : `每股 ${perShareText(d.perShare)} × ${d.shares.toLocaleString('zh-TW')}`;
          return (
            <button
              key={d.key}
              type="button"
              className="iv-md-row"
              onClick={() => open({ kind: 'dividendDetail', status: d.status, id: d.id })}
              aria-label={`${d.symbol} ${d.name} ${pending ? '待領' : '已領'} ${money(d.amount)} 明細`}
            >
              <span className="who">
                <span className="l1">
                  <span className="code">{d.symbol}</span>
                  <span className="name">{d.name}</span>
                </span>
                <span className="l2">{per ?? d.kind}</span>
              </span>
              <Badge tone={pending ? 'warn' : 'neutral'}>{pending ? '待領' : '已領'}</Badge>
              <span className="amt">
                <span className="a">{money(d.amount)}</span>
                {d.date && <span className="dt">{mmdd(d.date)}</span>}
              </span>
            </button>
          );
        })}
      </div>

      <div className="m-card-foot">
        <span className="k">{year === current ? '今年合計' : `${year} 合計`}</span>
        <span className="v">{money(view.total)}</span>
      </div>
    </section>
  );
}
