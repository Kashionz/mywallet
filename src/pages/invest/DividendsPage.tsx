import { Fragment, useState, type KeyboardEvent } from 'react';
import AnimatedNumber from '../../components/AnimatedNumber';
import IconButton from '../../components/IconButton';
import Badge from '../../components/wb/Badge';
import WbHero from '../../components/wb/WbHero';
import { money } from '../../format';
import type { Ledger } from '../../hooks/useLedger';
import { LEDGER_LABELS, pendingText } from '../../hooks/ledgerStatus';
import LedgerNotices from '../../components/wb/LedgerNotices';
import { useYearPicker } from '../../hooks/useYearPicker';
import { shortDate } from '../../selectors/dates';
import { dividendFacts, dividendView, dividendYears, perShareText } from '../../selectors/dividends';
import type { DividendRewardsResponse, DividendsResponse } from '../../types';
import { deleteDividend, discardReward } from './actions';
import { FactStrip } from './parts/Facts';
import { YearStepper } from '../../components/wb/Stepper';
import { EmptyRow, ToolsHead } from '../../components/wb/Table';
import type { PageProps } from '../types';

interface Props extends PageProps {
  dividends: Ledger<DividendsResponse>;
  rewards: Ledger<DividendRewardsResponse>;
}

/**
 * 投資 › 股息（桌機）：待領（佇列）與這一年已入帳的合成一張表。
 * 待領：列尾「領取」選入帳帳戶、「丟棄」只從佇列移除。已領：刪除紀錄不還原
 * 現金與累計已領股利。點一列展開入帳帳戶／登記日／備註。
 */
export default function DividendsPage({ canEdit, open, ask, dividends, rewards }: Props) {
  const { current, years, year, setYear } = useYearPicker((c) => dividendYears(dividends.data?.dividends ?? [], c));
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(new Set());

  const now = new Date();
  const view = dividendView(dividends.data?.dividends ?? null, rewards.data?.rewards ?? null, year, current);
  const loading = (!dividends.data && !dividends.error) || (!rewards.data && !rewards.error);
  // 表格欄數：6 欄 ＋ 能改資料時列尾的操作欄（空白列的 colspan 用）
  const cols = canEdit ? 7 : 6;
  const isCurrent = year === current;
  const yearLabel = isCurrent ? '今年' : `${year} 年`;

  const toggle = (key: string) =>
    setOpenRows((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const onRowKey = (e: KeyboardEvent, key: string) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle(key);
    }
  };

  return (
    <div className="wb-page iv-page">
      <WbHero
        eyebrow={`投資 › 股息 · ${yearLabel}`}
        value={view.total === null ? '—' : <AnimatedNumber key={year} value={view.total} />}
        valueTitle={isCurrent ? '今年已入帳 ＋ 目前待領' : `${year} 年入帳合計`}
        kpis={[
          { key: 'received', value: money(view.received), caption: '已領' },
          ...(isCurrent
            ? [
                {
                  key: 'pending',
                  value: view.pending === null ? '—' : money(view.pending),
                  // 待領不是漲跌，用提醒色
                  tone: view.pending === null ? undefined : ('warn' as const),
                  caption: (
                    <>
                      待領 · <span className="num">{view.pendingCount ?? '—'}</span> 筆
                    </>
                  ),
                },
              ]
            : []),
        ]}
        actions={
          <>
            <YearStepper years={years} year={year} onChange={setYear} />
            {canEdit && (
              <button type="button" className="pill primary" onClick={() => open({ kind: 'dividendReward' })}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 5.5v13M5.5 12h13" />
                </svg>
                <span>登記股利</span>
              </button>
            )}
          </>
        }
      />

      <section className="wb-card iv-dt">
        <LedgerNotices
          className="iv-notice"
          books={[
            { label: LEDGER_LABELS.rewards, ledger: rewards },
            { label: LEDGER_LABELS.dividends, ledger: dividends },
          ]}
        />

        <div className="iv-table" role="table" aria-label="股息">
          <div className="iv-dt-head" role="row">
            <span role="columnheader">股票</span>
            <span role="columnheader">種類</span>
            <span role="columnheader" className="r">每股</span>
            <span role="columnheader" className="r">股數</span>
            <span role="columnheader" className="r">金額</span>
            <span role="columnheader">狀態</span>
            {canEdit && <ToolsHead />}
          </div>

          <div className="iv-dt-body" role="rowgroup">
            {loading && view.rows.length === 0 && <EmptyRow cols={cols}>讀取中…</EmptyRow>}
            {/* 有一本讀取失敗（而且沒有讀到過）：表身不能空白 —— 講失敗，不說「沒有股息」 */}
            {!loading && !view.complete && view.rows.length === 0 && (
              <EmptyRow cols={cols}>{pendingText([dividends, rewards])}</EmptyRow>
            )}
            {view.complete && view.rows.length === 0 && (
              <EmptyRow cols={cols}>
                {`${yearLabel}還沒有股息。${canEdit && isCurrent ? '除息公告後按右上「登記股利」掛進待領，入帳時再領取。' : ''}`}
              </EmptyRow>
            )}
            {view.rows.map((d) => {
              const expanded = openRows.has(d.key);
              const pending = d.status === 'pending';
              return (
                <Fragment key={d.key}>
                  <div
                    className={`iv-dt-row${expanded ? ' open' : ''}`}
                    role="row"
                    tabIndex={0}
                    data-focus-key={`dividend:${d.id}`}
                    aria-expanded={expanded}
                    title={pending ? '點一下看備註與登記日' : '點一下看入帳帳戶與備註'}
                    onClick={() => toggle(d.key)}
                    onKeyDown={(e) => onRowKey(e, d.key)}
                  >
                    <span role="cell" className="stk">
                      <span className="code">{d.symbol}</span>
                      <span className="name">{d.name}</span>
                    </span>
                    <span role="cell" className="k">{d.kind}</span>
                    <span role="cell" className="q">{perShareText(d.perShare)}</span>
                    <span role="cell" className="q">{d.shares === null ? '—' : d.shares.toLocaleString('zh-TW')}</span>
                    <span role="cell" className="a">{money(d.amount)}</span>
                    <span role="cell" className="st">
                      <Badge tone={pending ? 'warn' : 'neutral'}>{pending ? '待領' : '已領'}</Badge>
                      {/* 去年的待領在 1 月還掛著：寫出年份，不然 09/25 看起來像今年 */}
                      {d.date && <span className="dt">{shortDate(d.date, now)}</span>}
                    </span>
                    {canEdit && (
                      <span className="row-tools" role="cell" onClick={(e) => e.stopPropagation()}>
                        {pending && d.reward ? (
                          <>
                            <button
                              type="button"
                              className="pill sm primary"
                              onClick={() => open({ kind: 'dividendClaim', rewardId: d.id })}
                            >
                              領取
                            </button>
                            <IconButton
                              className="danger"
                              label={`丟棄 ${d.symbol} 待領`}
                              icon="close"
                              onClick={() => discardReward(ask, rewards, d.reward!)}
                            />
                          </>
                        ) : (
                          d.dividend && (
                            <IconButton
                              className="danger"
                              label={`刪除 ${d.date ?? ''} ${d.symbol} 股息紀錄`}
                              icon="trash"
                              onClick={() => deleteDividend(ask, dividends, d.dividend!)}
                            />
                          )
                        )}
                      </span>
                    )}
                  </div>
                  {expanded && (
                    <div className="iv-dt-detail" role="row">
                      <div role="cell" aria-colspan={cols}>
                        <FactStrip facts={dividendFacts(d)} />
                      </div>
                    </div>
                  )}
                </Fragment>
              );
            })}
          </div>
        </div>

        <div
          className="wb-card-foot"
          title={
            dividends.data
              ? `全部年度累計已領 ${dividends.data.summary.count} 筆 · ${money(dividends.data.summary.totalAmount)}`
              : undefined
          }
        >
          <span className="k">{year} 合計</span>
          <span className="v">{money(view.total)}</span>
        </div>
      </section>
    </div>
  );
}
