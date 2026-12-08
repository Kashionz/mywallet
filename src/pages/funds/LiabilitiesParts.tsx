import { api } from '../../api';
import type { MoreItem } from '../../components/wb/MoreMenu';
import { ccyAmount, twdMoney, timeAgo } from '../../format';
import type { Ledger } from '../../hooks/useLedger';
import {
  KIND_LABEL,
  ackPayload,
  bankUnpostedLabel,
  nextDueText,
  kindTone,
  payPreset,
  presetFor,
  repaymentAmount,
  repaymentInterest,
} from '../../selectors/liabilities';
import type { Liability, LiabilityKind, Repayment, RepaymentsResponse } from '../../types';
import { canCashSync } from '../pageActions';
import type { PageProps } from '../types';
import { fillStyle } from '../../components/wb/barFill';

/**
 * 資金 › 負債：桌機與手機共用的零件與動作。
 *
 * **這裡的任何東西都不套 `--up` / `--down`** —— 那是漲跌慣例，負債是中性資訊。
 * 按鈕的字用「記一筆還款」不用「繳款」：這是記帳，不會對任何機構送出指令。
 */

export interface LiabilityScreenProps extends PageProps {
  repayments: Ledger<RepaymentsResponse>;
  /** 刪了還款紀錄之後重拉 snapshot（待繳狀態是拿還款紀錄算的） */
  reloadSnapshot: () => Promise<void>;
  onError: (message: string) => void;
  notify?: (text: string) => void;
}

type Ctx = Pick<
  LiabilityScreenProps,
  'snap' | 'canEdit' | 'canBroker' | 'open' | 'ask' | 'apply' | 'handleConflict' | 'repayments' | 'reloadSnapshot' | 'onError' | 'notify'
>;

/* ---------- 動作 ---------- */

/** 記一筆還款，帶好這筆負債與這期應繳 */
export function payFor(ctx: Pick<Ctx, 'open'>, l: Liability, now: Date): void {
  ctx.open({ kind: 'repayment', preset: presetFor(l, now) });
}

/**
 * 忽略本期：只把 `dueAckDate` 寫成本期繳款日。不扣現金、不改餘額；下一期到了
 * 還是會提醒。送出的是**整筆**負債（見 `ackPayload`）。
 */
export async function ackDue(ctx: Ctx, l: Liability): Promise<void> {
  const payload = ackPayload(l);
  if (!payload) return;
  try {
    ctx.apply(await api.updateLiability(l.id, payload, ctx.snap?.version));
    ctx.notify?.(`已忽略「${l.institution}」這期的提醒；下一期到期仍會提示。`);
  } catch (e) {
    if (await ctx.handleConflict(e)) return;
    ctx.onError(e instanceof Error ? e.message : '忽略本期失敗');
  }
}

export function removeLiability(ctx: Ctx, l: Liability): void {
  ctx.ask('刪除負債', `「${l.institution}」會從負債清單移除。\n\n既有的還款紀錄會保留，不會跟著刪。`, async () => {
    try {
      ctx.apply(await api.deleteLiability(l.id, ctx.snap?.version));
    } catch (e) {
      if (await ctx.handleConflict(e)) return;
      throw e;
    }
  });
}

/** 刪還款紀錄：跟交易、換匯一樣**不還原**現金與負債餘額，確認框要講出來 */
export function removeRepayment(ctx: Ctx, r: Repayment): void {
  ctx.ask(
    '刪除還款紀錄',
    `確定刪除 ${r.date}「${r.liabilityName || '還款'} ${repaymentAmount(r)}」？\n\n只刪這筆紀錄，不還原現金與負債：扣掉的現金不會加回帳戶，負債餘額也不會變回去。要修正餘額請到帳戶或負債直接調整。`,
    async () => {
      try {
        await api.deleteRepayment(r.id);
        ctx.repayments.setNotice('已刪除還款紀錄（現金與負債餘額未還原）。');
        await ctx.repayments.reload();
        // 待繳狀態是拿還款紀錄算的：刪掉這期那筆，這期就又變成未繳
        await ctx.reloadSnapshot();
      } catch (e) {
        if (await ctx.handleConflict(e)) return;
        throw e;
      }
    },
  );
}

/**
 * 手機負債頁 hero 右上的「⋯」。桌機的「新增還款」「同步負債」「新增債務」都是外面的鈕，
 * 手機沒有，所以全放進來，新增還款排第一。
 */
export function liabilitiesMenu(
  ctx: Pick<Ctx, 'snap' | 'canEdit' | 'canBroker' | 'open'>,
  now: Date,
  opts: { withPay: boolean; withSync?: boolean },
): MoreItem[] {
  if (!ctx.canEdit) return [];
  const rows = ctx.snap?.liabilities ?? [];
  const items: MoreItem[] = [];
  if (opts.withPay) {
    items.push({
      key: 'pay',
      label: '新增還款',
      disabled: rows.length === 0,
      onSelect: () => ctx.open({ kind: 'repayment', preset: payPreset(rows, now) }),
    });
  }
  if (opts.withSync && canCashSync(ctx)) {
    items.push({ key: 'sync', label: '同步負債', onSelect: () => ctx.open({ kind: 'cashSync', target: 'liabilities' }) });
  }
  items.push({ key: 'add', label: '新增債務', onSelect: () => ctx.open({ kind: 'liability', row: null }) });
  return items;
}

/* ---------- 零件 ---------- */

export function KindBadge({ kind }: { kind: LiabilityKind }) {
  return (
    <span className={`wb-badge ${kindTone(kind)} lb-kind`}>
      {KIND_LABEL[kind]}
    </span>
  );
}

/**
 * 還款紀錄來源帳戶後面的淡色附註：「 · 含利息 18 · 備註」。利息金額走等寬字；
 * 兩樣都沒有就不畫。
 */
export function RepaymentExtras({ r }: { r: Pick<Repayment, 'interest' | 'note' | 'currency'> }) {
  const interest = repaymentInterest(r);
  if (!interest && !r.note) return null;
  return (
    <span className="lb-extras">
      {interest && (
        <>
          {' · 含利息 '}
          <span className="num">{interest}</span>
        </>
      )}
      {r.note && ` · ${r.note}`}
    </span>
  );
}

/** 細進度條：填色是次色（不是漲跌色） */
export function ProgressBar({ ratio, label }: { ratio: number; label: string }) {
  return (
    <span
      className="lb-bar"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(ratio * 100)}
    >
      <span className="fill fx-fill" style={fillStyle(ratio * 100)} />
    </span>
  );
}

interface DetailProps {
  l: Liability;
  ctx: Ctx;
  now: Date;
  /** 手機：兩欄、按鈕換行 */
  compact?: boolean;
}

/**
 * 點一列展開的明細：設計稿沒畫、但舊負債頁有的欄位（年利率、剩餘期數、扣款帳戶、
 * 備註、台幣值、待繳狀態）與動作（記一筆還款、忽略本期、編輯、刪除）。
 */
export function LiabilityDetail({ l, ctx, now, compact = false }: DetailProps) {
  const cash = ctx.snap?.cash.find((c) => c.id === l.cashId);
  const foreign = l.currency !== 'TWD';
  const canAck = Boolean(ackPayload(l));
  // 這筆負債綁了銀行帳單來源（玉山信用卡）：餘額由「同步負債」帶入，寫出來免得手改後又被蓋掉
  const link = ctx.snap?.liabilityLinks?.[l.id];
  const rows: { k: string; v: string; num?: boolean; wide?: boolean }[] = [
    ...(link ? [{ k: '同步自', v: `${link.label}${link.lastSyncedAt ? ` · ${timeAgo(link.lastSyncedAt)}` : ''}`, wide: true }] : []),
    // 下期未入帳：銀行回報的（或未入帳明細加總的估計）；沒有數字就不列，不寫 0
    ...(bankUnpostedLabel(l) ? [{ k: '下期未入帳', v: bankUnpostedLabel(l) as string, num: true, wide: true }] : []),
    // 年利率、月付、剩餘期數是貸款的欄位：信用卡記的是本期應繳，列出來只會是一排「—」
    ...(l.kind === 'card'
      ? []
      : [
          { k: '年利率', v: l.rate > 0 ? `${l.rate}%` : '—', num: true },
          { k: '月付', v: l.monthlyPayment > 0 ? ccyAmount(l.monthlyPayment, l.currency) : '—', num: true },
          { k: '剩餘期數', v: l.termMonths > 0 ? `${l.termMonths} 期` : '—', num: true },
        ]),
    { k: '繳款日', v: l.dueDay > 0 ? `每月 ${l.dueDay} 日` : '不追蹤', num: l.dueDay > 0 },
    { k: '扣款帳戶', v: l.cashId ? (cash?.institution ?? l.cashId) : '每次自己選' },
    ...(foreign ? [{ k: '台幣約', v: twdMoney(l.twdValue), num: true }] : []),
    // 信用卡的應繳在表格「應繳」欄；明細只留下期未入帳
    ...(l.kind === 'card' ? [] : [{ k: '下期', v: nextDueText(l, now), num: true, wide: true }]),
    { k: '備註', v: l.note || '—', wide: true },
  ];

  return (
    <div className={`lb-detail${compact ? ' compact' : ''}`}>
      <dl className="lb-kv">
        {rows.map((r) => (
          <div key={r.k} className={r.wide ? 'wide' : undefined}>
            <dt>{r.k}</dt>
            <dd className={r.num ? 'num' : undefined}>{r.v}</dd>
          </div>
        ))}
      </dl>
      {(ctx.canEdit || link || ctx.snap?.capabilities?.remoteSyncTools) && (
        <div className="lb-actions">
          {ctx.canEdit && (
            <button type="button" className="pill sm primary" onClick={() => payFor(ctx, l, now)}>
              記一筆還款
            </button>
          )}
          {/* 綁了銀行帳單的卡片：看最近一次查詢存下的刷卡明細（唯讀，不用 canEdit） */}
          {(link || ctx.snap?.capabilities?.remoteSyncTools) && l.kind === 'card' && (
            <button type="button" className="pill sm" onClick={() => ctx.open({ kind: 'cardTransactions', liabilityId: l.id })}>
              刷卡明細
            </button>
          )}
          {ctx.canEdit && canAck && (
            <button
              type="button"
              className="pill sm"
              title="本期不再提醒；不扣現金、不改負債餘額。下期到期仍會提示。"
              onClick={() => void ackDue(ctx, l)}
            >
              忽略本期
            </button>
          )}
          {ctx.canEdit && (
            <>
              <button type="button" className="pill sm" onClick={() => ctx.open({ kind: 'liability', row: l })}>
                編輯
              </button>
              <button type="button" className="pill sm danger" onClick={() => removeLiability(ctx, l)}>
                刪除
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
