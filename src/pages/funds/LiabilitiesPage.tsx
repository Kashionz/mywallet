import { Fragment, useId, useState, type KeyboardEvent } from 'react';
import LedgerNotices from '../../components/wb/LedgerNotices';
import { LEDGER_LABELS } from '../../hooks/ledgerStatus';
import AnimatedNumber from '../../components/AnimatedNumber';
import IconButton from '../../components/IconButton';
import MoreMenu from '../../components/wb/MoreMenu';
import { EmptyRow, ToolsHead } from '../../components/wb/Table';
import WbHero from '../../components/wb/WbHero';
import { ccyAmount, money, ratioPct } from '../../format';
import {
  dueKpi,
  dueView,
  liabilityProgress,
  liabilityShare,
  payPreset,
  perPeriodLabel,
  repaymentAccount,
  repaymentAmount,
  shortDate,
  sortRepayments,
  yearRepaid,
} from '../../selectors/liabilities';
import { UPCOMING_WARN_DAYS } from '../../selectors/upcoming';
import {
  KindBadge,
  LiabilityDetail,
  ProgressBar,
  RepaymentExtras,
  liabilitiesMenu,
  removeRepayment,
  type LiabilityScreenProps,
} from './LiabilitiesParts';

/**
 * 資金 › 負債（桌機）。一張卡：上半負債表（點一列展開明細與動作）、下半還款紀錄
 * （hover 出編輯／刪除）、底部今年已還。兩段共用卡片高度，各自在卡片裡捲。
 *
 * **這一頁的任何東西都不套 `--up` / `--down`** —— 負債是中性資訊，欠得多不是「跌」。
 * 提醒用 `--warn`；進度條用次色。
 */
export default function LiabilitiesPage(props: LiabilityScreenProps) {
  const { snap, canEdit, open, repayments } = props;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const repTitleId = useId();
  // 還款紀錄的欄數：4 欄 ＋ 能改資料時列尾的操作欄
  const repCols = canEdit ? 5 : 4;
  if (!snap) return null;

  const now = new Date();
  const rows = snap.liabilities ?? [];
  const kpi = dueKpi(rows, now);
  const reps = repayments.data ? sortRepayments(repayments.data.repayments) : null;
  const fallbackRate = snap.fx.source === 'fallback' && rows.some((l) => l.currency !== 'TWD');

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const onRowKey = (e: KeyboardEvent, id: string) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle(id);
    }
  };

  return (
    <div className="wb-page">
      <WbHero
        eyebrow="資金 › 負債 · 總餘額"
        value={<AnimatedNumber value={snap.totals.liabilities} />}
        valueTitle={`所有負債的未償餘額（外幣換成台幣）。負債不計入總資產；淨資產 = 總資產 − 負債 = ${money(snap.totals.netWorth)}`}
        kpis={[
          {
            key: 'due',
            value: money(kpi.amount),
            // 有東西要繳時用提醒色（負債不套漲跌色）
            tone: kpi.count > 0 ? 'warn' : undefined,
            caption: kpi.caption,
            title: `本期還沒繳、或 ${UPCOMING_WARN_DAYS} 天內就要繳的負債，這一期合計（信用卡算未償餘額、貸款算月付金）。只是提醒，不會自動扣款。`,
          },
          {
            key: 'share',
            value: ratioPct(liabilityShare(snap)),
            caption: '佔總資產',
            title: '負債 ÷ 總資產（股票＋現金）',
          },
        ]}
        note={
          fallbackRate ? (
            <>匯率為離線備援值，外幣負債的台幣換算僅供參考。</>
          ) : undefined
        }
        actions={
          <>
            <MoreMenu items={liabilitiesMenu(props, now, { withPay: false })} />
            {canEdit && (
              <button
                type="button"
                className="pill primary"
                disabled={rows.length === 0}
                title={rows.length === 0 ? '先新增一筆負債' : undefined}
                onClick={() => open({ kind: 'repayment', preset: payPreset(rows, now) })}
              >
                登記還款
              </button>
            )}
          </>
        }
      />

      <section className="wb-card lb" aria-label="負債與還款">
        <div className="lb-liab" role="table" aria-label="負債">
          <div className="lb-head" role="row">
            <span role="columnheader">負債</span>
            <span role="columnheader">類型</span>
            <span role="columnheader" className="r">
              餘額
            </span>
            <span role="columnheader" className="r">
              每期
            </span>
            <span role="columnheader">到期</span>
            <span role="columnheader">進度</span>
          </div>
          <div className="lb-body" role="rowgroup">
            {rows.length === 0 && (
              <EmptyRow cols={6}>
                還沒有負債。貸款與信用卡的未償餘額都記在這裡。
                {canEdit && (
                  <button type="button" className="pill" onClick={() => open({ kind: 'liability', row: null })}>
                    新增負債
                  </button>
                )}
              </EmptyRow>
            )}
            {rows.map((l) => {
              const due = dueView(l, now);
              const prog = liabilityProgress(l, reps, now);
              const isOpen = expanded.has(l.id);
              return (
                <Fragment key={l.id}>
                  <div
                    className={`lb-row${isOpen ? ' open' : ''}`}
                    role="row"
                    tabIndex={0}
                    aria-expanded={isOpen}
                    title={canEdit ? '點一下看明細與動作' : '點一下看明細'}
                    onClick={() => toggle(l.id)}
                    onKeyDown={(e) => onRowKey(e, l.id)}
                  >
                    <span role="cell" className="n">
                      <span className="t">{l.institution}</span>
                      {l.currency !== 'TWD' && <span className="ccy">{l.currency}</span>}
                    </span>
                    <span role="cell" className="k">
                      <KindBadge kind={l.kind} />
                    </span>
                    <span
                      role="cell"
                      className="bal"
                      title={l.currency !== 'TWD' ? `約台幣 ${money(l.twdValue)}` : undefined}
                    >
                      {/* 原幣：外幣兩位小數（跟即將發生、手機卡片同一個寫法）；幣別在名稱格 */}
                      {ccyAmount(l.balance, l.currency, { code: false })}
                    </span>
                    <span role="cell" className="per">
                      {perPeriodLabel(l)}
                    </span>
                    <span role="cell" className={`due${due.soon ? ' warn' : ''}`} title={due.title || undefined}>
                      {due.label}
                    </span>
                    <span role="cell" className="prog">
                      <ProgressBar ratio={prog.ratio} label={`${l.institution} 進度：${prog.label}`} />
                      <span className="cap">{prog.label}</span>
                    </span>
                  </div>
                  {isOpen && (
                    <div className="lb-open" role="row">
                      <div role="cell" aria-colspan={6}>
                        <LiabilityDetail l={l} ctx={props} now={now} />
                      </div>
                    </div>
                  )}
                </Fragment>
              );
            })}
          </div>
        </div>

        <div className="lb-rep">
          <div className="lb-rep-title">
            <h2 className="wb-card-title" id={repTitleId}>
              還款紀錄
            </h2>
          </div>
          <LedgerNotices books={[{ label: LEDGER_LABELS.repayments, ledger: repayments }]} />
          <div className="lb-rtable" role="table" aria-labelledby={repTitleId}>
            <div className="lb-rhead" role="row">
              <span role="columnheader">日期</span>
              <span role="columnheader">負債</span>
              <span role="columnheader" className="r">
                金額
              </span>
              <span role="columnheader">來源帳戶</span>
              {canEdit && <ToolsHead />}
            </div>
            <div className="lb-rbody" role="rowgroup">
              {reps === null && !repayments.error && (
                <EmptyRow cols={repCols}>讀取中…</EmptyRow>
              )}
              {reps?.length === 0 && (
                <EmptyRow cols={repCols}>
                  還沒有還款紀錄。{canEdit && rows.length > 0 && '按右上「登記還款」記一筆，會扣現金並減負債餘額。'}
                </EmptyRow>
              )}
              {reps?.map((r) => (
                <div className="lb-rrow" role="row" key={r.id} title={r.date}>
                  <span role="cell" className="d">
                    {shortDate(r.date, now)}
                  </span>
                  <span role="cell" className="n">
                    {r.liabilityName || '—'}
                  </span>
                  <span role="cell" className="amt">
                    {repaymentAmount(r)}
                  </span>
                  <span role="cell" className="acc">
                    {repaymentAccount(r, snap)}
                    <RepaymentExtras r={r} />
                  </span>
                  {canEdit && (
                    <span className="row-tools" role="cell">
                      <IconButton label="編輯還款紀錄" icon="edit" onClick={() => open({ kind: 'repayment', row: r })} />
                      <IconButton
                        className="danger"
                        label="刪除還款紀錄"
                        icon="trash"
                        onClick={() => removeRepayment(props, r)}
                      />
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="wb-card-foot">
          <span className="k">今年已還</span>
          <span className="v">{reps ? money(yearRepaid(reps, snap.fx.rates, now)) : '—'}</span>
        </div>
      </section>
    </div>
  );
}
