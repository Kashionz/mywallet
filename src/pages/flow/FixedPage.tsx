import type { KeyboardEvent } from 'react';
import AnimatedNumber from '../../components/AnimatedNumber';
import Badge from '../../components/wb/Badge';
import MoreMenu from '../../components/wb/MoreMenu';
import PageSummary from '../../components/wb/PageSummary';
import { EmptyRow } from '../../components/wb/Table';
import { twdMoney, twdSigned } from '../../format';
import { ccySigned, monthLabel } from '../../selectors/cashflow';
import { isoMonth, mmdd } from '../../selectors/dates';
import { cycleLabel, dueStateLabel, type DueRow, type FixedRow } from '../../selectors/recurring';
import type { Ledgers, PageProps } from '../types';
import { archiveRule, confirmDue, ruleItems, skipDue } from './actions';
import {
  KIND_BADGE,
  RuleSwitch,
  clickable,
  doneLabel,
  fixedData,
  openFixedRow,
  ruleDetail,
  type DoneRow,
} from './parts/fixed';
import FlowNotices from './parts/FlowNotices';
import { pendingText } from '../../hooks/ledgerStatus';
import { PlusGlyph } from '../../navIcons';

export interface FixedPageProps extends PageProps {
  ledgers: Pick<Ledgers, 'expenses' | 'incomes' | 'recurringExpenses'>;
}

/**
 * 待確認：到這個月為止還沒確認的期別（上底色 —— 這一頁唯一要你動手的地方）。
 * 固定收入與支出只寫流水、不動現金；還款開既有記帳視窗，送出後才更新現金與負債。
 */
function DueRows({ due, props }: { due: DueRow[]; props: FixedPageProps }) {
  if (due.length === 0) return null;
  return (
    <div className="fl-due" role="rowgroup" aria-label="待確認">
      {/* 標題就是這一組的名稱（aria-label）；rowgroup 底下只能有列，筆數由列數講 */}
      <div className="fl-due-title" aria-hidden="true">
        待確認 · <span className="num">{due.length}</span> 筆
      </div>
      {due.map((d) => (
        <div key={d.key} className="fl-prow fl-due-row" role="row">
          <span className="n" role="cell">
            {d.name}
            <span className="p num">{d.period.replace('-', '/')}</span>
          </span>
          <span className="kd" role="cell">
            <Badge tone={KIND_BADGE[d.kind].tone}>{KIND_BADGE[d.kind].label}</Badge>
          </span>
          <span className="a" role="cell" title="規則的預期金額；確認時可以改成實際金額">
            {ccySigned(d.amount, d.currency)}
          </span>
          <span className="c" role="cell">
            預定 <span className="num">{mmdd(d.dueDate)}</span>
          </span>
          <span className="x" role="cell">
            <span className={`st is-${d.state}`}>{dueStateLabel(d.state)}</span>
          </span>
          <span className="acts" role="cell">
            {props.canEdit && (
              <>
                <button type="button" className="fl-skip" onClick={() => skipDue(props, props.ledgers, d)}>
                  略過
                </button>
                <button type="button" className="pill sm primary" onClick={() => confirmDue(props, d)}>
                  確認
                </button>
              </>
            )}
          </span>
        </div>
      ))}
    </div>
  );
}

/** 本期已經收到／付了／略過的那幾期。修改開的是跟流水那一列同一個視窗 */
function DoneRows({ done, props }: { done: DoneRow[]; props: FixedPageProps }) {
  if (done.length === 0) return null;
  return (
    <div className="fl-done" role="rowgroup" aria-label="本期已處理">
      {done.map((d) => (
        <div key={d.key} className={`fl-prow fl-done-row${d.skipped ? ' skipped' : ''}`} role="row">
          <span className="n" role="cell">
            {d.name}
            <span className="p num">{d.period.replace('-', '/')}</span>
          </span>
          <span className="kd" role="cell">
            <Badge tone={KIND_BADGE[d.kind].tone}>{KIND_BADGE[d.kind].label}</Badge>
          </span>
          <span className="a" role="cell">
            {d.amount === null ? '—' : ccySigned(d.amount, d.currency)}
          </span>
          <span className="c" role="cell" />
          <span className="x done" role="cell">
            {!d.skipped && (
              <svg className="ok" viewBox="0 0 24 24" aria-hidden="true">
                <path d="m5 12.5 4.5 4.5L19 7.5" />
              </svg>
            )}
            {doneLabel(d)}
          </span>
          <span className="acts" role="cell">
            {props.canEdit && d.edit && (
              <button type="button" className="fl-link" onClick={() => d.edit && props.open(d.edit)}>
                修改
              </button>
            )}
          </span>
        </div>
      ))}
    </div>
  );
}

/** 規則表的一列（啟用中、已停用兩張表共用） */
function RuleRow({ row, props, onArchive }: { row: FixedRow; props: FixedPageProps; onArchive: (r: FixedRow) => void }) {
  const can = clickable(row, props.canEdit);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openFixedRow(props, row);
    }
  };
  return (
    <div
      className={`fl-frow${row.status !== 'on' ? ' off' : ''}${can ? ' click' : ''}`}
      role="row"
      tabIndex={can ? 0 : undefined}
      title={row.liability ? '到 帳戶 › 負債 修改月付金與繳款日' : can ? '點一下編輯規則' : undefined}
      onClick={can ? () => openFixedRow(props, row) : undefined}
      onKeyDown={can ? onKey : undefined}
    >
      <span className="n" role="cell" title={ruleDetail(row)}>
        {row.name}
      </span>
      <span className="kd" role="cell">
        <Badge tone={KIND_BADGE[row.kind].tone}>{KIND_BADGE[row.kind].label}</Badge>
      </span>
      <span className="a" role="cell">
        {ccySigned(row.amount, row.currency)}
      </span>
      <span className="c" role="cell">
        {cycleLabel(row.dayOfMonth)}
      </span>
      <span
        className={`x${row.nextState === 'overdue' ? ' overdue' : ''}`}
        role="cell"
        title={row.nextState === 'overdue' ? '這一期已經過了還沒確認（在上面的待確認）' : undefined}
      >
        {row.next ? mmdd(row.next) : '—'}
      </span>
      <span className="sw" role="cell">
        <RuleSwitch row={row} canEdit={props.canEdit} onArchive={onArchive} />
      </span>
    </div>
  );
}

const RULE_HEAD = (
  <div className="fl-fhead" role="row">
    <span role="columnheader">名稱</span>
    <span role="columnheader">類型</span>
    <span role="columnheader" className="r">
      金額
    </span>
    <span role="columnheader">週期</span>
    <span role="columnheader">下次</span>
    <span role="columnheader">狀態</span>
  </div>
);

/**
 * 收支 › 固定收支。摘要列是每月固定淨額（只算啟用中、這個月有效的規則；負債
 * 月付金是還款，不算進去）。下面三段：本期（待確認的期別可以確認或略過，
 * 已處理的列在後面）、規則（啟用中 ＋ 從負債推出來的唯讀還款列）、已停用。
 *
 * 有紀錄的規則只能停用、不能刪除（AGENTS.md）：這一頁沒有刪除鈕，開關關掉就是停用。
 */
export default function FixedPage(props: FixedPageProps) {
  const { canEdit, ledgers } = props;
  const { ready, rows, counts, due, done, fixed } = fixedData(props);
  const onArchive = (row: FixedRow) => archiveRule(props, ledgers, row);
  const active = rows.filter((r) => r.status === 'on');
  const archived = rows.filter((r) => r.status !== 'on');
  const month = isoMonth(new Date());

  return (
    <div className="wb-page fl-page fl-scroll fl-fixed-page">
      <PageSummary
        label="每月固定淨額"
        value={ready ? <AnimatedNumber value={fixed.net} signed /> : '—'}
        maskValue
        valueTitle="啟用中的固定收入 − 固定支出（這個月有效的規則，外幣以目前匯率換成台幣）。負債的月付金是還款，不算在內"
        stats={[
          { key: 'in', value: ready ? twdMoney(fixed.income) : '—', caption: '固定收入' },
          { key: 'out', value: ready ? twdMoney(fixed.expense) : '—', caption: '固定支出' },
          {
            key: 'due',
            value: ready ? `${due.length} 筆` : '—',
            caption: '待確認',
            tone: due.length > 0 ? 'warn' : undefined,
          },
        ]}
        // 規則有收入與支出兩種（兩個不同的視窗），所以按下去先選一種
        actions={
          <MoreMenu
            items={ruleItems(props)}
            trigger={
              <button type="button" className="pill primary">
                <PlusGlyph strokeWidth={2.1} />
                <span>新增規則</span>
              </button>
            }
          />
        }
      />

      <FlowNotices ledgers={{ incomes: ledgers.incomes, recurringExpenses: ledgers.recurringExpenses }} />

      {ready && (due.length > 0 || done.length > 0) && (
        <section className="fl-sec fl-period" aria-label="本期">
          <div className="fl-sec-head">
            <h2 className="fl-h">
              本期<span className="cnt">{monthLabel(month, true)}</span>
            </h2>
          </div>
          <div className="fl-ptable" role="table" aria-label="本期收付">
            <DueRows due={due} props={props} />
            <DoneRows done={done} props={props} />
          </div>
        </section>
      )}

      <section className="fl-sec fl-fixed" aria-label="固定收支">
        <div className="fl-sec-head">
          <h2 className="fl-h">規則</h2>
        </div>
        <div className="fl-ftable" role="table" aria-label="固定收支規則">
          {RULE_HEAD}
          <div className="fl-fbody" role="rowgroup">
            {active.length === 0 && (
              <EmptyRow cols={6}>
                {!ready
                  ? pendingText([ledgers.incomes, ledgers.recurringExpenses])
                  : canEdit
                    ? '還沒有固定收支。按右上「新增規則」建立每月的薪資、房租、訂閱。'
                    : '還沒有固定收支。'}
              </EmptyRow>
            )}
            {active.map((row) => (
              <RuleRow key={row.key} row={row} props={props} onArchive={onArchive} />
            ))}
          </div>
        </div>
        <div className="fl-foot">
          <span className="k">{ready ? `啟用中 ${counts.on} 條 · 停用 ${counts.off} 條` : '啟用中 — 條 · 停用 — 條'}</span>
          <span className="v num">{ready ? `${twdSigned(fixed.net)} / 月` : '—'}</span>
        </div>
      </section>

      {archived.length > 0 && (
        <section className="fl-sec fl-archived" aria-label="已停用">
          <div className="fl-sec-head">
            <h2 className="fl-h">
              已停用<span className="cnt num">{archived.length}</span>
            </h2>
            <span className="fl-sec-meta">有紀錄的規則只能停用、不能刪除；過去的紀錄都還在流水裡</span>
          </div>
          <div className="fl-ftable" role="table" aria-label="已停用的規則">
            {RULE_HEAD}
            <div className="fl-fbody" role="rowgroup">
              {archived.map((row) => (
                <RuleRow key={row.key} row={row} props={props} onArchive={onArchive} />
              ))}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
