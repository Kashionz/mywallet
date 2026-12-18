import { twdMoney, twdSigned } from '../../../format';
import { monthLabel } from '../../../selectors/cashflow';
import type { MonthPoint } from './cashflow';

/** 一根柱子的滑過說明：那個月的三個數字與淨流入 */
const pointTitle = (p: MonthPoint): string =>
  `${monthLabel(p.month, true)}：收入 ${twdMoney(p.income)}、支出 ${twdMoney(p.expense)}、還款 ${twdMoney(p.repayment)}，淨流入 ${twdSigned(p.net)}`;

/**
 * 近幾個月的收入與流出（支出 ＋ 還款疊在一起）。兩根一組、同一個刻度，沒有第二條軸。
 * 收入次色、支出與還款中性灰 —— 錢進出不是漲跌。下面的表就是同一份數字的文字版。
 */
export default function MonthBars({ series, month }: { series: MonthPoint[]; month: string }) {
  const max = Math.max(1, ...series.map((p) => Math.max(p.income, p.expense + p.repayment)));
  const h = (v: number) => `${(Math.max(0, v) / max) * 100}%`;
  return (
    <div className="fl-mbars" aria-hidden="true">
      {series.map((p) => (
        <div key={p.month} className={`fl-mbar${p.month === month ? ' on' : ''}`} title={pointTitle(p)}>
          <div className="cols">
            <span className="col in" style={{ height: h(p.income) }} />
            <span className="col out">
              <span className="seg rep" style={{ height: h(p.repayment) }} />
              <span className="seg exp" style={{ height: h(p.expense) }} />
            </span>
          </div>
          <span className="lbl num">{monthLabel(p.month)}</span>
        </div>
      ))}
    </div>
  );
}
