import { api } from '../api';
import type { MoreItem } from '../components/wb/MoreMenu';
import type { Ledger } from '../hooks/useLedger';
import type { CashRow, FxTransfer, FxTransfersResponse } from '../types';
import type { PageProps } from './types';

/**
 * 設計稿沒畫、但既有功能需要的入口。桌機收在 hero 的「⋯」，手機收在 hero 右上
 * 的「⋯」—— 同一份清單，兩邊不會各自漏掉一項。
 */

type Ctx = Pick<PageProps, 'snap' | 'canEdit' | 'canBroker' | 'canRemoteSync' | 'open' | 'ask' | 'apply' | 'handleConflict'>;

/** 同步庫存：本機直連、遠端請本機代查；那台電腦沒開機時不能按 */
export function syncItem(ctx: Ctx): MoreItem | null {
  if (!ctx.canBroker && !ctx.canRemoteSync) return null;
  const remote = !ctx.canBroker;
  return {
    key: 'sync',
    label: remote ? '請本機同步庫存' : '同步庫存',
    disabled: remote && ctx.snap?.freshness?.agent === 'offline',
    onSelect: () => ctx.open({ kind: 'sync' }),
  };
}

export function holdingsMenu(ctx: Ctx, extra: MoreItem[] = []): MoreItem[] {
  return [
    ...(ctx.canEdit ? [{ key: 'add', label: '新增持股', onSelect: () => ctx.open({ kind: 'stock', row: null }) }] : []),
    ...extra,
  ];
}

export function deleteAccount(ctx: Ctx, account: CashRow): void {
  ctx.ask('刪除帳戶', `確定要刪除「${account.institution}」嗎？此動作無法復原。`, async () => {
    try {
      ctx.apply(await api.deleteCash(account.id, ctx.snap?.version));
    } catch (e) {
      if (await ctx.handleConflict(e)) return;
      throw e;
    }
  });
}

export function accountsMenu(ctx: Ctx, account: CashRow | null): MoreItem[] {
  if (!ctx.canEdit) return [];
  return [
    { key: 'add', label: '新增帳戶', onSelect: () => ctx.open({ kind: 'cash', row: null }) },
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
