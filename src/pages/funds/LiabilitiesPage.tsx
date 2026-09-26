import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import LedgerNotices from '../../components/wb/LedgerNotices';
import { LEDGER_LABELS } from '../../hooks/ledgerStatus';
import AnimatedNumber from '../../components/AnimatedNumber';
import { EmptyRow } from '../../components/wb/Table';
import WbHero from '../../components/wb/WbHero';
import { ccyAmount, money, ratioPct } from '../../format';
import {
  dueKpi,
  dueView,
  liabilityProgress,
  liabilityShare,
  dueAmountLabel,
  sortRepayments,
  yearRepaid,
} from '../../selectors/liabilities';
import { UPCOMING_WARN_DAYS } from '../../selectors/upcoming';
import {
  KindBadge,
  LiabilityDetail,
  ProgressBar,
  type LiabilityScreenProps,
} from './LiabilitiesParts';
import { PlusGlyph, RefreshGlyph } from '../../navIcons';
import { canCashSync } from '../pageActions';

/**
 * 資金 › 負債（桌機）。一張卡：負債表（點一列展開明細與動作）、底部今年已還與
 * 到還款紀錄的連結。還款紀錄原本是這張卡的下半，兩邊各分一半高度都看不到幾列，
 * 拆到「資金 › 還款紀錄」自己一頁。這頁仍然要讀還款（進度條「已還 N 期」靠它）。
 *
 * **這一頁的任何東西都不套 `--up` / `--down`** —— 負債是中性資訊，欠得多不是「跌」。
 * 提醒用 `--warn`；進度條用次色。
 */
export default function LiabilitiesPage(props: LiabilityScreenProps) {
  const { snap, canEdit, open, goto, repayments } = props;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  // 剛展開的那一筆：明細捲進負債表看得到的範圍（列在下半、或視窗矮時會展開在捲軸外）
  const [justOpened, setJustOpened] = useState<string | null>(null);
  const openedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (justOpened) openedRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [justOpened]);
  if (!snap) return null;

  const now = new Date();
  const rows = snap.liabilities ?? [];
  const kpi = dueKpi(rows, now);
  const reps = repayments.data ? sortRepayments(repayments.data.repayments) : null;
  const fallbackRate = snap.fx.source === 'fallback' && rows.some((l) => l.currency !== 'TWD');

  const toggle = (id: string) => {
    const opening = !expanded.has(id);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setJustOpened(opening ? id : null);
  };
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
        // 新增還款在還款紀錄頁（和展開列的「記一筆還款」）；這頁的主動作是新增債務。
        // 「同步負債」只在本機：從銀行抓信用卡本期應繳
        actions={
          canEdit ? (
            <>
              {canCashSync(props) && (
                <button type="button" className="pill" onClick={() => open({ kind: 'cashSync', target: 'liabilities' })}>
                  <RefreshGlyph />
                  <span>同步負債</span>
                </button>
              )}
              <button type="button" className="pill primary" onClick={() => open({ kind: 'liability', row: null })}>
                <PlusGlyph strokeWidth={2.1} />
                <span>新增債務</span>
              </button>
            </>
          ) : undefined
        }
      />

      <section className="wb-card lb" aria-label="負債">
        {/* 還款讀不到時進度條會不準：錯誤一樣要講出來 */}
        <LedgerNotices books={[{ label: LEDGER_LABELS.repayments, ledger: repayments }]} />
        <div className="lb-liab" role="table" aria-label="負債">
          <div className="lb-head" role="row">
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
          <div className="lb-body" role="rowgroup">
            {rows.length === 0 && (
              <EmptyRow cols={6}>
                還沒有負債。貸款與信用卡的未償餘額都記在這裡。
                {canEdit && (
                  <button type="button" className="pill" onClick={() => open({ kind: 'liability', row: null })}>
                    <PlusGlyph strokeWidth={2.1} />
                    <span>新增債務</span>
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
                  {isOpen && (
                    <div className="lb-open" role="row" ref={l.id === justOpened ? openedRef : undefined}>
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

        <div className="wb-card-foot">
          <span className="k">今年已還</span>
          <button type="button" className="ov-link lb-foot-link" onClick={() => goto({ group: 'funds', sub: 'repayments' })}>
            看還款紀錄 →
          </button>
          <span className="v">{reps ? money(yearRepaid(reps, snap.fx.rates, now)) : '—'}</span>
        </div>
      </section>
    </div>
  );
}
