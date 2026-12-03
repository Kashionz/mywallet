import { useState } from 'react';
import LedgerNotices from '../../components/wb/LedgerNotices';
import { LEDGER_LABELS } from '../../hooks/ledgerStatus';
import { ccyAmount, twdMoney } from '../../format';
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
import Collapse from '../../components/Collapse';

/** 手機的還款紀錄先放最近 5 筆，其餘按「全部 N 筆」展開 */
const RECENT = 5;

/**
 * 手機 帳戶 › 負債與還款：跟桌機同一個順序，單欄 ——
 * 負債（一張分組清單，點一列看明細與動作）→ 還款紀錄（最近 5 筆，點一列出編輯／刪除）。
 * 「新增還款」「新增債務」「同步負債」在頁首右上的 ⋯。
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
    <div className="fd-m">
      <section className="fd-m-sec" aria-labelledby="fd-m-lia">
        <div className="fd-m-head">
          <h2 className="fd-m-title" id="fd-m-lia">
            負債
          </h2>
          <span className="fd-m-meta num">{rows.length} 筆</span>
        </div>
        <div className="fd-m-panel">
          {rows.length === 0 && (
            <div className="wb-empty">
              還沒有負債。
              {canEdit && (
                <button type="button" className="pill primary" onClick={() => open({ kind: 'liability', row: null })}>
                  <PlusGlyph strokeWidth={2.1} />
                  <span>新增債務</span>
                </button>
              )}
            </div>
          )}
          {rows.map((l) => {
            const due = dueView(l, now);
            const prog = liabilityProgress(l, reps, now);
            const isOpen = openId === l.id;
            return (
              <section key={l.id} className="fd-m-item" aria-label={l.institution}>
                <button
                  type="button"
                  className="fd-m-lia"
                  aria-expanded={isOpen}
                  onClick={() => setOpenId(isOpen ? null : l.id)}
                >
                  <span className="r1">
                    <span className="n">{l.institution}</span>
                    <KindBadge kind={l.kind} />
                    {l.currency !== 'TWD' && <span className="ccy">{l.currency}</span>}
                    {/* 帶號的原幣金額：繳清（0）不會變成「−0」，外幣留兩位小數；中性色，不套漲跌 */}
                    <span className="bal num">{ccyAmount(-l.balance, l.currency, { signed: true })}</span>
                  </span>
                  <ProgressBar ratio={prog.ratio} label={`${l.institution} 進度：${prog.label}`} />
                  <span className="r3">
                    <span className={`due${due.soon ? ' warn' : ''}`}>
                      {due.label}
                      {due.days !== null && due.days < 0 && due.soon && ` ${-due.days} 天`}
                    </span>
                    <span className="per num">應繳 {dueAmountLabel(l, now)}</span>
                    <span className="cap">{prog.label}</span>
                  </span>
                </button>
                <Collapse open={isOpen}><LiabilityDetail l={l} ctx={props} now={now} compact /></Collapse>
              </section>
            );
          })}
        </div>
      </section>

      <section className="fd-m-sec" aria-label="還款紀錄">
        <div className="fd-m-head">
          <h2 className="fd-m-title">還款紀錄</h2>
          {all.length > RECENT && (
            <button type="button" className="m-link fd-m-meta" onClick={() => setShowAll((v) => !v)}>
              {showAll ? `只看最近 ${RECENT} 筆` : `全部 ${all.length} 筆`}
            </button>
          )}
        </div>
        <div className="fd-m-panel">
          <LedgerNotices books={[{ label: LEDGER_LABELS.repayments, ledger: repayments }]} />
          {reps === null && !repayments.error && <div className="wb-empty">讀取中…</div>}
          {reps?.length === 0 && <div className="wb-empty">還沒有還款紀錄。</div>}
          {shown.map((r) => {
            const body = (
              <>
                <span className="d num">{shortDate(r.date, now)}</span>
                <span className="who">
                  <span className="t">{r.liabilityName || '—'}</span>
                  <span className="s">
                    {repaymentAccount(r, snap)}
                    <RepaymentExtras r={r} />
                  </span>
                </span>
                <span className="amt num">{repaymentAmount(r)}</span>
              </>
            );
            const toolsOpen = toolsId === r.id;
            return (
              <div key={r.id} className="fd-m-item">
                {canEdit ? (
                  <button
                    type="button"
                    className="fd-m-row"
                    aria-expanded={toolsOpen}
                    aria-label={`${r.date} ${r.liabilityName} ${repaymentAmount(r)}：編輯或刪除`}
                    onClick={() => setToolsId(toolsOpen ? null : r.id)}
                  >
                    {body}
                  </button>
                ) : (
                  <div className="fd-m-row">{body}</div>
                )}
                {canEdit && toolsOpen && (
                  <div className="fd-m-tools">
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
          <div className="fd-m-foot">
            <span>今年已還</span>
            <span className="v">{reps ? twdMoney(yearRepaid(reps, snap.fx.rates, now)) : '—'}</span>
          </div>
        </div>
      </section>
    </div>
  );
}
