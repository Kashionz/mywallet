import { useMemo, useState } from 'react';
import { api } from '../api';
import CardList from '../components/list/CardList';
import CardMeta from '../components/list/CardMeta';
import CardRow from '../components/list/CardRow';
import IconButton from '../components/IconButton';
import MotionPanel from '../components/MotionPanel';
import { money2 } from '../format';
import type { Ledger } from '../hooks/useLedger';
import { useIsMobile } from '../hooks/useMediaQuery';
import type { Expense, ExpenseOccurrence, ExpensesResponse, IncomeOccurrence, IncomesResponse, RecurringExpensesResponse } from '../types';
import type { PageProps } from './types';

const ROWS_PER_PAGE = 15;

interface Props extends PageProps {
  incomes: Ledger<IncomesResponse>;
  expenses: Ledger<ExpensesResponse>;
  recurringExpenses: Ledger<RecurringExpensesResponse>;
  /** 收支群組把固定收支與流水拆成兩個子分頁；省略 = 兩段都顯示 */
  section?: 'all' | 'ledger' | 'recurring';
}

type FlowKind = 'income' | 'expense';

interface FlowRow {
  key: string;
  kind: FlowKind;
  date: string;
  ts: number;
  title: string;
  category: string;
  detail: string;
  currency: string;
  amount: number | null;
  status: string;
  income?: IncomeOccurrence;
  expense?: Expense;
  recurringExpense?: ExpenseOccurrence;
}

function searchable(row: FlowRow): string {
  return `${row.title} ${row.category} ${row.detail} ${row.status}`.toLocaleLowerCase('zh-Hant');
}

function dateParts(date: string): { year: string; monthDay: string } {
  const [year = '', month = '', day = ''] = date.split('-');
  return { year, monthDay: month && day ? `${month}/${day}` : date };
}

function kindLabel(row: FlowRow): string {
  if (row.income?.status === 'skipped' || row.recurringExpense?.status === 'skipped') return '略過';
  return row.kind === 'income' ? '收入' : '支出';
}

export default function IncomesPage({ canEdit, open, ask, incomes, expenses, recurringExpenses, section = 'all' }: Props) {
  const isMobile = useIsMobile();
  const [recurringMode, setRecurringMode] = useState<'income' | 'expense'>('income');
  const [year, setYear] = useState('');
  const [kind, setKind] = useState<'' | FlowKind>('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const incomeData = incomes.data;
  const rules = incomeData?.rules ?? [];
  const due = incomeData?.due ?? [];
  const recurringExpenseData = recurringExpenses.data;
  const expenseRules = recurringExpenseData?.rules ?? [];
  const expenseDue = recurringExpenseData?.due ?? [];

  const allRows = useMemo<FlowRow[]>(() => {
    const incomeRows: FlowRow[] = (incomeData?.occurrences ?? []).map((row) => ({
      key: `income-${row.id}`,
      kind: 'income',
      date: row.receivedDate || `${row.period}-01`,
      ts: row.ts,
      title: row.sourceName,
      category: row.category,
      detail: row.note,
      currency: row.currency,
      amount: row.status === 'received' ? row.amount : null,
      status: row.status === 'received' ? '已收到' : '已略過',
      income: row,
    }));
    const expenseRows: FlowRow[] = (expenses.data?.expenses ?? []).map((row) => ({
      key: `expense-${row.id}`,
      kind: 'expense',
      date: row.date,
      ts: row.ts,
      title: row.title,
      category: row.category,
      detail: [row.merchant, row.note].filter(Boolean).join(' · '),
      currency: row.currency,
      amount: row.amount,
      status: '已支出',
      expense: row,
    }));
    const recurringExpenseRows: FlowRow[] = (recurringExpenseData?.occurrences ?? []).map((row) => ({
      key: `recurring-expense-${row.id}`,
      kind: 'expense',
      date: row.paidDate || `${row.period}-01`,
      ts: row.ts,
      title: row.itemName,
      category: row.category,
      detail: [row.merchant, row.note].filter(Boolean).join(' · '),
      currency: row.currency,
      amount: row.status === 'paid' ? row.amount : null,
      status: row.status === 'paid' ? '已支付' : '已略過',
      recurringExpense: row,
    }));
    return [...incomeRows, ...expenseRows, ...recurringExpenseRows].sort((a, b) => b.date.localeCompare(a.date) || b.ts - a.ts);
  }, [expenses.data?.expenses, incomeData?.occurrences, recurringExpenseData?.occurrences]);

  const rows = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('zh-Hant');
    return allRows.filter((row) => {
      if (year && !row.date.startsWith(year)) return false;
      if (kind && row.kind !== kind) return false;
      return !needle || searchable(row).includes(needle);
    });
  }, [allRows, kind, query, year]);
  const years = useMemo(
    () => Array.from(new Set(allRows.map((row) => row.date.slice(0, 4)).filter(Boolean))).sort().reverse(),
    [allRows],
  );
  const pageCount = Math.max(1, Math.ceil(rows.length / ROWS_PER_PAGE));
  const currentPage = Math.min(page, pageCount);
  const pageRows = rows.slice((currentPage - 1) * ROWS_PER_PAGE, currentPage * ROWS_PER_PAGE);
  const ruleFor = (id: string) => rules.find((row) => row.id === id);
  const expenseRuleFor = (id: string) => expenseRules.find((row) => row.id === id);
  const resetPage = () => setPage(1);

  const editRow = (row: FlowRow) => {
    if (row.expense) open({ kind: 'expense', row: row.expense });
    else if (row.recurringExpense?.status === 'paid') open({ kind: 'expensePay', row: row.recurringExpense });
    else if (row.income?.status === 'received') open({ kind: 'incomeReceive', row: row.income });
  };

  const deleteRow = (row: FlowRow) => {
    if (row.expense) {
      ask('刪除支出', `確定刪除 ${row.date} 的「${row.title}」？`, async () => {
        await api.deleteExpense(row.expense!.id);
        expenses.setNotice('已刪除支出。');
        await expenses.reload();
      });
      return;
    }
    if (row.income) {
      ask('刪除流水紀錄', `刪除後 ${row.income.period} 會重新出現在待確認清單。`, async () => {
        await api.deleteIncomeOccurrence(row.income!.id);
        incomes.setNotice('已刪除收入流水。');
        await incomes.reload();
      });
      return;
    }
    if (row.recurringExpense) {
      ask('刪除固定支出流水', `刪除後 ${row.recurringExpense.period} 會重新出現在待確認清單。`, async () => {
        await api.deleteExpenseOccurrence(row.recurringExpense!.id);
        recurringExpenses.setNotice('已刪除固定支出流水。');
        await recurringExpenses.reload();
      });
    }
  };

  const rowActions = (row: FlowRow) => canEdit ? <div className="row-actions">
    {(row.expense || row.income?.status === 'received' || row.recurringExpense?.status === 'paid') && (
      <IconButton label={`編輯 ${row.title}`} icon="edit" onClick={() => editRow(row)} />
    )}
    <IconButton className="danger" label={`刪除 ${row.title}`} icon="trash" onClick={() => deleteRow(row)} />
  </div> : null;

  return <>
    {section !== 'ledger' && <MotionPanel className="glass panel cashflow-rules-panel" index={2}>
      <div className="panel-head cashflow-panel-head">
        <div>
          <span className="panel-kicker">RECURRING</span>
          <h2>固定收支</h2>
          <span className="sub">每月確認後寫入流水，不會自動調整現金或淨資產</span>
        </div>
        <span className="grow" />
        {canEdit && <button className="btn primary" onClick={() => open({ kind: recurringMode === 'income' ? 'incomeRule' : 'expenseRule' })}>＋ 新增固定{recurringMode === 'income' ? '收入' : '支出'}</button>}
      </div>
      <div className="cashflow-recurring-switch" role="tablist" aria-label="固定收支類型">
        <button role="tab" aria-selected={recurringMode === 'income'} className={recurringMode === 'income' ? 'active' : ''} onClick={() => setRecurringMode('income')}>固定收入<span>{due.length}</span></button>
        <button role="tab" aria-selected={recurringMode === 'expense'} className={recurringMode === 'expense' ? 'active' : ''} onClick={() => setRecurringMode('expense')}>固定支出<span>{expenseDue.length}</span></button>
      </div>
      {recurringMode === 'income' && incomes.notice && <div className="notice info">{incomes.notice}</div>}
      {recurringMode === 'income' && incomes.error && <div className="notice err">{incomes.error}</div>}
      {recurringMode === 'expense' && recurringExpenses.notice && <div className="notice info">{recurringExpenses.notice}</div>}
      {recurringMode === 'expense' && recurringExpenses.error && <div className="notice err">{recurringExpenses.error}</div>}

      <section className="cashflow-subsection" aria-labelledby="cashflow-due-title">
        <div className="cashflow-section-head">
          <div><h3 id="cashflow-due-title">待確認</h3><span>依預定日期排列本期{recurringMode === 'income' ? '收入' : '支出'}</span></div>
          <span className="cashflow-count">{recurringMode === 'income' ? due.length : expenseDue.length} 筆</span>
        </div>
        <div className="income-due-grid">
          {recurringMode === 'income' ? due.map((item) => {
            const rule = ruleFor(item.recurringIncomeId);
            if (!rule) return null;
            const stateLabel = item.state === 'overdue' ? '逾期' : item.state === 'due' ? '今日到期' : '本月待確認';
            return <article className={`income-due-card ${item.state}`} key={`${item.recurringIncomeId}-${item.period}`}>
              <div className="income-due-main">
                <div className="income-due-title"><h4>{rule.name}</h4><span className={`cashflow-state ${item.state}`}>{stateLabel}</span></div>
                <span>{rule.category} · 預定 {item.dueDate}</span>
              </div>
              <strong className="cashflow-amount income">＋{rule.currency} {money2(rule.expectedAmount)}</strong>
              {canEdit && <div className="income-actions">
                <button className="btn primary" onClick={() => open({ kind: 'incomeReceive', rule, period: item.period })}>確認收到</button>
                <button className="btn ghost" onClick={() => ask('略過本期', `確定略過 ${item.period} 的「${rule.name}」？`, async () => {
                  await api.skipIncome(rule.id, item.period);
                  incomes.setNotice('已略過本期收入。');
                  await incomes.reload();
                })}>略過</button>
              </div>}
            </article>;
          }) : expenseDue.map((item) => {
            const rule = expenseRuleFor(item.recurringExpenseId);
            if (!rule) return null;
            const stateLabel = item.state === 'overdue' ? '逾期' : item.state === 'due' ? '今日到期' : '本月待確認';
            return <article className={`income-due-card ${item.state}`} key={`${item.recurringExpenseId}-${item.period}`}>
              <div className="income-due-main">
                <div className="income-due-title"><h4>{rule.name}</h4><span className={`cashflow-state ${item.state}`}>{stateLabel}</span></div>
                <span>{rule.category} · 預定 {item.dueDate}{rule.merchant ? ` · ${rule.merchant}` : ''}</span>
              </div>
              <strong className="cashflow-amount expense">－{rule.currency} {money2(rule.expectedAmount)}</strong>
              {canEdit && <div className="income-actions">
                <button className="btn primary" onClick={() => open({ kind: 'expensePay', rule, period: item.period })}>確認支付</button>
                <button className="btn ghost" onClick={() => ask('略過本期', `確定略過 ${item.period} 的「${rule.name}」？`, async () => {
                  await api.skipRecurringExpense(rule.id, item.period);
                  recurringExpenses.setNotice('已略過本期支出。');
                  await recurringExpenses.reload();
                })}>略過</button>
              </div>}
            </article>;
          })}
          {recurringMode === 'income' && !due.length && <div className="cashflow-quiet-empty"><span>✓</span><div><strong>本月已處理完成</strong><small>目前沒有待確認的固定收入。</small></div></div>}
          {recurringMode === 'expense' && !expenseDue.length && <div className="cashflow-quiet-empty"><span>✓</span><div><strong>本月已處理完成</strong><small>目前沒有待確認的固定支出。</small></div></div>}
        </div>
      </section>

      <section className="cashflow-rule-section" aria-labelledby="cashflow-rules-title">
        <div className="cashflow-rule-heading">
          <h3 id="cashflow-rules-title">{recurringMode === 'income' ? '收入來源' : '支出項目'}</h3>
          <span>{recurringMode === 'income' ? rules.length : expenseRules.length} 項</span>
        </div>
        {(recurringMode === 'income' ? rules.length : expenseRules.length) > 0 ? <div className="income-rule-list">
          {recurringMode === 'income' ? rules.map((rule) => <article className="income-rule-row" key={rule.id} data-inactive={!rule.active || undefined}>
            <div className="income-rule-identity"><div><strong>{rule.name}</strong><span><span className={`income-rule-status ${rule.active ? 'active' : 'inactive'}`}>{rule.active ? '啟用中' : '已停用'}</span><span aria-hidden="true"> · </span>{rule.category} · 每月 {rule.dayOfMonth} 日</span></div></div>
            <strong className="income-rule-amount">{rule.currency} {money2(rule.expectedAmount)}</strong>
            {canEdit && rule.active && <div className="income-rule-controls"><button className="btn ghost" onClick={() => open({ kind: 'incomeRule', row: rule })}>編輯</button><button className="btn ghost" onClick={() => ask('停用固定收入', `停用「${rule.name}」後不再產生未來待確認項目，歷史流水會保留。`, async () => {
                await api.archiveRecurringIncome(rule.id);
                incomes.setNotice('已停用固定收入。');
                await incomes.reload();
              })}>停用</button></div>}
          </article>) : expenseRules.map((rule) => <article className="income-rule-row" key={rule.id} data-inactive={!rule.active || undefined}>
            <div className="income-rule-identity"><div><strong>{rule.name}</strong><span><span className={`income-rule-status ${rule.active ? 'active' : 'inactive'}`}>{rule.active ? '啟用中' : '已停用'}</span><span aria-hidden="true"> · </span>{rule.category} · 每月 {rule.dayOfMonth} 日{rule.merchant ? ` · ${rule.merchant}` : ''}</span></div></div>
            <strong className="income-rule-amount">{rule.currency} {money2(rule.expectedAmount)}</strong>
            {canEdit && rule.active && <div className="income-rule-controls"><button className="btn ghost" onClick={() => open({ kind: 'expenseRule', row: rule })}>編輯</button><button className="btn ghost" onClick={() => ask('停用固定支出', `停用「${rule.name}」後不再產生未來待確認項目，歷史流水會保留。`, async () => {
                await api.archiveRecurringExpense(rule.id);
                recurringExpenses.setNotice('已停用固定支出。');
                await recurringExpenses.reload();
              })}>停用</button></div>}
          </article>)}
        </div> : <div className="cashflow-rule-empty">
          <span aria-hidden="true">＋</span>
          <div><strong>{recurringMode === 'income' ? '尚未建立固定收入' : '尚未建立固定支出'}</strong><small>{recurringMode === 'income' ? '新增後可在這裡管理來源。' : '新增後可在這裡管理項目。'}</small></div>
        </div>}
      </section>
    </MotionPanel>}

    {section !== 'recurring' && <MotionPanel className="glass panel cashflow-ledger-panel" index={3}>
      <div className="panel-head cashflow-panel-head">
        <div>
          <span className="panel-kicker">LEDGER</span>
          <h2>流水明細</h2>
          <span className="sub">收入與支出集中在這裡，僅記錄、不連動現金</span>
        </div>
        <span className="grow" />
        {canEdit && <button className="btn primary expense-cta" onClick={() => open({ kind: 'expense' })}>－ 新增支出</button>}
      </div>
      {expenses.notice && <div className="notice info">{expenses.notice}</div>}
      {expenses.error && <div className="notice err">{expenses.error}</div>}
      {/* 固定收支拆到另一個子分頁時，流水裡的收入／固定支出刪改訊息與讀取錯誤要在這裡講 */}
      {section === 'ledger' && <>
        {incomes.notice && <div className="notice info">{incomes.notice}</div>}
        {incomes.error && <div className="notice err">{incomes.error}</div>}
        {recurringExpenses.notice && <div className="notice info">{recurringExpenses.notice}</div>}
        {recurringExpenses.error && <div className="notice err">{recurringExpenses.error}</div>}
      </>}

      <div className="cashflow-toolbar" aria-label="篩選流水明細">
        <select aria-label="流水年度" value={year} onChange={(e) => { setYear(e.target.value); resetPage(); }}>
          <option value="">全部年度</option>
          {years.map((value) => <option key={value} value={value}>{value} 年</option>)}
        </select>
        <select aria-label="流水類型" value={kind} onChange={(e) => { setKind(e.target.value as '' | FlowKind); resetPage(); }}>
          <option value="">全部收支</option><option value="income">只看收入</option><option value="expense">只看支出</option>
        </select>
        <input aria-label="搜尋流水" value={query} onChange={(e) => { setQuery(e.target.value); resetPage(); }} placeholder="搜尋項目、分類、商家或備註" />
        <span className="cashflow-result-count">{rows.length} 筆</span>
      </div>

      {isMobile && pageRows.length > 0 ? <CardList className="cashflow-card-list">
        {pageRows.map((row, index) => <CardRow
          key={row.key}
          index={index}
          title={<span className="cashflow-card-title"><span className={`cashflow-kind ${row.kind} ${row.status === '已略過' ? 'skipped' : ''}`}>{kindLabel(row)}</span>{row.title}</span>}
          subtitle={row.date}
          primary={row.amount == null ? '—' : `${row.kind === 'income' ? '＋' : '－'}${money2(row.amount)}`}
          secondary={row.amount == null ? row.status : row.currency}
          meta={<CardMeta items={[
            { label: '分類', value: row.category || '—' },
            { label: '狀態', value: row.status },
            { label: '說明', value: row.detail || '—' },
          ]} />}
          actions={rowActions(row)}
        />)}
      </CardList> : pageRows.length > 0 ? <div className="cashflow-table-wrap"><table className="table cashflow-table" aria-label="收支流水明細"><colgroup><col className="cashflow-col-date" /><col className="cashflow-col-item" /><col className="cashflow-col-category" /><col className="cashflow-col-detail" /><col className="cashflow-col-amount" />{canEdit && <col className="cashflow-col-actions" />}</colgroup><thead><tr><th>日期</th><th>項目</th><th>分類</th><th>備註</th><th className="num">金額</th>{canEdit && <th><span className="visually-hidden">操作</span></th>}</tr></thead><tbody>
        {pageRows.map((row) => {
          const displayDate = dateParts(row.date);
          const skipped = row.status === '已略過';
          return <tr key={row.key}>
            <td><time className="cashflow-date" dateTime={row.date}><strong>{displayDate.monthDay}</strong><small>{displayDate.year}</small></time></td>
            <td><div className="cashflow-item"><span className={`cashflow-kind ${row.kind} ${skipped ? 'skipped' : ''}`}>{kindLabel(row)}</span><div><strong>{row.title}</strong>{skipped && <small>本期未入帳</small>}</div></div></td>
            <td><span className="cashflow-category">{row.category || '未分類'}</span></td>
            <td><span className="cashflow-detail" title={row.detail || undefined}>{row.detail || '—'}</span></td>
            <td className="num"><span className={`cashflow-amount ${row.kind} ${skipped ? 'skipped' : ''}`}>{row.amount == null ? <strong>未入帳</strong> : <><strong>{row.kind === 'income' ? '＋' : '－'}{money2(row.amount)}</strong><small>{row.currency}</small></>}</span></td>
            {canEdit && <td>{rowActions(row)}</td>}
          </tr>;
        })}
      </tbody></table></div> : <div className="cashflow-empty"><span className="cashflow-empty-icon" aria-hidden="true">↕</span><strong>目前沒有符合條件的流水</strong><span>{allRows.length ? '調整篩選條件即可查看其他紀錄。' : '確認收入或新增一筆支出後，會顯示在這裡。'}</span>{canEdit && !allRows.length && <button className="btn primary" onClick={() => open({ kind: 'expense' })}>新增第一筆支出</button>}</div>}

      {rows.length > ROWS_PER_PAGE && <nav className="cashflow-pagination" aria-label="流水明細分頁">
        <span>第 {currentPage}／{pageCount} 頁</span><div><button className="btn ghost" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>上一頁</button><button className="btn ghost" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}>下一頁</button></div>
      </nav>}
    </MotionPanel>}
  </>;
}
