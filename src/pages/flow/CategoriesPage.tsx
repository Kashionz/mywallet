import type { KeyboardEvent } from 'react';
import AnimatedNumber from '../../components/AnimatedNumber';
import PageSummary from '../../components/wb/PageSummary';
import { EmptyRow } from '../../components/wb/Table';
import { ratioPct, twdMoney } from '../../format';
import { pendingText } from '../../hooks/ledgerStatus';
import { monthFlow, monthLabel, monthOverMonth } from '../../selectors/cashflow';
import { shiftMonth } from '../../selectors/dates';
import { useFlowMonth } from '../../state/flowMonth';
import type { FlowPageProps } from './LedgerPage';
import { categoryCompare, deltaText, drillCategory, type CategoryCompareRow } from './parts/categories';
import FlowMonth from './parts/FlowMonth';
import { fillStyle } from '../../components/wb/barFill';

/**
 * 收支 › 分類。一個月的支出依分類拆開：金額、佔比、筆數，跟上個月比。
 * 每一列點下去到流水、只看這個分類。月份跟流水、現金流同一個。
 *
 * 增減用中性色 —— 收支是記下來的數字，不是漲跌（不套 `.up` / `.down`）。
 */
export default function CategoriesPage(props: FlowPageProps) {
  const { canEdit, open, flow, ledgers } = props;
  const [month, current] = useFlowMonth();
  const rows = categoryCompare(flow, month);
  const m = flow ? monthFlow(flow, month) : null;
  const mom = flow ? monthOverMonth(flow, month) : null;
  const prev = shiftMonth(month, -1);
  const top = rows[0] && rows[0].amount > 0 ? rows[0] : null;
  const books = [ledgers.expenses, ledgers.incomes, ledgers.recurringExpenses, ledgers.repayments];
  const live = rows.filter((r) => r.amount > 0).length;

  const onKey = (e: KeyboardEvent, row: CategoryCompareRow) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      drillCategory(props, row.key);
    }
  };

  return (
    <div className="wb-page fl-page fl-scroll fl-cat-page">
      <PageSummary
        label={`${monthLabel(month, current)}支出`}
        value={m ? <AnimatedNumber key={month} value={m.expense} /> : '—'}
        maskValue
        valueTitle="單筆消費 ＋ 固定支出（依實際付款日，外幣以目前匯率換成台幣）。還款不是花掉的錢，不算在內"
        stats={[
          {
            key: 'mom',
            value: flow ? deltaText(mom) : '—',
            caption: `相較 ${monthLabel(prev)}`,
            title: mom === null ? `${monthLabel(prev)}沒有任何紀錄，不比較` : '這個月的支出比上個月多（+）或少（−）多少',
          },
          {
            key: 'top',
            value: top ? `${top.label} ${ratioPct(top.share)}` : '—',
            caption: '最大分類',
          },
          { key: 'n', value: flow ? `${live} 個` : '—', caption: '分類' },
        ]}
        actions={
          <>
            <FlowMonth flow={flow} />
            {canEdit && (
              <button type="button" className="pill primary" onClick={() => open({ kind: 'expenseCategories' })}>
                管理分類
              </button>
            )}
          </>
        }
      />

      <section className="fl-sec fl-cat-sec" aria-label="分類明細">
        <div className="fl-sec-head">
          <h2 className="fl-h">分類明細</h2>
          <span className="fl-sec-meta">點一列看這個分類的流水</span>
        </div>
        <div className="fl-ctable" role="table" aria-label={`${monthLabel(month)}支出分類`}>
          <div className="fl-chead" role="row">
            <span role="columnheader">分類</span>
            <span role="columnheader">佔比</span>
            <span role="columnheader" className="r">
              筆數
            </span>
            <span role="columnheader" className="r">
              {monthLabel(month)}
            </span>
            <span role="columnheader" className="r">
              {monthLabel(prev)}
            </span>
            <span role="columnheader" className="r" title="這個月 − 上個月">
              增減
            </span>
          </div>
          <div className="fl-cbody" role="rowgroup">
            {rows.length === 0 && (
              <EmptyRow cols={6}>{flow ? `${monthLabel(month)}還沒有支出。` : pendingText(books)}</EmptyRow>
            )}
            {rows.map((row) => {
              const can = row.amount > 0;
              return (
                <div
                  key={row.key}
                  className={`fl-crow${can ? ' click' : ' gone'}`}
                  role="row"
                  tabIndex={can ? 0 : undefined}
                  aria-label={can ? `${row.label}：看這個分類的流水` : undefined}
                  title={can ? `看「${row.label}」的流水` : `${monthLabel(month)}沒有「${row.label}」的支出`}
                  onClick={can ? () => drillCategory(props, row.key) : undefined}
                  onKeyDown={can ? (e) => onKey(e, row) : undefined}
                >
                  <span className="n" role="cell">
                    <s style={{ background: row.color }} aria-hidden="true" />
                    {row.label}
                  </span>
                  <span className="sh" role="cell">
                    <span className="track" aria-hidden="true">
                      <span className="fill fx-fill" style={fillStyle(row.share * 100, { background: row.color })} />
                    </span>
                    <span className="p num">{ratioPct(row.share)}</span>
                  </span>
                  <span className="k num" role="cell">
                    {row.count}
                  </span>
                  <span className="a num" role="cell">
                    {twdMoney(row.amount)}
                  </span>
                  <span className="pv num" role="cell">
                    {row.prev === null ? '—' : twdMoney(row.prev)}
                  </span>
                  <span className="dl num" role="cell">
                    {deltaText(row.delta)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
        <div className="fl-foot">
          <span className="k">{m ? `${live} 個分類 · 不含還款` : '—'}</span>
          <span className="v num">{m ? `合計 ${twdMoney(m.expense)}` : '—'}</span>
        </div>
      </section>
    </div>
  );
}
