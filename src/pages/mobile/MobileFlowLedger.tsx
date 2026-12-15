import { useState } from 'react';
import Segmented from '../../components/wb/Segmented';
import { twdSigned } from '../../format';
import { FLOW_FILTERS, type FlowFilter } from '../../selectors/accounts';
import {
  filterCategory,
  filterFlow,
  flowAmountText,
  monthFlow,
  monthLabel,
  monthRows,
  searchFlow,
} from '../../selectors/cashflow';
import { mmdd } from '../../selectors/dates';
import { canDelete, deleteFlowRow, editTarget } from '../flow/actions';
import type { FlowPageProps } from '../flow/LedgerPage';
import { categoryItems, ledgerCategoryColor } from '../flow/parts/categories';
import CategoryShare from '../flow/parts/CategoryShare';
import FlowMonth from '../flow/parts/FlowMonth';
import FlowNotices from '../flow/parts/FlowNotices';
import { useFlowMonth } from '../../state/flowMonth';
import { useFlowCategory } from '../../state/flowCategory';
import { pendingText } from '../../hooks/ledgerStatus';
import Collapse from '../../components/Collapse';
import { useIsMobile } from '../../hooks/useMediaQuery';
import SwipeRow, { type SwipeAction } from './SwipeRow';

/**
 * 手機 收支 › 流水，跟桌機同樣的順序：月份 → 支出分類（圖例可以橫滑，點了只看
 * 這個分類）→ 流水清單。淨流入在上面的 hero。清單是日期／項目＋「分類 · 對象」／
 * 金額；點一列展開：備註與編輯、刪除（手機沒有 hover 的列工具，編輯視窗裡也沒有刪除鈕）。
 * 能編輯或刪除的列也可以往左滑，後面露出同樣的編輯／刪除（SwipeRow）。
 */
export default function MobileFlowLedger(props: FlowPageProps) {
  const { canEdit, open, goto, flow, ledgers } = props;
  const [month] = useFlowMonth();
  const [cat, setCat] = useFlowCategory();
  const [filter, setFilter] = useState<FlowFilter>('all');
  const [openKey, setOpenKey] = useState<string | null>(null);
  // 往左滑開（或正在拖）的那一列；同時只有一列。只有手機寬度才能滑
  const [swipeKey, setSwipeKey] = useState<string | null>(null);
  const swipe = useIsMobile();
  // 搜尋框平常收起來（設計稿沒有），點放大鏡才出現
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState('');

  const books = [ledgers.expenses, ledgers.incomes, ledgers.recurringExpenses, ledgers.repayments];
  const all = flow ?? [];
  const m = flow ? monthFlow(flow, month) : null;
  const cats = categoryItems(flow, month);
  // 換月之後那個分類可能不存在了：當作沒選
  const activeCat = cat !== null && cats.some((c) => c.key === cat) ? cat : null;
  const rows = searchFlow(filterCategory(filterFlow(monthRows(all, month), filter), activeCat), q);

  return (
    <div className="fl-m-page">
      <div className="fl-m-bar">
        <FlowMonth flow={flow} className="fl-m-month" />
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
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="6.5" />
            <path d="m16 16 4 4" />
          </svg>
        </button>
      </div>

      <section className="fl-m-sec fl-m-share" aria-label="支出分類">
        <div className="fl-m-sec-head">
          <h2 className="fl-m-h">支出分類</h2>
        </div>
        {flow ? (
          <CategoryShare
            items={cats}
            selected={activeCat}
            onSelect={(key) => setCat(cat === key ? null : key)}
            empty={`${monthLabel(month)}還沒有支出。`}
          />
        ) : (
          <div className="wb-empty fl-share-empty">{pendingText(books, true)}</div>
        )}
      </section>

      <section className="fl-m-sec fl-m" aria-label="流水">
        <div className="fl-m-sec-head">
          <h2 className="fl-m-h">流水</h2>
          <Segmented options={FLOW_FILTERS} value={filter} onChange={setFilter} label="篩選收支" />
        </div>
        {activeCat && (
          <button
            type="button"
            className="fl-cat-chip fl-m-chip"
            aria-label={`取消分類篩選 ${activeCat}`}
            onClick={() => setCat(null)}
          >
            {activeCat}
            <span aria-hidden="true">×</span>
          </button>
        )}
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
              {!flow
                ? pendingText(books)
                : m && m.count > 0
                  ? '沒有符合的紀錄。'
                  : `${monthLabel(month)}還沒有收支紀錄。`}
            </div>
          )}
          {rows.map((row) => {
            const skipped = row.status === 'skipped';
            const expanded = openKey === row.key;
            const target = canEdit ? editTarget(row) : null;
            const del = canEdit && canDelete(row);
            const rowClass = `fl-m-row${skipped ? ' skipped' : ''}`;
            const toggle = () => setOpenKey(expanded ? null : row.key);
            const cells = (
              <>
                <span className="d">{mmdd(row.date)}</span>
                <span className="who">
                  <span className="t">{row.title}</span>
                  <span className="s">
                    <i className="ledger-dot" aria-hidden="true" style={{ background: ledgerCategoryColor(row, cats) }} />
                    {row.category || '未分類'}
                    {row.counterparty ? ` · ${row.counterparty}` : ''}
                  </span>
                </span>
                <span className={`amt${row.kind === 'income' && !skipped ? ' in' : ''}`}>{flowAmountText(row)}</span>
              </>
            );
            // 往左滑露出的按鈕：跟展開明細裡的編輯／刪除走同一條路（刪除照舊先確認）
            const swipeActions: SwipeAction[] = [
              ...(target ? [{ key: 'edit', label: '編輯', onSelect: () => open(target) }] : []),
              ...(del ? [{ key: 'delete', label: '刪除', danger: true, onSelect: () => deleteFlowRow(props, ledgers, row) }] : []),
            ];
            return (
              <div key={row.key} className={`fl-m-item${expanded ? ' open' : ''}`}>
                {swipe && swipeActions.length > 0 ? (
                  <SwipeRow
                    actions={swipeActions}
                    active={swipeKey === row.key}
                    onActiveChange={(on) => setSwipeKey((cur) => (on ? row.key : cur === row.key ? null : cur))}
                    className={rowClass}
                    expanded={expanded}
                    onTap={toggle}
                  >
                    {cells}
                  </SwipeRow>
                ) : (
                  <button type="button" className={rowClass} aria-expanded={expanded} onClick={toggle}>
                    {cells}
                  </button>
                )}
                <Collapse open={expanded}>
                  <div className="fl-m-more">
                    {(row.note || row.account) && (
                      <span className="note">
                        {[row.note, row.account && `扣款 ${row.account}`].filter(Boolean).join(' · ')}
                      </span>
                    )}
                    <span className="acts">
                      {row.repayment && (
                        <button
                          type="button"
                          className="m-link"
                          onClick={() => goto({ group: 'funds', sub: 'liabilities' })}
                        >
                          到負債頁
                        </button>
                      )}
                      {target && (
                        <button type="button" className="m-link" onClick={() => open(target)}>
                          編輯
                        </button>
                      )}
                      {del && (
                        <button
                          type="button"
                          className="m-link danger"
                          onClick={() => deleteFlowRow(props, ledgers, row)}
                        >
                          刪除
                        </button>
                      )}
                      {!row.repayment && !target && !del && <span className="note">這一列不能修改。</span>}
                    </span>
                  </div>
                </Collapse>
              </div>
            );
          })}
        </div>

        <div className="fl-m-foot">
          <span className="k">{m ? `顯示 ${rows.length} / ${m.count} 筆` : '—'}</span>
          <span className="v">{m ? `支出 ${twdSigned(-m.expense)}` : '—'}</span>
        </div>
      </section>
    </div>
  );
}
