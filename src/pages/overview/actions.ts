import type { MoreItem } from '../../components/wb/MoreMenu';
import { upcomingItems, type UpcomingItem } from '../../selectors/upcoming';
import { holdingsMenu, syncItem } from '../pageActions';
import type { ScreenProps } from '../types';

/**
 * 總覽的「⋯」：設計稿沒畫、但舊總覽（摘要卡、配置圓環、目標配置面板）或其他頁
 * 有入口的動作。桌機放在 hero 右上，手機放在殼層 hero 的「⋯」—— 同一份清單。
 */

type Ctx = Pick<
  ScreenProps,
  'snap' | 'canEdit' | 'canBroker' | 'canRemoteSync' | 'open' | 'ask' | 'apply' | 'handleConflict' | 'ledgers' | 'goto'
>;

/** 要處理的負債（本期未繳或快到期；規則同「即將發生」） */
export function dueLiabilities(ctx: Pick<Ctx, 'snap' | 'ledgers'>, now: Date): UpcomingItem[] {
  return upcomingItems(
    ctx.snap,
    { rewards: ctx.ledgers.rewards.data, incomes: ctx.ledgers.incomes.data },
    now,
    Number.POSITIVE_INFINITY,
  ).filter((i) => i.kind === 'liability' && i.liability);
}

/** 開「記一筆還款」並帶好負債與金額 —— 只是開表單，不會自動扣款 */
export function openRepayment(ctx: Pick<Ctx, 'open'>, item: Pick<UpcomingItem, 'liability' | 'amount'>): void {
  if (!item.liability) return;
  ctx.open({ kind: 'repayment', preset: { liabilityId: item.liability.id, amount: item.amount ?? 0 } });
}

function repayItems(ctx: Ctx, now: Date): MoreItem[] {
  if (!ctx.canEdit) return [];
  return dueLiabilities(ctx, now).map((i) => ({
    key: `repay-${i.key}`,
    label: `記一筆還款 · ${i.name}`,
    onSelect: () => openRepayment(ctx, i),
  }));
}

function targetsItem(ctx: Ctx): MoreItem[] {
  if (!ctx.canEdit || !ctx.snap) return [];
  return [
    {
      key: 'targets',
      label: ctx.snap.rebalance.enabled ? '調整目標配置' : '設定目標配置',
      onSelect: () => ctx.open({ kind: 'targets' }),
    },
  ];
}

/**
 * 舊的「總覽 › 目標偏離」（現在併進「資產配置」）有再平衡試算（投入／提領多少錢會怎樣）。試算住在
 * 投資 › 目標配置，這裡只放一個去那裡的入口。只算不寫，唯讀時也可以用。
 */
function simItem(ctx: Ctx): MoreItem[] {
  if (!ctx.snap?.rebalance.enabled) return [];
  return [{ key: 'sim', label: '再平衡試算 → 目標配置', onSelect: () => ctx.goto({ group: 'invest', sub: 'targets' }) }];
}

export function overviewActions(ctx: Ctx & Pick<ScreenProps, 'sub'>, now: Date = new Date()): MoreItem[] {
  switch (ctx.sub) {
    case 'all':
    case 'today':
      return [...repayItems(ctx, now), ...targetsItem(ctx)];
    case 'holdings': {
      const sync = syncItem(ctx);
      return holdingsMenu(ctx, sync ? [sync] : []);
    }
    case 'allocation':
      return [...targetsItem(ctx), ...simItem(ctx)];
    default:
      return [];
  }
}
