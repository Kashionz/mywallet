import Badge from '../../components/wb/Badge';
import LedgerNotices from '../../components/wb/LedgerNotices';
import { LEDGER_LABELS, pendingText } from '../../hooks/ledgerStatus';
import { twdMoney } from '../../format';
import type { Ledger } from '../../hooks/useLedger';
import { useYearPicker } from '../../hooks/useYearPicker';
import { hasOtherYears, shortDate } from '../../selectors/dates';
import { dividendView, dividendYears, perShareText } from '../../selectors/dividends';
import type { DividendRewardsResponse, DividendsResponse } from '../../types';
import { YearStepper } from '../../components/wb/Stepper';
import type { PageProps } from '../types';
import MobileStats from '../invest/parts/MobileStats';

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
  const { current, years, year, setYear } = useYearPicker((c) => dividendYears(dividends.data?.dividends ?? [], c));
  const now = new Date();
  const view = dividendView(dividends.data?.dividends ?? null, rewards.data?.rewards ?? null, year, current);
  const loading = (!dividends.data && !dividends.error) || (!rewards.data && !rewards.error);

  const isCurrent = year === current;
  const yearLabel = isCurrent ? '今年' : `${year} 年`;

  return (
    <>
    <MobileStats
      label={`${yearLabel}股息摘要`}
      stats={[
        { key: 'total', caption: `${yearLabel}股息`, value: twdMoney(view.total) },
        { key: 'received', caption: '已領', value: twdMoney(view.received) },
        ...(isCurrent
          ? [
              {
                key: 'pending',
                caption: `待領 · ${view.pendingCount ?? '—'} 筆`,
                value: view.pending === null ? '—' : twdMoney(view.pending),
                tone: view.pending === null ? undefined : ('warn' as const),
              },
            ]
          : []),
      ]}
    />
    <section className="m-card iv-m iv-flat" aria-label="股息">
      <div className="m-card-title">
        <span className="iv-m-title">
          股息明細 ·{' '}
          {hasOtherYears(years, year) ? (
            <YearStepper years={years} year={year} onChange={setYear} />
          ) : (
            <span className="num">{year}</span>
          )}
        </span>
      </div>
      <LedgerNotices
        books={[
          { label: LEDGER_LABELS.rewards, ledger: rewards },
          { label: LEDGER_LABELS.dividends, ledger: dividends },
        ]}
      />

      <div className="iv-m-body">
        {loading && view.rows.length === 0 && <div className="wb-empty">讀取中…</div>}
        {!loading && !view.complete && view.rows.length === 0 && (
          <div className="wb-empty">{pendingText([dividends, rewards])}</div>
        )}
        {view.complete && view.rows.length === 0 && <div className="wb-empty">這一年還沒有股息。</div>}
        {view.rows.map((d) => {
          const pending = d.status === 'pending';
          const per = d.perShare === null || d.shares === null ? null : `每股 ${perShareText(d.perShare)} × ${d.shares.toLocaleString('zh-TW')}`;
          return (
            <button
              key={d.key}
              type="button"
              className="iv-md-row"
              data-focus-key={`dividend:${d.id}`}
              onClick={() => open({ kind: 'dividendDetail', status: d.status, id: d.id })}
              aria-label={`${d.symbol} ${d.name} ${pending ? '待領' : '已領'} ${twdMoney(d.amount)} 明細`}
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
                <span className="a">{twdMoney(d.amount)}</span>
                {d.date && <span className="dt">{shortDate(d.date, now)}</span>}
              </span>
            </button>
          );
        })}
      </div>

      <div className="m-card-foot">
        <span className="k">{year === current ? '今年合計' : `${year} 合計`}</span>
        <span className="v">{twdMoney(view.total)}</span>
      </div>
    </section>
    </>
  );
}
