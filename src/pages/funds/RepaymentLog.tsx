import IconButton from '../../components/IconButton';
import LedgerNotices from '../../components/wb/LedgerNotices';
import { EmptyRow, ToolsHead } from '../../components/wb/Table';
import { ccyAmount, twdMoney } from '../../format';
import { LEDGER_LABELS } from '../../hooks/ledgerStatus';
import { isoMonth } from '../../selectors/dates';
import {
  repaidIn,
  repaymentAccount,
  repaymentAmount,
  repaymentInterest,
  shortDate,
  sortRepayments,
} from '../../selectors/liabilities';
import { removeRepayment, type LiabilityScreenProps } from './LiabilitiesParts';

/**
 * 負債與還款頁的下半：還款紀錄（桌機）。
 *
 * 一列：日期、負債、金額、本金、利息、扣款帳戶、備註；hover 出編輯／刪除（浮在備註上，
 * 不蓋到金額）。還款紀錄可以編輯；刪除不還原現金與負債（確認框會講）。
 * 跟負債一樣不套 `--up` / `--down`。新增還款是頁面摘要列的主鈕，這裡不重複放。
 */
export default function RepaymentLog(props: LiabilityScreenProps & { now: Date }) {
  const { snap, canEdit, open, repayments, now } = props;
  // 7 欄 ＋ 能改資料時列尾的操作欄
  const cols = canEdit ? 8 : 7;
  if (!snap) return null;

  const liabilities = snap.liabilities ?? [];
  const reps = repayments.data ? sortRepayments(repayments.data.repayments) : null;

  return (
    <section className="fd-sec" id="repayments" aria-labelledby="fd-reps-title">
      <div className="fd-sec-head">
        <h2 className="fd-sec-title" id="fd-reps-title">
          還款紀錄
        </h2>
        <span className="fd-sec-meta">
          {reps ? (
            <>
              本月已還 <span className="num">{twdMoney(repaidIn(reps, snap.fx.rates, isoMonth(now)))}</span>
              {' · '}共 <span className="num">{reps.length}</span> 筆
            </>
          ) : (
            '—'
          )}
        </span>
      </div>
      <LedgerNotices books={[{ label: LEDGER_LABELS.repayments, ledger: repayments }]} />
      <div className={`fd-table fd-reps${canEdit ? ' has-tools' : ''}`} role="table" aria-labelledby="fd-reps-title">
        <div className="fd-thead" role="row">
          <span role="columnheader">日期</span>
          <span role="columnheader">負債</span>
          <span role="columnheader" className="r">
            金額
          </span>
          <span role="columnheader" className="r">
            本金
          </span>
          <span role="columnheader" className="r">
            利息
          </span>
          <span role="columnheader">扣款帳戶</span>
          <span role="columnheader">備註</span>
          {canEdit && <ToolsHead />}
        </div>
        <div role="rowgroup">
          {reps === null && !repayments.error && <EmptyRow cols={cols}>讀取中…</EmptyRow>}
          {reps?.length === 0 && (
            <EmptyRow cols={cols}>
              還沒有還款紀錄。
              {canEdit && liabilities.length > 0 && '按右上「新增還款」記一筆，會扣現金並減負債餘額。'}
            </EmptyRow>
          )}
          {reps?.map((r) => (
            <div className="fd-tr" role="row" key={r.id} title={r.date}>
              <span role="cell" className="d">
                {shortDate(r.date, now)}
              </span>
              <span role="cell" className="t">
                {r.liabilityName || '—'}
              </span>
              <span role="cell" className="amt">
                {repaymentAmount(r)}
              </span>
              <span role="cell" className="amt sub">
                {ccyAmount(r.principal, r.currency)}
              </span>
              <span role="cell" className="amt sub">
                {repaymentInterest(r) ?? '—'}
              </span>
              <span role="cell" className="acc">
                {repaymentAccount(r, snap)}
              </span>
              <span role="cell" className="note" title={r.note || undefined}>
                {r.note}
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
    </section>
  );
}
