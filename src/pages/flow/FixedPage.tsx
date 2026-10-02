import type { KeyboardEvent } from 'react';
import AnimatedNumber from '../../components/AnimatedNumber';
import Badge from '../../components/wb/Badge';
import MoreMenu from '../../components/wb/MoreMenu';
import { EmptyRow } from '../../components/wb/Table';
import WbHero from '../../components/wb/WbHero';
import { twdMoney, twdSigned } from '../../format';
import { ccySigned } from '../../selectors/cashflow';
import { mmdd } from '../../selectors/dates';
import { cycleLabel, dueStateLabel, type DueRow, type FixedRow } from '../../selectors/recurring';
import type { Ledgers, PageProps } from '../types';
import { archiveRule, confirmDue, ruleItems, skipDue } from './actions';
import { KIND_BADGE, RuleSwitch, clickable, fixedData, openFixedRow, ruleDetail } from './parts/fixed';
import FlowNotices from './parts/FlowNotices';
import { pendingText } from '../../hooks/ledgerStatus';
import { PlusGlyph } from '../../navIcons';

export interface FixedPageProps extends PageProps {
  ledgers: Pick<Ledgers, 'expenses' | 'incomes' | 'recurringExpenses'>;
}

/**
 * 待確認：到這個月為止還沒確認的期別。跟下面的規則表用同一組欄寬，金額對得齊。
 * 固定收入與支出只寫流水；還款開既有記帳視窗，送出後會更新現金與負債。
 */
function DueStrip({ due, props }: { due: DueRow[]; props: FixedPageProps }) {
  if (due.length === 0) return null;
  return (
    <div className="fl-due" role="rowgroup" aria-label="待確認">
      {/* 標題就是這一組的名稱（aria-label）；rowgroup 底下只能有列，筆數由列數講 */}
      <div className="fl-due-title" aria-hidden="true">
        待確認 · <span className="num">{due.length}</span> 筆
      </div>
      {due.map((d) => (
        <div key={d.key} className="fl-frow fl-due-row" role="row">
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
          <span className={`x ${d.state}`} role="cell">
            {dueStateLabel(d.state)}
          </span>
          <span className="acts" role="cell">
            {props.canEdit && (
              <>
                <button type="button" className="pill sm primary" onClick={() => confirmDue(props, d)}>
                  {d.kind === 'income' ? '確認收到' : d.kind === 'repayment' ? '確認還款' : '確認支付'}
                </button>
                {d.kind !== 'repayment' && (
                  <button type="button" className="pill sm" onClick={() => skipDue(props, props.ledgers, d)}>
                    略過
                  </button>
                )}
              </>
            )}
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * 收支 › 固定收支（畫面 13）。hero 是每月固定淨額（只算啟用中、這個月有效
 * 的規則；負債月付金是還款，不算進去 —— 跟設計稿的 18,390 一致）。表格是
 * 規則 ＋ 從負債推出來的唯讀「還款」列。
 */
export default function FixedPage(props: FixedPageProps) {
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
    <div className="wb-page">
      <WbHero
        eyebrow="收支 › 固定收支 · 每月淨額"
        value={ready ? <AnimatedNumber value={fixed.net} signed /> : '—'}
        valueTitle="啟用中的固定收入 − 固定支出（這個月有效的規則，外幣以目前匯率換成台幣）。負債的月付金是還款，不算在內"
        kpis={[
          { key: 'in', value: ready ? twdMoney(fixed.income) : '—', caption: '固定收入' },
          { key: 'out', value: ready ? twdMoney(fixed.expense) : '—', caption: '固定支出' },
        ]}
        // 設計稿是一顆「新增規則」，但規則有收入與支出兩種（兩個不同的視窗），
        // 所以按下去先選一種；選單就是 ⋯ 那一份的外觀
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

      <section className="wb-card fl-fixed" aria-label="固定收支">
        <FlowNotices ledgers={{ incomes: ledgers.incomes, recurringExpenses: ledgers.recurringExpenses }} />
        <div className="fl-ftable" role="table" aria-label="固定收支規則">
          <DueStrip due={due} props={props} />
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
          <div className="fl-fbody" role="rowgroup">
            {rows.length === 0 && (
              <EmptyRow cols={6}>
                {!ready
                  ? pendingText([ledgers.incomes, ledgers.recurringExpenses])
                  : canEdit
                    ? '還沒有固定收支。按右上「新增規則」建立每月的薪資、房租、訂閱。'
                    : '還沒有固定收支。'}
              </EmptyRow>
            )}
            {rows.map((row) => {
              const can = clickable(row, canEdit);
              return (
                <div
                  key={row.key}
                  className={`fl-frow${row.status !== 'on' ? ' off' : ''}${can ? ' click' : ''}`}
                  role="row"
                  tabIndex={can ? 0 : undefined}
                  title={row.liability ? '到 資金 › 負債 修改月付金與繳款日' : can ? '點一下編輯規則' : undefined}
                  onClick={can ? () => openFixedRow(props, row) : undefined}
                  onKeyDown={can ? (e) => onKey(e, row) : undefined}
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
                    <RuleSwitch row={row} canEdit={canEdit} onArchive={onArchive} />
                  </span>
                </div>
              );
            })}
          </div>
        </div>
        <div className="wb-card-foot">
          <span className="k">{ready ? `啟用中 ${counts.on} 條 · 停用 ${counts.off} 條` : '啟用中 — 條 · 停用 — 條'}</span>
          <span className="v">{ready ? `${twdSigned(fixed.net)} / 月` : '—'}</span>
        </div>
      </section>
    </div>
  );
}
