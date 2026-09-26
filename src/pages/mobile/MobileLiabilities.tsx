import { useState } from 'react';
import LedgerNotices from '../../components/wb/LedgerNotices';
import { LEDGER_LABELS } from '../../hooks/ledgerStatus';
import { ccyAmount, money } from '../../format';
import {
  dueView,
  liabilityProgress,
  dueAmountLabel,
  repaymentAccount,
  repaymentAmount,
  shortDate,
  sortRepayments,
  yearRepaid,
} from '../../selectors/liabilities';
import {
  KindBadge,
  LiabilityDetail,
  ProgressBar,
  RepaymentExtras,
  removeRepayment,
  type LiabilityScreenProps,
} from '../funds/LiabilitiesParts';
import { PlusGlyph } from '../../navIcons';

/** 設計稿的「還款紀錄」只放最近 5 筆 */
const RECENT = 5;

/**
 * 手機 資金 › 負債：每筆負債一張卡（點開看明細與動作）＋ 還款紀錄（最近 5 筆，
 * 點一列出編輯／刪除）。「新增還款」「新增債務」在 hero 右上的 ⋯。
 *
 * 不套 `--up` / `--down`：餘額寫成負數是「欠的錢」，不是「跌」。
 */
export default function MobileLiabilities(props: LiabilityScreenProps) {
  const { snap, canEdit, open, repayments } = props;
  const [openId, setOpenId] = useState<string | null>(null);
  const [toolsId, setToolsId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  if (!snap) return null;

  const now = new Date();
  const rows = snap.liabilities ?? [];
  const reps = repayments.data ? sortRepayments(repayments.data.repayments) : null;
  const all = reps ?? [];
  const shown = showAll ? all : all.slice(0, RECENT);

  return (
    <div className="m-stack">
      {rows.length === 0 && (
        <div className="m-card">
          <div className="wb-empty">
            還沒有負債。
            {canEdit && (
              <button type="button" className="pill primary" onClick={() => open({ kind: 'liability', row: null })}>
                <PlusGlyph strokeWidth={2.1} />
                <span>新增債務</span>
              </button>
            )}
          </div>
        </div>
      )}

      {rows.map((l) => {
        const due = dueView(l, now);
        const prog = liabilityProgress(l, reps, now);
        const isOpen = openId === l.id;
        return (
          <section key={l.id} className={`lb-mcard${isOpen ? ' open' : ''}`} aria-label={l.institution}>
            <button
              type="button"
              className="lb-msum"
              aria-expanded={isOpen}
              onClick={() => setOpenId(isOpen ? null : l.id)}
            >
              <span className="r1">
                <span className="n">{l.institution}</span>
                <KindBadge kind={l.kind} />
                {l.currency !== 'TWD' && <span className="ccy">{l.currency}</span>}
                {/* 帶號的原幣金額：繳清（0）不會變成「−0」，外幣留兩位小數；中性色，不套漲跌 */}
                <span className="bal">{ccyAmount(-l.balance, l.currency, { signed: true, code: false })}</span>
              </span>
              <ProgressBar ratio={prog.ratio} label={`${l.institution} 進度：${prog.label}`} />
              <span className="r3">
                <span className={`due${due.soon ? ' warn' : ''}`}>
                  {due.label}
                  {due.days !== null && due.days < 0 && due.soon && ` ${-due.days} 天`}
                </span>
                <span className="per">應繳 {dueAmountLabel(l, now)}</span>
                <span className="cap">{prog.label}</span>
              </span>
            </button>
            {isOpen && <LiabilityDetail l={l} ctx={props} now={now} compact />}
          </section>
        );
      })}

      <section className="m-card lb-mrep" aria-label="還款紀錄">
        <div className="m-card-title">
          <span>還款紀錄</span>
          {all.length > RECENT && (
            <button type="button" className="m-link" onClick={() => setShowAll((v) => !v)}>
              {showAll ? `只看最近 ${RECENT} 筆` : `全部 ${all.length} 筆`}
            </button>
          )}
        </div>
        <LedgerNotices books={[{ label: LEDGER_LABELS.repayments, ledger: repayments }]} />
        {reps === null && !repayments.error && <div className="wb-empty">讀取中…</div>}
        {reps?.length === 0 && <div className="wb-empty">還沒有還款紀錄。</div>}
        {shown.map((r) => {
          const body = (
            <>
              <span className="d">{shortDate(r.date, now)}</span>
              <span className="who">
                <span className="t">{r.liabilityName || '—'}</span>
                <span className="s">
                  {repaymentAccount(r, snap)}
                  <RepaymentExtras r={r} />
                </span>
              </span>
              <span className="amt">{repaymentAmount(r)}</span>
            </>
          );
          const toolsOpen = toolsId === r.id;
          return (
            <div key={r.id}>
              {canEdit ? (
                <button
                  type="button"
                  className="lb-mrow"
                  aria-expanded={toolsOpen}
                  aria-label={`${r.date} ${r.liabilityName} ${repaymentAmount(r)}：編輯或刪除`}
                  onClick={() => setToolsId(toolsOpen ? null : r.id)}
                >
                  {body}
                </button>
              ) : (
                <div className="lb-mrow">{body}</div>
              )}
              {canEdit && toolsOpen && (
                <div className="lb-mtools">
                  <span className="hint">刪除紀錄不還原現金與負債</span>
                  <button type="button" className="m-link" onClick={() => open({ kind: 'repayment', row: r })}>
                    編輯
                  </button>
                  <button type="button" className="m-link danger" onClick={() => removeRepayment(props, r)}>
                    刪除
                  </button>
                </div>
              )}
            </div>
          );
        })}
        <div className="lb-mfoot">
          <span className="k">今年已還</span>
          <span className="v">{reps ? money(yearRepaid(reps, snap.fx.rates, now)) : '—'}</span>
        </div>
      </section>
    </div>
  );
}
