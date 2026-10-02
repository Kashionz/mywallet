import type { KeyboardEvent } from 'react';
import Badge from '../../components/wb/Badge';
import { twdSigned } from '../../format';
import { ccySigned } from '../../selectors/cashflow';
import { mmdd } from '../../selectors/dates';
import { cycleLabel, dueStateLabel, type FixedRow } from '../../selectors/recurring';
import { archiveRule, confirmDue, skipDue } from '../flow/actions';
import type { FixedPageProps } from '../flow/FixedPage';
import { KIND_BADGE, RuleSwitch, clickable, fixedData, openFixedRow } from '../flow/parts/fixed';
import FlowNotices from '../flow/parts/FlowNotices';
import { pendingText } from '../../hooks/ledgerStatus';

/**
 * 手機 收支 › 固定：名稱＋類型＋「週期 · 下次」／金額／開關。待確認的期別
 * 列在最上面（確認／略過）。點一列開編輯視窗；新增規則在 hero 的 ⋯。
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
  const { ready, rows, counts, due, fixed } = fixedData(props);
  const onArchive = (row: FixedRow) => archiveRule(props, ledgers, row);

  const onKey = (e: KeyboardEvent, row: FixedRow) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openFixedRow(props, row);
    }
  };

  return (
    <section className="m-card fl-m fl-m-rec" aria-label="固定收支">
      <div className="m-card-title">固定收支</div>
      <FlowNotices ledgers={{ incomes: ledgers.incomes, recurringExpenses: ledgers.recurringExpenses }} />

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
                  <button type="button" className="pill sm primary" onClick={() => confirmDue(props, d)}>
                    {d.kind === 'income' ? '收到' : d.kind === 'repayment' ? '確認還款' : '支付'}
                  </button>
                  {d.kind !== 'repayment' && (
                    <button type="button" className="pill sm" onClick={() => skipDue(props, ledgers, d)}>
                      略過
                    </button>
                  )}
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="fl-m-body">
        {rows.length === 0 && (
          <div className="wb-empty">
            {ready ? '還沒有固定收支。' : pendingText([ledgers.incomes, ledgers.recurringExpenses])}
          </div>
        )}
        {rows.map((row) => {
          const can = clickable(row, canEdit);
          return (
            <div
              key={row.key}
              className={`fl-m-rrow${row.status !== 'on' ? ' off' : ''}${can ? ' click' : ''}`}
              /* 列裡面還有開關（按鈕），所以列本身不能是 <button>（互動元件不能
                 巢狀）—— 但「不是 button」不等於「什麼都不是」：可以 focus、有
                 click／鍵盤處理卻沒有 role 與名字的 <div>，螢幕閱讀器唸出來是一
                 段純文字，使用者不知道它可以按。role + aria-label 兩個都補上。
                 名字最後講「點一下會發生什麼」，跟 `.mh-row` 的寫法一致。
                 原本掛的 `title` 拿掉：手機沒有 hover，那行字永遠不會出現，現在
                 也跟 aria-label 重複了。 */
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
        })}
      </div>

      <div className="fl-m-foot">
        <span className="k">{ready ? `啟用 ${counts.on} · 停用 ${counts.off}` : '啟用 — · 停用 —'}</span>
        <span className="v">{ready ? `${twdSigned(fixed.net)} / 月` : '—'}</span>
      </div>
    </section>
  );
}
