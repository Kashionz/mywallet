import { useMemo, useState } from 'react';
import { api } from '../api';
import ExpenseCategoryPie from '../components/ExpenseCategoryPie';
import ExpenseMonthlyTable from '../components/ExpenseMonthlyTable';
import ExpenseTable from '../components/ExpenseTable';
import MotionPanel from '../components/MotionPanel';
import { money2 } from '../format';
import type { Ledger } from '../hooks/useLedger';
import type { Expense, ExpensesResponse } from '../types';
import type { PageProps } from './types';

const EXPENSES_PER_PAGE = 10;

interface Props extends PageProps {
  expenses: Ledger<ExpensesResponse>;
}

export default function ExpensesPage({ canEdit, open, ask, expenses }: Props) {
  const [year, setYear] = useState('');
  const [month, setMonth] = useState('');
  const [category, setCategory] = useState('');
  const [query, setQuery] = useState('');
  const [breakdownCurrency, setBreakdownCurrency] = useState('TWD');
  const [managingCategories, setManagingCategories] = useState(false);
  const [newCategory, setNewCategory] = useState('');
  const [categoryBusy, setCategoryBusy] = useState(false);
  const [categoryError, setCategoryError] = useState('');
  const [page, setPage] = useState(1);
  const all = expenses.data?.expenses ?? [];
  const managedCategories = expenses.data?.categories ?? [];
  const filterCategories = useMemo(
    () => Array.from(new Set([...managedCategories, ...all.map((row) => row.category)])),
    [managedCategories, all],
  );

  const addCategory = async () => {
    const name = newCategory.trim();
    if (!name || categoryBusy) return;
    setCategoryBusy(true);
    setCategoryError('');
    try {
      await api.createExpenseCategory(name);
      setNewCategory('');
      expenses.setNotice(`已新增分類「${name}」。`);
      await expenses.reload();
    } catch (error) {
      setCategoryError(error instanceof Error ? error.message : '新增分類失敗');
    } finally {
      setCategoryBusy(false);
    }
  };

  const removeCategory = (name: string) => {
    const used = all.filter((row) => row.category === name).length;
    ask(
      '刪除消費分類',
      used
        ? `「${name}」仍有 ${used} 筆紀錄。刪除後既有紀錄不會變更，只會從新增時的選項移除。`
        : `確定刪除分類「${name}」？`,
      async () => {
        await api.deleteExpenseCategory(name);
        if (category === name) setCategory('');
        expenses.setNotice(`已刪除分類「${name}」，既有紀錄未變更。`);
        await expenses.reload();
      },
    );
  };

  const years = useMemo(
    () => Array.from(new Set(all.map((row) => row.date.slice(0, 4)))).filter(Boolean).sort().reverse(),
    [all],
  );
  const months = useMemo(
    () => Array.from(new Set(all
      .filter((row) => !year || row.date.startsWith(`${year}-`))
      .map((row) => row.date.slice(0, 7))))
      .filter((value) => /^\d{4}-\d{2}$/.test(value))
      .sort()
      .reverse(),
    [all, year],
  );
  const comparableRows = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('zh-Hant');
    return all.filter((row) => {
      if (year && !row.date.startsWith(`${year}-`)) return false;
      if (category && row.category !== category) return false;
      if (!needle) return true;
      return [row.title, row.category, row.merchant, row.note]
        .join(' ')
        .toLocaleLowerCase('zh-Hant')
        .includes(needle);
    });
  }, [all, year, category, query]);
  const rows = useMemo(
    () => month ? comparableRows.filter((row) => row.date.startsWith(`${month}-`)) : comparableRows,
    [comparableRows, month],
  );
  const pageCount = Math.max(1, Math.ceil(rows.length / EXPENSES_PER_PAGE));
  const currentPage = Math.min(page, pageCount);
  const pageRows = useMemo(
    () => rows.slice((currentPage - 1) * EXPENSES_PER_PAGE, currentPage * EXPENSES_PER_PAGE),
    [rows, currentPage],
  );
  const visiblePages = useMemo(() => {
    if (pageCount <= 5) return Array.from({ length: pageCount }, (_, index) => index + 1);
    return Array.from(new Set([1, currentPage - 1, currentPage, currentPage + 1, pageCount]))
      .filter((value) => value >= 1 && value <= pageCount)
      .sort((a, b) => a - b);
  }, [currentPage, pageCount]);

  const totals = useMemo(() => {
    const result = new Map<string, { amount: number; count: number; largest: Expense }>();
    for (const row of rows) {
      const hit = result.get(row.currency);
      if (!hit) result.set(row.currency, { amount: row.amount, count: 1, largest: row });
      else {
        hit.amount += row.amount;
        hit.count += 1;
        if (row.amount > hit.largest.amount) hit.largest = row;
      }
    }
    return Array.from(result, ([currency, value]) => ({ currency, ...value }))
      .sort((a, b) => a.currency === 'TWD' ? -1 : b.currency === 'TWD' ? 1 : a.currency.localeCompare(b.currency));
  }, [rows]);
  const activeCurrency = totals.some((item) => item.currency === breakdownCurrency)
    ? breakdownCurrency
    : totals[0]?.currency ?? 'TWD';
  const categoryTotals = useMemo(() => {
    const result = new Map<string, number>();
    for (const row of rows) {
      if (row.currency !== activeCurrency) continue;
      result.set(row.category, (result.get(row.category) ?? 0) + row.amount);
    }
    return Array.from(result, ([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount);
  }, [rows, activeCurrency]);
  const categoryMax = categoryTotals[0]?.amount ?? 0;

  return (
    <>
    <MotionPanel className="glass panel expense-records-panel" index={2}>
      <div className="panel-head">
        <div>
          <h2>消費紀錄</h2>
          <span className="sub">大筆消費的獨立流水帳，不影響資產或負債</span>
        </div>
        <span className="grow" />
        {canEdit && <button className="btn" onClick={() => setManagingCategories((value) => !value)}>
          {managingCategories ? '收合分類' : '管理分類'}
        </button>}
        {canEdit && <button className="btn primary" onClick={() => open({ kind: 'expense' })}>＋ 新增消費</button>}
      </div>

      {managingCategories && <section className="expense-category-manager" aria-label="管理消費分類">
        <div className="expense-category-add">
          <div>
            <strong>消費分類</strong>
            <span>新增常用分類，或移除不需要的選項；既有紀錄不會被改寫。</span>
          </div>
          <div className="expense-category-input">
            <input
              aria-label="新分類名稱"
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void addCategory(); }}
              placeholder="例如：攝影器材"
              maxLength={30}
            />
            <button className="btn primary" disabled={!newCategory.trim() || categoryBusy} onClick={() => void addCategory()}>
              {categoryBusy ? '新增中…' : '新增'}
            </button>
          </div>
        </div>
        {categoryError && <div className="notice err">{categoryError}</div>}
        <div className="expense-category-chips">
          {managedCategories.map((name) => <span className="expense-category-chip" key={name}>
            {name}
            <button type="button" aria-label={`刪除分類 ${name}`} onClick={() => removeCategory(name)}>×</button>
          </span>)}
          {!managedCategories.length && <span className="sub">目前沒有分類，可在上方新增。</span>}
        </div>
      </section>}

      <div className="expense-filters" aria-label="篩選消費紀錄">
        <select aria-label="年度" value={year} onChange={(e) => { setYear(e.target.value); setMonth(''); setPage(1); }}>
          <option value="">全部年度</option>
          {years.map((value) => <option key={value} value={value}>{value} 年</option>)}
        </select>
        <select aria-label="月份" value={month} onChange={(e) => { setMonth(e.target.value); setPage(1); }}>
          <option value="">全部月份</option>
          {months.map((value) => <option key={value} value={value}>
            {year ? `${Number(value.slice(5, 7))} 月` : `${value.slice(0, 4)} 年 ${Number(value.slice(5, 7))} 月`}
          </option>)}
        </select>
        <select aria-label="分類" value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }}>
          <option value="">全部分類</option>
          {filterCategories.map((value) => <option key={value} value={value}>{value}</option>)}
        </select>
        <input aria-label="搜尋消費" value={query} onChange={(e) => { setQuery(e.target.value); setPage(1); }} placeholder="搜尋項目、商家或備註" />
      </div>

      {expenses.notice && <div className="notice info">{expenses.notice}</div>}
      {expenses.error && <div className="notice err">{expenses.error}</div>}

      <ExpenseTable
        rows={pageRows}
        onEdit={canEdit ? (row) => open({ kind: 'expense', row }) : undefined}
        onDelete={canEdit ? (row) => ask(
          '刪除消費紀錄',
          `確定刪除 ${row.date}「${row.title} ${money2(row.amount)} ${row.currency}」？`,
          async () => {
            await api.deleteExpense(row.id);
            expenses.setNotice('已刪除消費紀錄。');
            await expenses.reload();
          },
        ) : undefined}
      />
      {rows.length > 0 && <nav className="expense-pagination" aria-label="消費紀錄分頁">
        <span className="expense-page-summary">
          顯示 {(currentPage - 1) * EXPENSES_PER_PAGE + 1}–{Math.min(currentPage * EXPENSES_PER_PAGE, rows.length)}，共 {rows.length} 筆
        </span>
        {pageCount > 1 && <div className="expense-page-controls">
          <button className="btn ghost" type="button" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>
            上一頁
          </button>
          {visiblePages.map((pageNumber, index) => <span className="expense-page-slot" key={pageNumber}>
            {index > 0 && pageNumber - visiblePages[index - 1] > 1 && <span className="expense-page-ellipsis" aria-hidden="true">…</span>}
            <button
              className={`btn expense-page-button${pageNumber === currentPage ? ' active' : ''}`}
              type="button"
              aria-label={`第 ${pageNumber} 頁`}
              aria-current={pageNumber === currentPage ? 'page' : undefined}
              onClick={() => setPage(pageNumber)}
            >
              {pageNumber}
            </button>
          </span>)}
          <button className="btn ghost" type="button" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}>
            下一頁
          </button>
        </div>}
      </nav>}
    </MotionPanel>
    <MotionPanel className="glass panel expense-analytics-panel" index={3}>
      <div className="panel-head">
        <div>
          <h2>消費統計</h2>
          <span className="sub">依目前的年度、月份、分類與關鍵字篩選結果計算</span>
        </div>
      </div>

      <div className="expense-analytics-grid">
        <section className="expense-metric-card expense-monthly-card" aria-labelledby="expense-monthly-title">
          <div className="expense-card-head">
            <div>
              <span className="expense-card-kicker">MONTHLY</span>
              <h3 id="expense-monthly-title">每月支出</h3>
              <span className="expense-monthly-description">依年度、分類與關鍵字彙整；月份篩選不影響比較表</span>
            </div>
          </div>
          <ExpenseMonthlyTable rows={comparableRows} selectedMonth={month} />
        </section>
        {totals.length > 0 ? <>
          <section className="expense-metric-card expense-totals-card" aria-labelledby="expense-total-title">
          <div className="expense-card-head">
            <div>
              <span className="expense-card-kicker">SUMMARY</span>
              <h3 id="expense-total-title">合計</h3>
            </div>
            <span className="expense-record-count">{rows.length} 筆</span>
          </div>
          <div className="expense-total-list">
            {totals.map((total) => <div className="expense-total-row" key={total.currency}>
              <span>{total.currency}</span>
              <strong>{money2(total.amount)}</strong>
              <small>最大單筆：{total.largest.title} · {money2(total.largest.amount)}</small>
            </div>)}
          </div>
          </section>

          <section className="expense-metric-card expense-breakdown-card" aria-labelledby="expense-breakdown-title">
          <div className="expense-card-head">
            <div>
              <span className="expense-card-kicker">BREAKDOWN</span>
              <h3 id="expense-breakdown-title">分類分布</h3>
            </div>
            <select aria-label="分類分布幣別" value={activeCurrency} onChange={(e) => setBreakdownCurrency(e.target.value)}>
              {totals.map((item) => <option key={item.currency} value={item.currency}>{item.currency}</option>)}
            </select>
          </div>
          <ExpenseCategoryPie currency={activeCurrency} slices={categoryTotals} />
          <div className="expense-bars" aria-label={`${activeCurrency} 分類金額`}>
            {categoryTotals.map((item, index) => <div className="expense-bar-row" key={item.name}>
              <span>{item.name}</span>
              <span className="expense-bar-track"><i style={{
                width: `${categoryMax ? (item.amount / categoryMax) * 100 : 0}%`,
                background: `var(--chart-${(index % 8) + 1})`,
              }} /></span>
              <strong>{money2(item.amount)}</strong>
            </div>)}
          </div>
          </section>
        </> : <div className="empty expense-analytics-empty">目前的篩選條件沒有可統計的消費紀錄。</div>}
      </div>
    </MotionPanel>
    </>
  );
}
