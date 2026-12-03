import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { designData } from '../../../../e2e/fixtures/design-data';
import { api } from '../../../api';
import type { Snapshot, TdccStatus } from '../../../types';
import {
  featuredTodo,
  resetTdccStatusForTests,
  STALE_SYNC_DAYS,
  todoCount,
  todoItems,
  useTodos,
  type TodoInput,
} from '../todos';

const NOW = new Date('2026-09-22T12:00:00+08:00');
const snap = designData.snapshot;
const LEDGERS = { rewards: designData.dividendRewards, incomes: designData.incomes };

const input = (over: Partial<TodoInput> = {}): TodoInput => ({
  snap,
  ledgers: LEDGERS,
  now: NOW,
  canEdit: true,
  canBroker: true,
  tdcc: null,
  ...over,
});

const titles = (over: Partial<TodoInput> = {}) => todoItems(input(over)).map((i) => i.title);

const tdcc = (status: TdccStatus['status'], over: Partial<TdccStatus> = {}): TdccStatus => ({
  status,
  configured: true,
  hasSession: status === 'healthy',
  secretStoreAvailable: true,
  cryptoAvailable: true,
  awaitingOtp: status === 'awaiting_otp',
  otpChannel: null,
  otpExpiresAt: null,
  otpResendAvailableAt: null,
  lastSyncAt: null,
  lastErrorCode: null,
  lastError: null,
  lastErrorAt: null,
  ...over,
});

afterEach(() => {
  resetTdccStatusForTests();
  vi.restoreAllMocks();
});

describe('todoItems', () => {
  it('設計稿資料：快到期的卡費、兩筆待領股利、5 天後的薪資、配置偏離；沒有急件', () => {
    const items = todoItems(input());
    expect(items.map((i) => [i.kind, i.title, i.urgent])).toEqual([
      ['liability', '信用卡 繳款', false],
      ['reward', '2330 股利', false],
      ['reward', '2412 股利', false],
      ['income', '薪資', false],
      ['drift', '目標配置偏離', false],
    ]);
    expect(featuredTodo(items)).toBeNull();
    expect(todoCount(items)).toBe(5);
  });

  it('同步出問題的排最前面；最急而且有動作的是帶底色那一項', () => {
    const conn = snap.connection;
    const s: Snapshot = {
      ...snap,
      connection: {
        ...conn,
        activeProvider: null,
        message: '登入逾時',
        providers: { ...conn.providers, fubon: { ...conn.providers.fubon, sdk_installed: true, logged_in: false } },
      },
    };
    const items = todoItems(input({ snap: s, tdcc: tdcc('needs_action', { lastError: '密碼錯誤' }) }));
    expect(items.slice(0, 2).map((i) => [i.title, i.sub, i.actionLabel])).toEqual([
      ['券商行情未登入', '登入逾時 · 以成本價估算市值', '前往登入'],
      ['集保 e 存摺需要重新登入', '密碼錯誤', '重新登入'],
    ]);
    expect(featuredTodo(items)?.key).toBe('broker');
    expect(items[1]!.target).toEqual({ open: { kind: 'settings', view: 'tdcc' } });
    // 雲端（不能直接操作券商）不講券商登入：那台電腦的事這裡處理不了
    expect(titles({ snap: s, canBroker: false })).not.toContain('券商行情未登入');
  });

  it('集保：等驗證碼講寄到哪、暫時不能用、正常的不列', () => {
    expect(todoItems(input({ tdcc: tdcc('awaiting_otp', { otpChannel: 'sms' }) }))[0]).toMatchObject({
      title: '集保 e 存摺等待驗證碼',
      sub: '驗證碼已寄到手機簡訊',
      actionLabel: '輸入驗證碼',
    });
    expect(titles({ tdcc: tdcc('broken') })[0]).toBe('集保 e 存摺暫時無法使用');
    expect(titles({ tdcc: tdcc('healthy') })).not.toContain('集保 e 存摺需要重新登入');
  });

  it(`綁了來源的帳戶 ${STALE_SYNC_DAYS} 天以上沒同步：一個來源一項，按了開同步帳戶`, () => {
    const day = 86_400;
    const at = NOW.getTime() / 1000;
    const [a, b] = snap.cash;
    const s: Snapshot = {
      ...snap,
      cashLinks: {
        [a!.id]: { source: 'cathay', key: 'x', label: '國泰活存', state: 'active', lastSyncedAt: at - 9 * day, lastAppliedAmount: 0 },
        [b!.id]: { source: 'cathay', key: 'y', label: '國泰外幣', state: 'active', lastSyncedAt: at - 8 * day, lastAppliedAmount: 0 },
        other: { source: 'esun', key: 'z', label: '玉山', state: 'active', lastSyncedAt: at - 2 * day, lastAppliedAmount: 0 },
      },
    };
    const stale = todoItems(input({ snap: s })).filter((i) => i.kind === 'cashStale');
    expect(stale.map((i) => [i.title, i.sub])).toEqual([['國泰世華 餘額 9 天沒同步', `${a!.institution}、${b!.institution}`]]);
    expect(stale[0]!.target).toEqual({ open: { kind: 'cashSync' } });
    // 唯讀不能同步，就不叫人去同步
    expect(todoItems(input({ snap: s, canEdit: false })).some((i) => i.kind === 'cashStale')).toBe(false);
  });

  it('本期未繳是急件：按鈕開記一筆還款並帶好金額', () => {
    const s: Snapshot = {
      ...snap,
      liabilities: snap.liabilities.map((l, i) => (i === 0 ? { ...l, due: { ...l.due, pending: true } } : l)),
    };
    const items = todoItems(input({ snap: s }));
    expect(featuredTodo(items)).toMatchObject({ title: '信用卡 待繳', actionLabel: '記一筆還款' });
    expect(featuredTodo(items)!.target).toEqual({
      open: { kind: 'repayment', preset: { liabilityId: snap.liabilities[0]!.id, amount: 28_457 } },
    });
  });

  it('固定收入：還遠的不列；入帳日過了還沒確認是急件，按鈕開確認收到', () => {
    expect(titles({ now: new Date('2026-09-10T12:00:00+08:00') })).not.toContain('薪資');
    const late = todoItems(input({ now: new Date('2026-10-08T12:00:00+08:00') })).find((i) => i.kind === 'income')!;
    expect(late).toMatchObject({ title: '薪資 待確認入帳', urgent: true, actionLabel: '確認收到' });
    expect(late.target).toMatchObject({ open: { kind: 'incomeReceive', period: '2026-10' } });
  });

  it('帳還沒讀到：佔位排最後、不算進數字', () => {
    const items = todoItems(input({ ledgers: { rewards: null, incomes: null, failed: { incomes: true } } }));
    expect(items.slice(-2).map((i) => [i.kind, i.title, i.sub])).toEqual([
      ['placeholder', '待領股息', '讀取中…'],
      ['placeholder', '固定收入', '讀取失敗'],
    ]);
    expect(todoCount(items)).toBe(items.length - 2);
  });

  it('沒有目標或沒有偏離：不列配置', () => {
    expect(titles({ snap: { ...snap, rebalance: { ...snap.rebalance, enabled: false } } })).not.toContain('目標配置偏離');
    expect(titles({ snap: { ...snap, rebalance: { ...snap.rebalance, balanced: true } } })).not.toContain('目標配置偏離');
    expect(todoItems(input({ snap: null }))).toEqual([]);
  });
});

describe('useTodos（集保狀態）', () => {
  const linked: Snapshot = {
    ...snap,
    cashLinks: {
      [snap.cash[0]!.id]: { source: 'tdcc', key: 'k', label: '集保', state: 'active', lastSyncedAt: null, lastAppliedAmount: 0 },
    },
  };

  it('有綁集保才問一次，兩個呼叫端共用同一份答案', async () => {
    const spy = vi.spyOn(api, 'tdccStatus').mockResolvedValue(tdcc('needs_action'));
    const args = { snap: linked, ledgers: LEDGERS, now: NOW, canEdit: true, canBroker: true };
    const a = renderHook(() => useTodos(args));
    const b = renderHook(() => useTodos(args));
    await waitFor(() => expect(a.result.current[0]?.kind).toBe('tdcc'));
    expect(b.result.current[0]?.kind).toBe('tdcc');
    expect(spy).toHaveBeenCalledTimes(1);
    act(() => a.unmount());
    b.unmount();
  });

  it('沒綁集保、或雲端：不問', () => {
    const spy = vi.spyOn(api, 'tdccStatus').mockResolvedValue(tdcc('needs_action'));
    renderHook(() => useTodos({ snap, ledgers: LEDGERS, now: NOW, canEdit: true, canBroker: true }));
    renderHook(() => useTodos({ snap: linked, ledgers: LEDGERS, now: NOW, canEdit: true, canBroker: false }));
    expect(spy).not.toHaveBeenCalled();
  });
});
