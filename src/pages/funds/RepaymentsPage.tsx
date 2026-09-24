import { useId } from 'react';
import AnimatedNumber from '../../components/AnimatedNumber';
import IconButton from '../../components/IconButton';
import LedgerNotices from '../../components/wb/LedgerNotices';
import MoreMenu from '../../components/wb/MoreMenu';
import { EmptyRow, ToolsHead } from '../../components/wb/Table';
import WbHero from '../../components/wb/WbHero';
import { ccyAmount, money } from '../../format';
import { LEDGER_LABELS } from '../../hooks/ledgerStatus';
import { isoMonth, isoYear } from '../../selectors/dates';
import {
  payPreset,
  repaidIn,
  repaymentAccount,
  repaymentAmount,
  repaymentInterest,
  shortDate,
  sortRepayments,
} from '../../selectors/liabilities';
import { liabilitiesMenu, removeRepayment, type LiabilityScreenProps } from './LiabilitiesParts';

/**
 * 資金 › 還款紀錄（桌機）。原本是負債頁那張卡的下半，跟負債表各分一半高度，
 * 兩邊都只看得到幾列 —— 拆成自己一頁，整張卡都是還款紀錄。
 *
 * 一列：日期、負債、金額、本金、利息、扣款帳戶、備註；hover 出編輯／刪除（浮在備註上，
 * 不蓋到金額）。刪除不還原現金與負債（確認框會講）。跟負債頁一樣不套 `--up` / `--down`。
 */
export default function RepaymentsPage(props: LiabilityScreenProps) {
  const { snap, canEdit, open, repayments } = props;
  const titleId = useId();
  // 7 欄 ＋ 能改資料時列尾的操作欄
  const cols = canEdit ? 8 : 7;
  if (!snap) return null;

  const now = new Date();
  const liabilities = snap.liabilities ?? [];
  const reps = repayments.data ? sortRepayments(repayments.data.repayments) : null;
  const rates = snap.fx.rates;
  const sum = (prefix: string, field?: 'amount' | 'interest') => (reps ? money(repaidIn(reps, rates, prefix, field)) : '—');

  return (
    <div className="wb-page">
      <WbHero
        eyebrow="資金 › 還款紀錄 · 今年已還"
        value={reps ? <AnimatedNumber value={repaidIn(reps, rates, isoYear(now))} /> : '—'}
        valueTitle="今年所有還款的實付總額（含利息；外幣換成台幣）"
        kpis={[
          { key: 'month', value: sum(isoMonth(now)), caption: '本月已還' },
          {
            key: 'interest',
            value: sum(isoYear(now), 'interest'),
            caption: '今年利息',
            title: '今年還款裡拆出來的利息合計。沒填利息的還款不算在內',
          },
        ]}
        actions={
          <>
            <MoreMenu items={liabilitiesMenu(props, now, { withPay: false })} />
            {canEdit && (
              <button
                type="button"
                className="pill primary"
                disabled={liabilities.length === 0}
                title={liabilities.length === 0 ? '先新增一筆負債' : undefined}
                onClick={() => open({ kind: 'repayment', preset: payPreset(liabilities, now) })}
              >
                登記還款
              </button>
            )}
          </>
        }
      />

      <section className="wb-card lb lb-repcard" aria-labelledby={titleId}>
        <h2 className="visually-hidden" id={titleId}>
          還款紀錄
        </h2>
        <LedgerNotices books={[{ label: LEDGER_LABELS.repayments, ledger: repayments }]} />
        <div className="lb-rtable" role="table" aria-labelledby={titleId}>
          <div className="lb-rhead" role="row">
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
          <div className="lb-rbody" role="rowgroup">
            {reps === null && !repayments.error && <EmptyRow cols={cols}>讀取中…</EmptyRow>}
            {reps?.length === 0 && (
              <EmptyRow cols={cols}>
                還沒有還款紀錄。
                {canEdit && liabilities.length > 0 && '按右上「登記還款」記一筆，會扣現金並減負債餘額。'}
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
                {/* 本金／利息各一欄：桌機寬度夠，不必像手機塞成「· 含利息 18」的附註 */}
                <span role="cell" className="amt sub">
                  {ccyAmount(r.principal, r.currency, { code: false })}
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
        <div className="wb-card-foot">
          <span className="k">共</span>
          <span className="v">{reps ? `${reps.length} 筆` : '—'}</span>
        </div>
      </section>
    </div>
  );
}
