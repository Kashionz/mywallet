import type { KeyboardEvent } from 'react';
import Badge from '../../components/wb/Badge';
import { twdSigned } from '../../format';
import { ccySigned } from '../../selectors/cashflow';
import { mmdd } from '../../selectors/dates';
import { cycleLabel, dueStateLabel, type FixedRow } from '../../selectors/recurring';
import { archiveRule, confirmDue, skipDue } from '../flow/actions';
import type { FixedPageProps } from '../flow/FixedPage';
import { KIND_BADGE, RuleSwitch, clickable, doneLabel, fixedData, openFixedRow } from '../flow/parts/fixed';
import FlowNotices from '../flow/parts/FlowNotices';
import { pendingText } from '../../hooks/ledgerStatus';

/**
 * 手機 收支 › 固定收支，跟桌機同樣的三段：本期（待確認的期別可以確認／略過，
 * 已處理的接在下面）→ 規則（名稱＋類型＋「週期 · 下次」／金額／開關）→ 已停用。
 * 點一列開編輯視窗；新增規則在 hero 的 ⋯。有紀錄的規則只能停用、不能刪除。
 */
/**
 * 列的無障礙名稱：名稱 · 週期 · 下次 · 金額 ＋ 按下去會做什麼。
 *
 * 不含列裡那顆開關的狀態 —— 開關自己是個 button，有自己的名字，重複唸只會變吵。
 */
function rowLabel(row: FixedRow): string {
  const parts = [
    row.name,
    KIND_BADGE[row.kind].label,
    cycleLabel(row.dayOfMonth),
    `下次 ${row.next ? mmdd(row.next) : '—'}`,
    ccySigned(row.amount, row.currency),
  ];
  return `${parts.join(' ')}：${row.liability ? '到負債頁修改' : '編輯規則'}`;
}

export default function MobileFlowRecurring(props: FixedPageProps) {
  const { canEdit, ledgers } = props;
  const { ready, rows, counts, due, done, fixed } = fixedData(props);
  const onArchive = (row: FixedRow) => archiveRule(props, ledgers, row);
  const active = rows.filter((r) => r.status === 'on');
  const archived = rows.filter((r) => r.status !== 'on');

  const onKey = (e: KeyboardEvent, row: FixedRow) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openFixedRow(props, row);
    }
  };

  const ruleRow = (row: FixedRow) => {
    const can = clickable(row, canEdit);
    return (
      <div
        key={row.key}
        className={`fl-m-rrow${row.status !== 'on' ? ' off' : ''}${can ? ' click' : ''}`}
        /* 列裡面還有開關（按鈕），所以列本身不能是 <button>（互動元件不能
           巢狀）。可以 focus、有 click／鍵盤處理的 <div> 要補 role 與名字，
           螢幕閱讀器才知道它可以按；名字最後講「點一下會發生什麼」。 */
        role={can ? 'button' : undefined}
        aria-label={can ? rowLabel(row) : undefined}
        tabIndex={can ? 0 : undefined}
        onClick={can ? () => openFixedRow(props, row) : undefined}
        onKeyDown={can ? (e) => onKey(e, row) : undefined}
      >
        <span className="who">
          <span className="nm">
            <span className="t">{row.name}</span>
            <Badge tone={KIND_BADGE[row.kind].tone}>{KIND_BADGE[row.kind].label}</Badge>
          </span>
          <span className="s">
            {cycleLabel(row.dayOfMonth)} · 下次{' '}
            <span className={`num${row.nextState === 'overdue' ? ' overdue' : ''}`}>
              {row.next ? mmdd(row.next) : '—'}
            </span>
          </span>
        </span>
        <span className="amt">{ccySigned(row.amount, row.currency)}</span>
        <RuleSwitch row={row} canEdit={canEdit} onArchive={onArchive} />
      </div>
    );
  };

  return (
    <div className="fl-m-page fl-m-rec">
      <FlowNotices ledgers={{ incomes: ledgers.incomes, recurringExpenses: ledgers.recurringExpenses }} />

      {ready && (due.length > 0 || done.length > 0) && (
        <section className="fl-m-sec fl-m-period" aria-label="本期">
          <div className="fl-m-sec-head">
            <h2 className="fl-m-h">本期</h2>
          </div>
          {due.length > 0 && (
            <div className="fl-m-due" role="group" aria-label="待確認">
              <div className="fl-m-due-title">
                待確認 · <span className="num">{due.length}</span> 筆
              </div>
              {due.map((d) => (
                <div key={d.key} className="fl-m-due-row">
                  <span className="who">
                    <span className="t">
                      {d.name} <span className="num p">{d.period.replace('-', '/')}</span>
                    </span>
                    <span className="s">
                      預定 <span className="num">{mmdd(d.dueDate)}</span> ·{' '}
                      <span className={`st ${d.state}`}>{dueStateLabel(d.state)}</span> ·{' '}
                      <span className="num">{ccySigned(d.amount, d.currency)}</span>
                    </span>
                  </span>
                  {canEdit && (
                    <span className="acts">
                      <button type="button" className="pill sm" onClick={() => skipDue(props, ledgers, d)}>
                        略過
                      </button>
                      <button type="button" className="pill sm primary" onClick={() => confirmDue(props, d)}>
                        確認
                      </button>
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
          {done.map((d) => (
            <div key={d.key} className={`fl-m-done-row${d.skipped ? ' skipped' : ''}`}>
              <span className="who">
                <span className="t">
                  {d.name} <span className="num p">{d.period.replace('-', '/')}</span>
                </span>
                <span className="s">{doneLabel(d)}</span>
              </span>
              <span className="amt">{d.amount === null ? '—' : ccySigned(d.amount, d.currency)}</span>
              {canEdit && d.edit && (
                <button type="button" className="m-link" onClick={() => d.edit && props.open(d.edit)}>
                  修改
                </button>
              )}
            </div>
          ))}
        </section>
      )}

      <section className="fl-m-sec fl-m" aria-label="固定收支">
        <div className="fl-m-sec-head">
          <h2 className="fl-m-h">規則</h2>
        </div>
        <div className="fl-m-body">
          {active.length === 0 && (
            <div className="wb-empty">
              {ready ? '還沒有固定收支。' : pendingText([ledgers.incomes, ledgers.recurringExpenses])}
            </div>
          )}
          {active.map(ruleRow)}
        </div>
        <div className="fl-m-foot">
          <span className="k">{ready ? `啟用 ${counts.on} · 停用 ${counts.off}` : '啟用 — · 停用 —'}</span>
          <span className="v">{ready ? `${twdSigned(fixed.net)} / 月` : '—'}</span>
        </div>
      </section>

      {archived.length > 0 && (
        <section className="fl-m-sec fl-m-archived" aria-label="已停用">
          <div className="fl-m-sec-head">
            <h2 className="fl-m-h">已停用</h2>
            <span className="fl-m-note">只能停用、不能刪除</span>
          </div>
          <div className="fl-m-body">{archived.map(ruleRow)}</div>
        </section>
      )}
    </div>
  );
}
