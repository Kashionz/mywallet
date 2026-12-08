import CategoryBars from '../../components/wb/CategoryBars';
import { ratioPct, twdMoney, twdSigned } from '../../format';
import { pendingText } from '../../hooks/ledgerStatus';
import { monthBounds, monthFlow, monthLabel, monthOverMonth } from '../../selectors/cashflow';
import { shiftMonth } from '../../selectors/dates';
import { cashflowBars } from '../../selectors/overview';
import { useFlowMonth } from '../../state/flowMonth';
import type { FlowPageProps } from '../flow/LedgerPage';
import { monthSeries, savingsRate } from '../flow/parts/cashflow';
import { categoryItems, drillCategory } from '../flow/parts/categories';
import FlowMonth from '../flow/parts/FlowMonth';
import { fillStyle } from '../../components/wb/barFill';

const pctOrDash = (r: number | null): string => (r === null ? '—' : ratioPct(r));

/**
 * 手機 收支 › 現金流，跟桌機同樣的順序：月份 → 這個月的收入／支出／還款與淨流入、
 * 儲蓄率 → 支出分類（點了到流水只看它）→ 近 6 個月。淨流入的大數字在上面的 hero。
 * 中性色：收入次色、支出與還款灰，淨流入與相較上月不套漲跌色。
 */
export default function MobileFlowCashflow(props: FlowPageProps) {
  const { flow, ledgers } = props;
  const [month, current] = useFlowMonth();
  const books = [ledgers.expenses, ledgers.incomes, ledgers.recurringExpenses, ledgers.repayments];
  const m = flow ? monthFlow(flow, month) : null;
  const bars = cashflowBars(m ?? { income: 0, expense: 0, repayment: 0, net: 0, count: 0, skipped: 0 });
  const cats = categoryItems(flow, month);
  const mom = flow ? monthOverMonth(flow, month) : null;
  const series = flow ? [...monthSeries(flow, month, monthBounds(flow, current).min)].reverse() : [];

  return (
    <div className="fl-m-page fl-m-cf">
      <div className="fl-m-bar">
        <FlowMonth flow={flow} className="fl-m-month" />
      </div>

      <section className="fl-m-sec" aria-label={`${monthLabel(month, current)}現金流`}>
        <div className="fl-m-sec-head">
          <h2 className="fl-m-h">{monthLabel(month, current)}現金流</h2>
        </div>
        <div className="ov-fbars">
          {bars.map((b) => (
            <div key={b.key} className={`ov-fbar ${b.key}`}>
              <span className="k">{b.label}</span>
              <span className="track">
                <span className="fill fx-fill" style={fillStyle(b.ratio * 100)} />
              </span>
              <span className="v num">{m ? twdMoney(b.amount) : '—'}</span>
            </div>
          ))}
        </div>
        <div className="fl-m-foot">
          <span className="k">淨流入 · 儲蓄率 {m ? pctOrDash(savingsRate(m)) : '—'}</span>
          <span className="v">{m ? twdSigned(m.net) : '—'}</span>
        </div>
      </section>

      <section className="fl-m-sec" aria-label="分類佔比">
        <div className="fl-m-sec-head">
          <h2 className="fl-m-h">支出分類</h2>
        </div>
        {flow ? (
          <CategoryBars
            items={cats}
            barHeight={7}
            gap={13}
            empty={`${monthLabel(month)}還沒有支出。`}
            onSelect={(key) => drillCategory(props, key)}
          />
        ) : (
          <div className="wb-empty">{pendingText(books, true)}</div>
        )}
        <div className="fl-m-foot">
          <span className="k">相較 {monthLabel(shiftMonth(month, -1))}</span>
          <span className="v">{mom === null ? '—' : twdSigned(mom)}</span>
        </div>
      </section>

      <section className="fl-m-sec" aria-label="近 6 個月">
        <div className="fl-m-sec-head">
          <h2 className="fl-m-h">近 6 個月</h2>
        </div>
        {!flow ? (
          <div className="wb-empty">{pendingText(books, true)}</div>
        ) : (
          <div className="fl-m-trend">
            {series.map((p) => (
              <div key={p.month} className={`fl-m-trow${p.month === month ? ' on' : ''}`}>
                <span className="who">
                  <span className="t">{monthLabel(p.month, current)}</span>
                  <span className="s">
                    收入 <span className="num">{twdMoney(p.income)}</span> · 支出＋還款{' '}
                    <span className="num">{twdMoney(p.expense + p.repayment)}</span>
                  </span>
                </span>
                <span className="amt num">{twdSigned(p.net)}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
