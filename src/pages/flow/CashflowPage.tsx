import AnimatedNumber from '../../components/AnimatedNumber';
import PageSummary from '../../components/wb/PageSummary';
import { ratioPct, twdMoney, twdSigned } from '../../format';
import { pendingText } from '../../hooks/ledgerStatus';
import { monthBounds, monthFlow, monthLabel } from '../../selectors/cashflow';
import CashflowCards from '../overview/parts/CashflowCards';
import { useFlowMonth } from '../../state/flowMonth';
import type { FlowPageProps } from './LedgerPage';
import { drillCategory } from './parts/categories';
import FlowMonth from './parts/FlowMonth';
import MonthBars from './parts/MonthBars';
import { monthSeries, savingsRate } from './parts/cashflow';

const pctOrDash = (r: number | null): string => (r === null ? '—' : ratioPct(r));

/**
 * 收支 › 現金流。摘要列是選中月份的淨流入；下面是那個月的收入／支出／還款與
 * 支出分類（點分類到流水只看它），再下面是近 6 個月的趨勢（圖 ＋ 表）。
 * 月份跟流水、分類同一個。金額都是記下來的收支，不動現金；中性色，不套漲跌色。
 */
export default function CashflowPage(props: FlowPageProps) {
  const { flow, ledgers } = props;
  const [month, current] = useFlowMonth();
  const books = [ledgers.expenses, ledgers.incomes, ledgers.recurringExpenses, ledgers.repayments];
  const m = flow ? monthFlow(flow, month) : null;
  const series = flow ? monthSeries(flow, month, monthBounds(flow, current).min) : [];
  const rate = m ? savingsRate(m) : null;

  return (
    <div className="wb-page fl-page fl-cf-page">
      <PageSummary
        label={`${monthLabel(month, current)}淨流入`}
        value={m ? <AnimatedNumber key={month} value={m.net} signed /> : '—'}
        maskValue
        valueTitle="淨流入 = 收入 − 支出 − 還款（依實際收付日，外幣以目前匯率換成台幣）"
        stats={[
          { key: 'in', value: m ? twdMoney(m.income) : '—', caption: '收入' },
          { key: 'out', value: m ? twdMoney(m.expense) : '—', caption: '支出', title: '單筆消費 ＋ 固定支出' },
          { key: 'rep', value: m ? twdMoney(m.repayment) : '—', caption: '還款' },
          {
            key: 'rate',
            value: m ? pctOrDash(rate) : '—',
            caption: '儲蓄率',
            title: '淨流入 ÷ 收入（這個月沒有收入就不算）',
          },
        ]}
        actions={<FlowMonth flow={flow} />}
      />

      <CashflowCards
        flow={flow}
        books={books}
        now={new Date()}
        month={month}
        onCategory={(key) => drillCategory(props, key)}
      />

      <section className="fl-sec fl-trend" aria-label="近 6 個月">
        <div className="fl-sec-head">
          <h2 className="fl-h">近 6 個月</h2>
          <span className="fl-legend" aria-hidden="true">
            <span>
              <s className="in" />
              收入
            </span>
            <span>
              <s className="exp" />
              支出
            </span>
            <span>
              <s className="rep" />
              還款
            </span>
          </span>
        </div>
        {!flow ? (
          <div className="wb-empty">{pendingText(books)}</div>
        ) : (
          <div className="fl-trend-body">
            <MonthBars series={series} month={month} />
            <div className="fl-ttable" role="table" aria-label="近 6 個月收支">
              <div className="fl-thead" role="row">
                <span role="columnheader">月份</span>
                <span role="columnheader" className="r">
                  收入
                </span>
                <span role="columnheader" className="r">
                  支出
                </span>
                <span role="columnheader" className="r">
                  還款
                </span>
                <span role="columnheader" className="r">
                  淨流入
                </span>
                <span role="columnheader" className="r">
                  儲蓄率
                </span>
              </div>
              <div role="rowgroup">
                {[...series].reverse().map((p) => (
                  <div key={p.month} className={`fl-trow${p.month === month ? ' on' : ''}`} role="row">
                    <span className="mo" role="cell">
                      {monthLabel(p.month, current)}
                    </span>
                    <span className="num" role="cell">
                      {twdMoney(p.income)}
                    </span>
                    <span className="num" role="cell">
                      {twdMoney(p.expense)}
                    </span>
                    <span className="num" role="cell">
                      {twdMoney(p.repayment)}
                    </span>
                    <span className="num net" role="cell">
                      {twdSigned(p.net)}
                    </span>
                    <span className="num" role="cell">
                      {pctOrDash(savingsRate(p))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
