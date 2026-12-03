import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { useExpandableRows } from '../../hooks/useExpandableRows';
import AnimatedNumber from '../../components/AnimatedNumber';
import MoreMenu from '../../components/wb/MoreMenu';
import PageSummary from '../../components/wb/PageSummary';
import { EmptyRow } from '../../components/wb/Table';
import { ccyAmount, twdMoney, ratioPct } from '../../format';
import { isoYear } from '../../selectors/dates';
import {
  dueKpi,
  dueView,
  liabilityProgress,
  liabilityShare,
  dueAmountLabel,
  payPreset,
  repaidIn,
  sortRepayments,
} from '../../selectors/liabilities';
import { UPCOMING_WARN_DAYS } from '../../selectors/upcoming';
import {
  KindBadge,
  LiabilityDetail,
  ProgressBar,
  type LiabilityScreenProps,
} from './LiabilitiesParts';
import RepaymentLog from './RepaymentLog';
import { PlusGlyph } from '../../navIcons';
import { canCashSync } from '../pageActions';
import Collapse from '../../components/Collapse';

/**
 * 帳戶 › 負債與還款（桌機）。一頁、一個摘要、兩段：
 *
 * 1. 摘要列：負債總額，旁邊是本期待繳（提醒色）、今年已還、今年利息、佔總資產。
 *    主動作「新增還款」；「同步負債」（本機、從銀行抓信用卡本期應繳）收進 ⋯。
 * 2. 負債：每筆的餘額、本期應繳、到期狀態與進度；點一列展開明細與動作。
 *    「新增債務」在這一段標題的右邊。
 * 3. 還款紀錄：整寬表格，可編輯；刪除不還原現金與負債。還款讀不到時（進度條也會是「—」）
 *    錯誤寫在這一段。
 *
 * **這一頁的任何東西都不套 `--up` / `--down`** —— 負債是中性資訊，欠得多不是「跌」。
 * 提醒用 `--warn`；進度條用次色。
 */
export default function LiabilitiesPage(props: LiabilityScreenProps) {
  const { snap, canEdit, open, repayments } = props;
  // 剛展開的那一筆：明細捲進看得到的範圍（列在下半、或視窗矮時會展開在捲軸外）
  const [justOpened, setJustOpened] = useState<string | null>(null);
  const onExpand = useCallback((id: string, opening: boolean) => setJustOpened(opening ? id : null), []);
  const { openRows: expanded, toggle, onRowKey } = useExpandableRows(onExpand);
  const openedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (justOpened) openedRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [justOpened]);
  if (!snap) return null;

  const now = new Date();
  const rows = snap.liabilities ?? [];
  const kpi = dueKpi(rows, now);
  const reps = repayments.data ? sortRepayments(repayments.data.repayments) : null;
  const rates = snap.fx.rates;
  const year = isoYear(now);
  const fallbackRate = snap.fx.source === 'fallback' && rows.some((l) => l.currency !== 'TWD');

  return (
    <div className="fd-page">
      <PageSummary
        label="負債總額"
        maskValue
        value={<AnimatedNumber value={snap.totals.liabilities} />}
        valueTitle={`所有負債的未償餘額（外幣換成台幣）。負債不計入總資產；淨資產 = 總資產 − 負債 = ${twdMoney(snap.totals.netWorth)}`}
        stats={[
          {
            key: 'due',
            value: twdMoney(kpi.amount),
            // 有東西要繳時用提醒色（負債不套漲跌色）
            tone: kpi.count > 0 ? 'warn' : undefined,
            caption: kpi.caption,
            title: `本期還沒繳、或 ${UPCOMING_WARN_DAYS} 天內就要繳的負債，這一期合計（信用卡算未償餘額、貸款算月付金）。只是提醒，不會自動扣款。`,
          },
          {
            key: 'repaid',
            value: reps ? twdMoney(repaidIn(reps, rates, year)) : '—',
            caption: '今年已還',
            title: '今年所有還款的實付總額（含利息；外幣換成台幣）',
          },
          {
            key: 'interest',
            value: reps ? twdMoney(repaidIn(reps, rates, year, 'interest')) : '—',
            caption: '今年利息',
            title: '今年還款裡拆出來的利息合計。沒填利息的還款不算在內',
          },
          {
            key: 'share',
            value: ratioPct(liabilityShare(snap)),
            caption: '佔總資產',
            title: '負債 ÷ 總資產（股票＋現金）',
          },
        ]}
        note={fallbackRate ? '匯率為離線備援值，外幣負債的台幣換算僅供參考。' : undefined}
        actions={
          canEdit ? (
            <>
              <MoreMenu
                items={
                  canCashSync(props)
                    ? [{ key: 'sync', label: '同步負債', onSelect: () => open({ kind: 'cashSync', target: 'liabilities' }) }]
                    : []
                }
              />
              <button
                type="button"
                className="pill primary"
                disabled={rows.length === 0}
                title={rows.length === 0 ? '先新增一筆負債' : undefined}
                onClick={() => open({ kind: 'repayment', preset: payPreset(rows, now) })}
              >
                <PlusGlyph strokeWidth={2.1} />
                <span>新增還款</span>
              </button>
            </>
          ) : undefined
        }
      />

      <section className="fd-sec" aria-labelledby="fd-lia-title">
        <div className="fd-sec-head">
          <h2 className="fd-sec-title" id="fd-lia-title">
            負債<span className="fd-count">{rows.length}</span>
          </h2>
          {canEdit && (
            <button type="button" className="pill sm fd-sec-action" onClick={() => open({ kind: 'liability', row: null })}>
              <PlusGlyph strokeWidth={2.1} />
              <span>新增債務</span>
            </button>
          )}
        </div>
        <div className="fd-table fd-lia" role="table" aria-label="負債">
          <div className="fd-thead" role="row">
            <span role="columnheader">負債</span>
            <span role="columnheader">類型</span>
            <span role="columnheader" className="r">
              餘額
            </span>
            <span role="columnheader" className="r">
              應繳
            </span>
            <span role="columnheader">到期</span>
            <span role="columnheader">進度</span>
          </div>
          <div role="rowgroup">
            {rows.length === 0 && (
              <EmptyRow cols={6}>還沒有負債。貸款與信用卡的未償餘額都記在這裡。</EmptyRow>
            )}
            {rows.map((l) => {
              const due = dueView(l, now);
              const prog = liabilityProgress(l, reps, now);
              const isOpen = expanded.has(l.id);
              return (
                <Fragment key={l.id}>
                  <div
                    className={`fd-tr fd-lrow${isOpen ? ' open' : ''}`}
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
                      title={l.currency !== 'TWD' ? `約台幣 ${twdMoney(l.twdValue)}` : undefined}
                    >
                      {ccyAmount(l.balance, l.currency)}
                    </span>
                    <span role="cell" className="per">
                      {dueAmountLabel(l, now)}
                    </span>
                    <span role="cell" className={`due${due.soon ? ' warn' : ''}`} title={due.title || undefined}>
                      {due.label}
                    </span>
                    <span role="cell" className="prog">
                      <ProgressBar ratio={prog.ratio} label={`${l.institution} 進度：${prog.label}`} />
                      <span className="cap">{prog.label}</span>
                    </span>
                  </div>
                  <Collapse open={isOpen}>
                    <div className="fd-open" role="row" ref={l.id === justOpened ? openedRef : undefined}>
                      <div role="cell" aria-colspan={6}>
                        <LiabilityDetail l={l} ctx={props} now={now} />
                      </div>
                    </div>
                  </Collapse>
                </Fragment>
              );
            })}
          </div>
        </div>
      </section>

      <RepaymentLog {...props} now={now} />
    </div>
  );
}
