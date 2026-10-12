import { describe, expect, it, vi } from 'vitest';
import { designData } from '../../../e2e/fixtures/design-data';
import type { Snapshot } from '../../types';
import { accountsMenu } from '../pageActions';

const snap: Snapshot = { ...structuredClone(designData.snapshot), cashLinks: {} };
const account = snap.cash[0]!;

const ctx = (over: Record<string, unknown> = {}) =>
  ({
    snap,
    canEdit: true,
    canBroker: true,
    canRemoteSync: false,
    open: vi.fn(),
    ask: vi.fn(),
    apply: vi.fn(),
    handleConflict: vi.fn(),
    ...over,
  }) as unknown as Parameters<typeof accountsMenu>[0];

describe('accountsMenu（帳戶的 ⋯）', () => {
  it('桌機：編輯帳戶與同步帳戶在外面的鈕，選單不重複放', () => {
    expect(accountsMenu(ctx(), account).map((i) => i.label)).toEqual(['新增帳戶', '換匯／轉帳', '刪除這個帳戶']);
  });

  it('手機（withSync）：外面沒有同步鈕，放進選單', () => {
    const c = ctx();
    const items = accountsMenu(c, account, { withSync: true });
    expect(items.map((i) => i.label)).toEqual(['新增帳戶', '同步帳戶', '換匯／轉帳', '刪除這個帳戶']);
    items[1]!.onSelect();
    expect(c.open).toHaveBeenCalledWith({ kind: 'cashSync' });
    // 瀏覽器版（沒有 cashLinks）一樣不出現
    expect(accountsMenu(ctx({ snap: { ...snap, cashLinks: undefined } }), account, { withSync: true }).map((i) => i.key)).not.toContain('cashSync');
  });

  it('唯讀：沒有選單', () => {
    expect(accountsMenu(ctx({ canEdit: false }), account)).toEqual([]);
  });

  it('新遠端服務：即使沒有本機 cashLinks，手機仍有同步帳戶入口', () => {
    const c = ctx({ canBroker: false, snap: { ...snap, cashLinks: undefined,
      capabilities: { brokerActions: false, edit: true, remoteSync: true, remoteSyncTools: true } } });
    const item = accountsMenu(c, account, { withSync: true }).find((i) => i.key === 'cashSync');
    expect(item).toBeDefined();
    item!.onSelect();
    expect(c.open).toHaveBeenCalledWith({ kind: 'cashSync' });
  });
});
