import { useState } from 'react';
import AnimatedNumber from '../../components/AnimatedNumber';
import IconButton from '../../components/IconButton';
import MoreMenu from '../../components/wb/MoreMenu';
import PageSummary from '../../components/wb/PageSummary';
import Segmented from '../../components/wb/Segmented';
import { twdMoney, twdSigned } from '../../format';
import { FLOW_FILTERS, type FlowFilter } from '../../selectors/accounts';
import {
  filterCategory,
  filterFlow,
  flowAmountText,
  monthFlow,
  monthLabel,
  monthOverMonth,
  monthRows,
  searchFlow,
  type FlowRow,
} from '../../selectors/cashflow';
import { mmdd, shiftMonth } from '../../selectors/dates';
import type { Ledgers, PageProps } from '../types';
import { canDelete, deleteFlowRow, editTarget, ledgerMenu } from './actions';
import { categoryItems, ledgerCategoryColor } from './parts/categories';
import CategoryShare from './parts/CategoryShare';
import FlowNotices from './parts/FlowNotices';
import { useFlowMonth } from '../../state/flowMonth';
import { useFlowCategory } from '../../state/flowCategory';
import FlowMonth from './parts/FlowMonth';
import { EmptyRow, ToolsHead } from '../../components/wb/Table';
import { pendingText } from '../../hooks/ledgerStatus';
import { PlusGlyph } from '../../navIcons';

export interface FlowPageProps extends PageProps {
  /** 四本收支帳合成的一份（台幣）；任一本還沒回來就是 null */
  flow: FlowRow[] | null;
  ledgers: Pick<Ledgers, 'expenses' | 'incomes' | 'recurringExpenses' | 'repayments'>;
}

/** 項目欄滑過去看得到的完整說明：備註、扣款帳戶 */
function rowTitle(row: FlowRow): string {
  return [row.title, row.note, row.account && `扣款 ${row.account}`].filter(Boolean).join(' · ');
}

/**
 * 收支 › 流水。一次看一個月：摘要列是那個月的淨流入與收入／支出／還款；
 * 下面一條支出分類佔比（圖例就是分類篩選），再下面是整寬的流水表（消費、
 * 固定收支的確認紀錄、還款）。收支流水帳不動現金 —— 這一頁的數字全部是
 * 「記下來的」，金額用中性色（收入用次色），不套漲跌色。
 */
export default function LedgerPage(props: FlowPageProps) {
  const { canEdit, open, goto, flow, ledgers } = props;
  const [month, current] = useFlowMonth();
  const [filter, setFilter] = useState<FlowFilter>('all');
  const [q, setQ] = useState('');
  const [cat, setCat] = useFlowCategory();

  const books = [ledgers.expenses, ledgers.incomes, ledgers.recurringExpenses, ledgers.repayments];
  const all = flow ?? [];
  const m = flow ? monthFlow(flow, month) : null;
  const cats = categoryItems(flow, month);
  // 換月之後那個分類可能不存在了：當作沒選
  const activeCat = cat !== null && cats.some((c) => c.key === cat) ? cat : null;
  const rows = searchFlow(filterCategory(filterFlow(monthRows(all, month), filter), activeCat), q);
  const mom = flow ? monthOverMonth(flow, month) : null;
  const prev = shiftMonth(month, -1);

  const tools = (row: FlowRow) => {
    const target = editTarget(row);
    if (row.repayment) {
      return (
        <span className="row-tools" role="cell">
          <button
            type="button"
            className="fl-tool-link"
            title="還款會動現金與負債餘額，要在負債頁修改"
            onClick={() => goto({ group: 'funds', sub: 'liabilities' })}
          >
            到負債
          </button>
        </span>
      );
    }
    // 沒有可做的事也留一格（空的），每一列的格子數才跟表頭一樣
    if (!canEdit || (!target && !canDelete(row))) return <span className="row-tools" role="cell" />;
    return (
      <span className="row-tools" role="cell">
        {target && <IconButton label={`編輯 ${row.title}`} icon="edit" onClick={() => open(target)} />}
        {canDelete(row) && (
          <IconButton
            className="danger"
            label={`刪除 ${row.title}`}
            icon="trash"
            onClick={() => deleteFlowRow(props, ledgers, row)}
          />
        )}
      </span>
    );
  };

  return (
    <div className="wb-page fl-page fl-ledger-page">
      <PageSummary
        label={`${monthLabel(month, current)}淨流入`}
        value={m ? <AnimatedNumber key={month} value={m.net} signed /> : '—'}
        maskValue
        valueTitle="淨流入 = 收入 − 支出 − 還款（依實際收付日，外幣以目前匯率換成台幣）"
        stats={[
          { key: 'in', value: m ? twdMoney(m.income) : '—', caption: '收入' },
          { key: 'out', value: m ? twdMoney(m.expense) : '—', caption: '支出', title: '單筆消費 ＋ 固定支出' },
          { key: 'rep', value: m ? twdMoney(m.repayment) : '—', caption: '還款' },
        ]}
        actions={
          <>
            <FlowMonth flow={flow} />
            <MoreMenu items={ledgerMenu(props)} />
            {canEdit && (
              <button type="button" className="pill primary" onClick={() => open({ kind: 'record', tab: 'expense' })}>
                <PlusGlyph strokeWidth={2.1} />
                <span>記一筆</span>
              </button>
            )}
          </>
        }
      />

      <section className="fl-sec fl-cats" aria-label="支出分類">
        <div className="fl-sec-head">
          <h2 className="fl-h">支出分類</h2>
          <span className="fl-sec-meta fl-cats-foot">
            <span className="k">相較 {monthLabel(prev)}</span>
            <span
              className="v num"
              title={
                mom === null
                  ? `${monthLabel(prev)}沒有任何紀錄，不比較`
                  : '這個月的支出比上個月多（+）或少（−）多少'
              }
            >
              {mom === null ? '—' : twdSigned(mom)}
            </span>
          </span>
          {canEdit && (
            <button type="button" className="fl-link" onClick={() => open({ kind: 'expenseCategories' })}>
              管理分類
            </button>
          )}
        </div>
        {flow ? (
          <CategoryShare
            items={cats}
            selected={activeCat}
            onSelect={(key) => setCat(cat === key ? null : key)}
            empty={`${monthLabel(month)}還沒有支出。`}
          />
        ) : (
          <div className="wb-empty fl-share-empty">{pendingText(books)}</div>
        )}
      </section>

      <section className="fl-sec fl-ledger" aria-label="流水">
        <div className="fl-sec-head">
          <h2 className="fl-h">流水</h2>
          <Segmented options={FLOW_FILTERS} value={filter} onChange={setFilter} label="篩選收支" />
          {activeCat && (
            <button
              type="button"
              className="fl-cat-chip"
              aria-label={`取消分類篩選 ${activeCat}`}
              onClick={() => setCat(null)}
            >
              {activeCat}
              <span aria-hidden="true">×</span>
            </button>
          )}
          <label className="fl-search">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <circle cx="11" cy="11" r="6.5" />
              <path d="m16 16 4 4" />
            </svg>
            <input
              type="search"
              aria-label="搜尋流水"
              placeholder="搜尋項目、分類、對象"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
        </div>

        <FlowNotices ledgers={ledgers} />

        <div className="fl-table" role="table" aria-label={`${monthLabel(month)}流水`}>
          <div className="fl-head" role="row">
            <span role="columnheader">日期</span>
            <span role="columnheader">項目</span>
            <span role="columnheader">分類</span>
            <span role="columnheader" title="消費的商家、固定支出的收款對象、還款的負債">
              對象
            </span>
            <span role="columnheader" className="r">
              金額
            </span>
            <ToolsHead />
          </div>
          <div className="fl-body" role="rowgroup">
            {rows.length === 0 && (
              <EmptyRow cols={6}>
                {!flow ? (
                  pendingText(books)
                ) : m && m.count > 0 ? (
                  '沒有符合的紀錄。'
                ) : (
                  <>
                    {monthLabel(month)}還沒有收支紀錄。
                    {canEdit && month === current && (
                      <button type="button" className="pill primary" onClick={() => open({ kind: 'record', tab: 'expense' })}>
                        記一筆
                      </button>
                    )}
                  </>
                )}
              </EmptyRow>
            )}
            {rows.map((row) => {
              const skipped = row.status === 'skipped';
              return (
                <div key={row.key} className={`fl-row${skipped ? ' skipped' : ''}`} role="row">
                  <span className="d" role="cell">
                    {mmdd(row.date)}
                  </span>
                  <span className="t" role="cell" title={rowTitle(row)}>
                    {row.title}
                  </span>
                  <span className="chip" role="cell">
                    <i className="ledger-dot" aria-hidden="true" style={{ background: ledgerCategoryColor(row, cats) }} />
                    {row.category || '未分類'}
                  </span>
                  <span className="acc" role="cell">
                    {row.counterparty || '—'}
                  </span>
                  <span
                    className={`amt${row.kind === 'income' && !skipped ? ' in' : ''}`}
                    role="cell"
                    title={skipped ? '這一期略過了，沒有金額' : undefined}
                  >
                    {flowAmountText(row)}
                  </span>
                  {tools(row)}
                </div>
              );
            })}
          </div>
        </div>

        <div className="fl-foot">
          <span className="k">{m ? `顯示 ${rows.length} / ${m.count} 筆` : '—'}</span>
          <span className="v num" title={`${monthLabel(month)}支出合計（單筆消費 ＋ 固定支出，不含還款）`}>
            {m ? `支出 ${twdSigned(-m.expense)}` : '—'}
          </span>
        </div>
      </section>
    </div>
  );
}
