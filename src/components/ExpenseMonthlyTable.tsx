import { useMemo } from 'react';
import { money2 } from '../format';
import type { Expense } from '../types';

interface Props {
  rows: Expense[];
  selectedMonth: string;
}

interface CurrencyTotal {
  currency: string;
  amount: number;
  count: number;
}

export default function ExpenseMonthlyTable({ rows, selectedMonth }: Props) {
  const months = useMemo(() => {
    const result = new Map<string, { count: number; currencies: Map<string, { amount: number; count: number }> }>();
    for (const row of rows) {
      const key = row.date.slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(key)) continue;
      const month = result.get(key) ?? { count: 0, currencies: new Map() };
      month.count += 1;
      const currency = month.currencies.get(row.currency) ?? { amount: 0, count: 0 };
      currency.amount += row.amount;
      currency.count += 1;
      month.currencies.set(row.currency, currency);
      result.set(key, month);
    }
    return Array.from(result, ([key, value]) => ({
      key,
      count: value.count,
      currencies: Array.from(value.currencies, ([currency, total]): CurrencyTotal => ({ currency, ...total }))
        .sort((a, b) => a.currency === 'TWD' ? -1 : b.currency === 'TWD' ? 1 : a.currency.localeCompare(b.currency)),
    })).sort((a, b) => b.key.localeCompare(a.key));
  }, [rows]);

  if (!months.length) return <div className="empty">目前的年度、分類與關鍵字沒有可比較的月份。</div>;

  return <div className="expense-monthly-table-wrap">
    <table className="table expense-monthly-table" aria-label="每月支出狀況">
      <colgroup>
        <col className="expense-monthly-col-month" />
        <col className="expense-monthly-col-count" />
        <col />
        <col />
      </colgroup>
      <thead><tr>
        <th>月份</th>
        <th className="num">筆數</th>
        <th className="num">支出合計</th>
        <th className="num">平均每筆</th>
      </tr></thead>
      <tbody>
        {months.map((item) => <tr className={item.key === selectedMonth ? 'active' : undefined} key={item.key}>
          <td>
            <strong>{item.key.slice(0, 4)} 年 {Number(item.key.slice(5, 7))} 月</strong>
            {item.key === selectedMonth && <small>目前查看</small>}
          </td>
          <td className="num">{item.count}</td>
          <td><CurrencyValues values={item.currencies} value={(item) => item.amount} /></td>
          <td><CurrencyValues values={item.currencies} value={(item) => item.amount / item.count} /></td>
        </tr>)}
      </tbody>
    </table>
  </div>;
}

function CurrencyValues({ values, value }: { values: CurrencyTotal[]; value: (item: CurrencyTotal) => number }) {
  return <div className="expense-monthly-values">
    {values.map((item) => <span key={item.currency}>
      <small>{item.currency}</small>
      <strong>{money2(value(item))}</strong>
    </span>)}
  </div>;
}
