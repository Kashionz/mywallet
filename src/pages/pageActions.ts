import { api } from '../api';
import type { MoreItem } from '../components/wb/MoreMenu';
import type { Ledger } from '../hooks/useLedger';
import type { CashRow, FxTransfer, FxTransfersResponse } from '../types';
import type { PageProps, Pending } from './types';

/**
 * 設計稿沒畫、但既有功能需要的入口。桌機收在 hero 的「⋯」，手機收在 hero 右上
 * 的「⋯」—— 同一份清單，兩邊不會各自漏掉一項。
 */

type Ctx = Pick<PageProps, 'snap' | 'canEdit' | 'canBroker' | 'canRemoteSync' | 'open' | 'ask' | 'apply' | 'handleConflict'>;

/**
 * 用 `open` 開確認框，回傳 `PageProps['ask']` 的形狀（多一個選填的確認鈕文字，
 * 省略 =「確定刪除」）。App 的 `ask`、ModalHost 裡的明細視窗（手上只有 `open`）、
 * 收支的略過／停用都走這一個。
 *
 * `back`：從手機明細開的確認框記住那張明細，按「取消」回到明細而不是整個關掉。
 */
export const askVia =
  (open: PageProps['open'], back?: Pending) =>
  (title: string, body: string, run: () => Promise<void>, confirmLabel?: string): void =>
    open({ kind: 'confirm', title, body, run, confirmLabel, back });

/**
 * 同步庫存的入口能不能用：本機直連券商；遠端（憑證不在這裡）只能「請」那台電腦
 * 去查，那台沒開機時送出去也沒人領，所以不能按。兩者都不行 = null（不顯示入口）。
 * 桌機持股 hero 的按鈕與各處 ⋯ 的「同步庫存」共用這一份判斷。
 */
export function syncState(
  ctx: Pick<Ctx, 'snap' | 'canBroker' | 'canRemoteSync'>,
): { remote: boolean; disabled: boolean } | null {
  if (!ctx.canBroker && !ctx.canRemoteSync) return null;
  const remote = !ctx.canBroker;
  return { remote, disabled: remote && ctx.snap?.freshness?.agent === 'offline' };
}

/** 同步庫存（⋯ 選單的那一項） */
export function syncItem(ctx: Ctx): MoreItem | null {
  const state = syncState(ctx);
  if (!state) return null;
  return {
    key: 'sync',
    label: state.remote ? '請 Windows 同步庫存' : '同步庫存',
    disabled: state.disabled,
    onSelect: () => ctx.open({ kind: 'sync' }),
  };
}

/** 集保庫存對帳（⋯ 選單那一項）。跟現金同步同一個條件：本機後端、有券商能力 */
export function tdccReconcileItem(ctx: Pick<Ctx, 'snap' | 'canBroker' | 'canEdit' | 'open'>): MoreItem | null {
  if (!canCashSync(ctx)) return null;
  return { key: 'tdccReconcile', label: '集保庫存對帳', onSelect: () => ctx.open({ kind: 'tdccReconcile' }) };
}

/**
 * 持股的「⋯」。「新增持股」在桌機持股頁是 hero 的鈕，那裡傳 `withAdd: false`
 * 不重複放；手機與總覽沒有那顆鈕，留在選單裡。
 */
export function holdingsMenu(ctx: Ctx, extra: MoreItem[] = [], opts: { withAdd?: boolean } = {}): MoreItem[] {
  const reconcile = tdccReconcileItem(ctx);
  const withAdd = opts.withAdd ?? true;
  return [
    ...(withAdd && ctx.canEdit
      ? [{ key: 'add', label: '新增持股', onSelect: () => ctx.open({ kind: 'stock', row: null }) }]
      : []),
    ...extra,
    ...(reconcile ? [reconcile] : []),
  ];
}

export function deleteAccount(ctx: Ctx, account: CashRow): void {
  ctx.ask('刪除帳戶', `「${account.institution}」會從帳戶清單移除。\n\n刪除後無法復原。`, async () => {
    try {
      ctx.apply(await api.deleteCash(account.id, ctx.snap?.version));
    } catch (e) {
      if (await ctx.handleConflict(e)) return;
      throw e;
    }
  });
}

/**
 * 「同步帳戶」（從券商／銀行抓現金餘額）能不能用：來源憑證只在本機，所以跟券商
 * 同步一樣看 canBroker；雲端 snapshot 沒有 `cashLinks`，遠端也沒有指令佇列的
 * 對應 kind，所以瀏覽器版整個不顯示。
 */
export function canCashSync(ctx: Pick<Ctx, 'snap' | 'canBroker' | 'canEdit'>): boolean {
  return ctx.canEdit && ((ctx.canBroker && ctx.snap?.cashLinks !== undefined) || ctx.snap?.capabilities?.remoteSyncTools === true);
}

/**
 * 帳戶的「⋯」。編輯帳戶在外面（桌機 hero 的鈕、手機明細卡的連結），不重複放。
 * 「同步帳戶」桌機是 hero 的鈕；手機沒有，所以 `withSync` 時放進選單。
 */
export function accountsMenu(ctx: Ctx, account: CashRow | null, opts: { withSync?: boolean } = {}): MoreItem[] {
  if (!ctx.canEdit) return [];
  return [
    { key: 'add', label: '新增帳戶', onSelect: () => ctx.open({ kind: 'cash', row: null }) },
    ...(opts.withSync && canCashSync(ctx)
      ? [{ key: 'cashSync', label: '同步帳戶', onSelect: () => ctx.open({ kind: 'cashSync' }) }]
      : []),
    { key: 'fx', label: '換匯／轉帳', onSelect: () => ctx.open({ kind: 'fx' }) },
    ...(account
      ? [{ key: 'del', label: '刪除這個帳戶', danger: true, onSelect: () => deleteAccount(ctx, account) }]
      : []),
  ];
}

/** 刪換匯／轉帳紀錄：跟其他流水帳一樣，不還原現金 */
export function deleteTransfer(
  ctx: Ctx,
  fx: Ledger<FxTransfersResponse>,
  f: FxTransfer,
): void {
  ctx.ask(
    '刪除紀錄',
    `確定刪除 ${f.date}「${f.fromInstitution} → ${f.toInstitution}」？\n\n現金餘額不會跟著還原。`,
    async () => {
      await api.deleteFx(f.id);
      fx.setNotice('已刪除紀錄（現金餘額未還原）。');
      await fx.reload();
    },
  );
}
