import { useRef, useState, type CSSProperties } from 'react';
import Collapse from '../../components/Collapse';
import { cx } from '../../components/form';
import { Icon } from '../../components/mx/icons';
import { Empty, IconDot, Section, TextButton, TickMeter } from '../../components/mx/Kit';
import { Masked } from '../../components/TotalsPrivacy';
import { identityStyle } from '../../components/wb/identityStyle';
import { ccyAmount } from '../../format';
import { daysUntil, mmdd, shiftMonth } from '../../selectors/dates';
import {
  KIND_LABEL,
  ackPayload,
  dueAmountLabel,
  dueView,
  liabilityProgress,
  nextDueText,
  sortRepayments,
  type DueView,
} from '../../selectors/liabilities';
import { periodDueDate } from '../../selectors/recurring';
import type { Liability, Repayment } from '../../types';
import {
  ackDue,
  hasCardTransactions,
  liabilityFacts,
  payFor,
  removeLiability,
  type LiabilityScreenProps,
} from '../funds/LiabilitiesParts';
import { revealOpened, toggled } from '../funds/MobileParts';

/**
 * 手機 帳戶頁下半：每筆負債一張面板（刻度是數得出來的期數或天數，點開看明細與動作）。
 * 還款紀錄在桌機；新增還款、新增債務在頁首的 ⋯。
 *
 * 不套 `--up` / `--down`：餘額寫成負數是「欠的錢」，不是「跌」。
 */
export function MobileDebts(props: LiabilityScreenProps) {
  const { snap, canEdit, open, repayments } = props;
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  if (!snap) return null;
  const now = new Date();
  const rows = snap.liabilities ?? [];
  const reps = repayments.data ? sortRepayments(repayments.data.repayments) : null;
  if (rows.length === 0 && !canEdit) return null;

  return (
    <Section title="負債" meta={rows.length > 0 ? `${rows.length} 筆` : undefined} className="mx-lia">
      {rows.length === 0 && (
        <Empty
          icon="card"
          action={<TextButton className="is-primary" onClick={() => open({ kind: 'liability', row: null })}><Icon name="plus" />新增債務</TextButton>}
        >
          還沒有負債。信用卡與貸款記在這裡，就會提醒繳款日。
        </Empty>
      )}
      {rows.map((l) => (
        <Debt key={l.id} l={l} ctx={props} reps={reps} now={now} isOpen={opened.has(l.id)} onToggle={() => setOpened((s) => toggled(s, l.id))} />
      ))}
    </Section>
  );
}

/* ---------- 一筆負債 ---------- */

interface Meter {
  value: number;
  total: number;
  /** 一格是什麼（「一格 1 天」） */
  unit: string;
  label: string;
  /** 亮的在右邊：剩下的天數一路亮到繳款日，過去的在左邊變淡 */
  toEnd?: boolean;
}

/** 一排最多幾格還數得出來（320 寬的手機上一格約 3.6px） */
const MAX_TICKS = 72;

/** 不到這麼多格就不拉滿整排：一兩根散在卡片兩端，看不出是同一條刻度 */
const FEW_TICKS = 6;

/** 期數多的貸款要併格：只併成好換算的大小（兩期、一季、半年、一年…） */
const termStep = (terms: number): number => [1, 2, 3, 6, 12, 24].find((n) => terms / n <= MAX_TICKS) ?? Math.ceil(terms / MAX_TICKS);

/**
 * 這筆負債的刻度。信用卡一天一格（這一期從上個繳款日到下個繳款日），貸款一期一格
 * （記過的還款 ＋ 填的剩餘期數，跟旁邊的字同一組數字）；沒填期數但有還款紀錄的貸款
 * 一格是本金的 1%。沒有真實單位可數就不畫。
 */
function meterOf(l: Liability, reps: readonly Repayment[] | null, due: DueView, now: Date): Meter | null {
  if (l.kind === 'card') {
    if (!due.date || due.days === null) return null;
    const month = due.date.slice(0, 7);
    const late = due.days < 0;
    const from = late ? due.date : periodDueDate(shiftMonth(month, -1), l.dueDay);
    const to = late ? periodDueDate(shiftMonth(month, 1), l.dueDay) : due.date;
    const days = Math.abs(due.days);
    const span = Math.max(daysUntil(to, new Date(`${from}T00:00:00`)) ?? 30, days);
    // 逾期太久排不下就併格：截掉多的，數出來的格數會跟「逾期 N 天」對不起來
    const step = Math.ceil(span / MAX_TICKS);
    return {
      // 當天是最急的一天：亮最後那一格，不能因為「剩 0 天」就整排暗掉
      value: Math.ceil(Math.max(1, days) / step),
      total: Math.ceil(span / step),
      unit: `一格 ${step} 天`,
      label: late ? `繳款日已過 ${days} 天` : days === 0 ? '今天是繳款日' : `距離繳款日還有 ${days} 天`,
      toEnd: !late,
    };
  }
  // 還款紀錄還沒回來：不知道還了幾期，全部畫成沒還就是假的
  if (!reps || !(l.balance > 0)) return null;
  const paid = reps.filter((r) => r.liabilityId === l.id).length;
  const left = Math.trunc(l.termMonths || 0);
  const { ratio, label } = liabilityProgress(l, reps, now);
  if (left > 0) {
    const step = termStep(paid + left);
    return { value: paid / step, total: Math.ceil((paid + left) / step), unit: `一格 ${step} 期`, label };
  }
  return ratio > 0 ? { value: ratio * 100, total: 100, unit: '一格 1%', label } : null;
}

/** 什麼時候要繳：有日期就寫「10/20 · 28 天」（信用卡的刻度數的就是這個天數），沒有才寫「每月 20 日」 */
function dueText(due: DueView): string {
  if (due.soon) return due.days !== null && due.days < 0 ? `${due.label} ${-due.days} 天` : due.label;
  return due.date && due.days !== null && due.days >= 0 ? `${mmdd(due.date)} · ${due.days} 天` : due.label;
}

function Debt({ l, ctx, reps, now, isOpen, onToggle }: {
  l: Liability;
  ctx: LiabilityScreenProps;
  reps: readonly Repayment[] | null;
  now: Date;
  isOpen: boolean;
  onToggle: () => void;
}) {
  const summary = useRef<HTMLButtonElement>(null);
  const due = dueView(l, now);
  const prog = liabilityProgress(l, reps, now);
  const meter = meterOf(l, reps, due, now);
  // 等還款紀錄的時候先把刻度的位置留下來，資料回來底下的卡片才不會往下跳；
  // 讀取失敗就不留：等不到東西的空位看起來像刻度沒畫出來
  const waiting = !reps && !ctx.repayments.error && l.kind !== 'card' && l.balance > 0 && l.termMonths > 0;
  // 名稱就叫「信用卡」的不用再寫一次類型
  const kind = [KIND_LABEL[l.kind] === l.institution ? '' : KIND_LABEL[l.kind], l.currency === 'TWD' ? '' : l.currency].filter(Boolean).join(' · ');
  return (
    <section className={cx('mx-debt', due.soon && 'is-soon')} style={identityStyle(l.institution)} aria-label={l.institution}>
      <button
        type="button"
        ref={summary}
        className="mx-debt-sum"
        aria-expanded={isOpen}
        onClick={(e) => {
          onToggle();
          revealOpened(e.currentTarget, e.currentTarget.parentElement);
        }}
      >
        <span className="mx-debt-top">
          <IconDot name={l.kind === 'card' ? 'card' : 'bank'} color="var(--identity)" />
          <span className="who">
            <span className="n">{l.institution}</span>
            {kind && <span className="k">{kind}</span>}
          </span>
          {/* 帶號的原幣金額：繳清（0）不會變成「−0」，外幣留兩位小數；中性色，不套漲跌 */}
          <span className="bal"><Masked>{ccyAmount(-l.balance, l.currency, { signed: true })}</Masked></span>
        </span>
        {/* 信用卡的格子是「剩幾天」，快到期就上提醒色；貸款的是「還了幾期」，逾期只標在日期上 */}
        {meter && (
          <span className={cx('mx-debt-ticks', meter.toEnd && 'to-end', meter.total < FEW_TICKS && 'is-few')} style={{ '--n': meter.total } as CSSProperties}>
            <TickMeter value={meter.value} max={meter.total} total={meter.total} color={l.kind === 'card' && due.soon ? 'var(--warn)' : 'var(--idc)'} label={`${l.institution}：${meter.label}，${meter.unit}`} />
          </span>
        )}
        {waiting && <span className="mx-debt-ticks is-wait" aria-hidden="true" />}
        <span className="mx-debt-line">
          <span className="read">
            {/* 進度還不知道但刻度畫得出來（信用卡數的是天數）：只講一格是什麼，前面不掛一個沒頭沒尾的「—」 */}
            {!(meter && prog.label === '—') && <span className="cap">{prog.label}</span>}
            {meter && <span className="unit">{meter.unit}</span>}
          </span>
          <span className={cx('due', due.soon && 'warn')}>{dueText(due)}</span>
        </span>
        <span className="mx-debt-line is-pay">
          <span className="per">應繳 <b><Masked>{dueAmountLabel(l, now)}</Masked></b></span>
          <span className="more">{isOpen ? '收起' : '明細'}<Icon name="down" /></span>
        </span>
      </button>
      <Collapse open={isOpen}>
        <DebtDetail l={l} ctx={ctx} now={now} progress={prog.label} onAcked={() => summary.current?.focus({ preventScroll: true })} />
      </Collapse>
    </section>
  );
}

/** 展開後是金額的欄位：跟卡面上的餘額、應繳一樣要遮 */
const MONEY_FACTS = new Set(['月付', '下期', '台幣約', '下期未入帳']);
/** 名稱超過這麼多字，卡面上多半截掉了：明細裡完整寫一次 */
const LONG_NAME = 12;

function DebtDetail({ l, ctx, now, progress, onAcked }: {
  l: Liability;
  ctx: LiabilityScreenProps;
  now: Date;
  /** 卡面上寫的進度（「已還 3 期 · 剩 7 期」） */
  progress: string;
  onAcked: () => void;
}) {
  const { snap, canEdit, open } = ctx;
  const [busy, setBusy] = useState(false);
  const canAck = canEdit && Boolean(ackPayload(l));
  const bills = hasCardTransactions(l, ctx);
  const owed = dueAmountLabel(l, now);
  // 卡面上剛寫過的不再列一次（剩幾期、這期要繳多少）；數字不一樣時才留下來講清楚
  const said = (k: string, v: string): boolean =>
    (k === '剩餘期數' && progress.includes(`剩 ${v}`)) ||
    (k === '月付' && v === owed) ||
    (k === '下期' && nextDueText(l, now) === `應繳 ${owed}`) ||
    (k === '備註' && !l.note);
  const facts = [
    ...(l.institution.length > LONG_NAME ? [{ k: '名稱', v: l.institution }] : []),
    ...liabilityFacts(l, ctx, now).filter((r) => !said(r.k, r.v)),
  ];

  const ack = async () => {
    if (busy) return;
    setBusy(true);
    await ackDue(ctx, l);
    setBusy(false);
    // 忽略成功後這顆鈕就不在了：焦點回到這張卡，不要掉到頁首
    window.setTimeout(() => {
      if (document.activeElement === document.body) onAcked();
    }, 0);
  };

  return (
    <div className="mx-debt-more">
      <dl>
        {facts.map((r) => (
          <div key={r.k}>
            <dt>{r.k}</dt>
            <dd>
              {MONEY_FACTS.has(r.k) ? <Masked>{r.v}</Masked> : r.v}
              {r.k === '台幣約' && snap?.fx.source === 'fallback' && '＊'}
            </dd>
          </div>
        ))}
      </dl>
      {(canEdit || bills) && (
        <div className="mx-debt-acts">
          {canEdit && <TextButton className="is-primary" onClick={() => payFor(ctx, l, now)}>記一筆還款</TextButton>}
          {bills && <TextButton onClick={() => open({ kind: 'cardTransactions', liabilityId: l.id })}>刷卡明細</TextButton>}
          {canAck && (
            <TextButton aria-disabled={busy || undefined} aria-busy={busy || undefined} onClick={() => void ack()}>
              {busy ? '處理中…' : '忽略本期'}
            </TextButton>
          )}
          {canEdit && <TextButton onClick={() => open({ kind: 'liability', row: l })}>編輯</TextButton>}
          {canEdit && <TextButton className="is-danger" onClick={() => removeLiability(ctx, l)}>刪除</TextButton>}
        </div>
      )}
      {canAck && <p className="hint">「忽略本期」只是不再提醒：不扣現金、不改餘額，下期到期仍會提示。</p>}
    </div>
  );
}
