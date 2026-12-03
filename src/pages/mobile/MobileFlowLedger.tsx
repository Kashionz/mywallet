import { useState } from 'react';
import Segmented from '../../components/wb/Segmented';
import { twdSigned } from '../../format';
import { FLOW_FILTERS, type FlowFilter } from '../../selectors/accounts';
import {
  filterFlow,
  flowAmountText,
  monthBounds,
  monthFlow,
  monthLabel,
  monthRows,
  searchFlow,
} from '../../selectors/cashflow';
import { mmdd } from '../../selectors/dates';
import { canDelete, deleteFlowRow, editTarget } from '../flow/actions';
import type { FlowPageProps } from '../flow/LedgerPage';
import FlowNotices from '../flow/parts/FlowNotices';
import { useFlowMonth } from '../../state/flowMonth';
import { MonthStepper } from '../../components/wb/Stepper';
import { pendingText } from '../../hooks/ledgerStatus';

/**
 * 手機 收支 › 流水：日期／項目＋「分類 · 對象」／金額。點一列展開：備註與
 * 編輯、刪除（手機沒有 hover 的列工具，編輯視窗裡也沒有刪除鈕）。
 */
export default function MobileFlowLedger(props: FlowPageProps) {
  const { canEdit, open, goto, flow, ledgers } = props;
  const [month, current, setMonth] = useFlowMonth();
  const [filter, setFilter] = useState<FlowFilter>('all');
  const [openKey, setOpenKey] = useState<string | null>(null);
  // 搜尋框平常收起來（設計稿沒有），點放大鏡才出現
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState('');

  const books = [ledgers.expenses, ledgers.incomes, ledgers.recurringExpenses, ledgers.repayments];
  const all = flow ?? [];
  const bounds = monthBounds(all, current);
  const m = flow ? monthFlow(flow, month) : null;
  const rows = searchFlow(filterFlow(monthRows(all, month), filter), q);

  return (
    <section className="m-card fl-m" aria-label="流水">
      <div className="fl-m-head">
        <div className="fl-m-top">
          <span className="t">流水</span>
          <MonthStepper className="fl-m-month" month={month} min={bounds.min} max={bounds.max} onChange={setMonth}>
            {monthLabel(month, current)}
          </MonthStepper>
          <button
            type="button"
            className="fl-m-find"
            aria-label="搜尋流水"
            aria-expanded={searching}
            onClick={() => {
              if (searching) setQ('');
              setSearching(!searching);
            }}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <circle cx="11" cy="11" r="6.5" />
              <path d="m16 16 4 4" />
            </svg>
          </button>
        </div>
        <Segmented options={FLOW_FILTERS} value={filter} onChange={setFilter} label="篩選收支" />
      </div>
      {searching && (
        <label className="fl-search fl-m-search">
          <input
            type="search"
            aria-label="搜尋關鍵字"
            placeholder="項目、分類、對象、備註"
            value={q}
            autoFocus
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
      )}
      <FlowNotices ledgers={ledgers} />

      <div className="fl-m-body">
        {rows.length === 0 && (
          <div className="wb-empty">
            {!flow ? pendingText(books) : m && m.count > 0 ? '沒有符合的紀錄。' : `${monthLabel(month)}還沒有收支紀錄。`}
          </div>
        )}
        {rows.map((row) => {
          const skipped = row.status === 'skipped';
          const expanded = openKey === row.key;
          const target = canEdit ? editTarget(row) : null;
          const del = canEdit && canDelete(row);
          return (
            <div key={row.key} className={`fl-m-item${expanded ? ' open' : ''}`}>
              <button
                type="button"
                className={`fl-m-row${skipped ? ' skipped' : ''}`}
                aria-expanded={expanded}
                onClick={() => setOpenKey(expanded ? null : row.key)}
              >
                <span className="d">{mmdd(row.date)}</span>
                <span className="who">
                  <span className="t">{row.title}</span>
                  <span className="s">
                    {row.category || '未分類'}
                    {row.counterparty ? ` · ${row.counterparty}` : ''}
                  </span>
                </span>
                <span className={`amt${row.kind === 'income' && !skipped ? ' in' : ''}`}>{flowAmountText(row)}</span>
              </button>
              {expanded && (
                <div className="fl-m-more">
                  {(row.note || row.account) && (
                    <span className="note">
                      {[row.note, row.account && `扣款 ${row.account}`].filter(Boolean).join(' · ')}
                    </span>
                  )}
                  <span className="acts">
                    {row.repayment && (
                      <button type="button" className="m-link" onClick={() => goto({ group: 'funds', sub: 'liabilities' })}>
                        到負債頁
                      </button>
                    )}
                    {target && (
                      <button type="button" className="m-link" onClick={() => open(target)}>
                        編輯
                      </button>
                    )}
                    {del && (
                      <button type="button" className="m-link danger" onClick={() => deleteFlowRow(props, ledgers, row)}>
                        刪除
                      </button>
                    )}
                    {!row.repayment && !target && !del && <span className="note">這一列不能修改。</span>}
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="fl-m-foot">
        <span className="k">
          {m ? `顯示 ${rows.length} / ${m.count} 筆` : '—'}
        </span>
        <span className="v">{m ? twdSigned(-m.expense) : '—'}</span>
      </div>
    </section>
  );
}
