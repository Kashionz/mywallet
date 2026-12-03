/**
 * 總覽的「待辦」：一份清單講完「現在有什麼要處理」，桌機右欄與手機首頁共用，
 * 側欄「總覽」旁的數字也是它。
 *
 * 來源（都是既有資料，這裡只挑、排、寫成一句話，不重算金額）：
 * - **同步出問題**：券商行情沒有登入（本機有裝 SDK、卻沒有任何一家連上）；
 *   集保 e 存摺需要重新登入／等驗證碼／暫時不能用（`/api/tdcc/status`）；
 *   綁了銀行／交割戶的現金帳戶超過 {@link STALE_SYNC_DAYS} 天沒同步。
 * - **即將發生**（`selectors/upcoming`，跟原本的側欄同一份規則）：本期未繳或快到期
 *   的負債、待領股利、{@link INCOME_SOON_DAYS} 天內（或入帳日過了還沒確認）的固定收入。
 * - **配置偏離**：超出容許帶（`driftWarn`，跟投資 › 配置同一條規則）。
 *
 * 每一項都帶著「點下去去哪」（開哪個表單、跳哪一頁）—— 只是開表單，不會自動扣款或入帳。
 * 最急、而且有動作的那一項（`featured`）在畫面上帶底色與按鈕。
 */

import { useEffect } from 'react';
import { api } from '../../api';
import type { Pending } from '../../modalTypes';
import type { View } from '../../nav';
import { currentLabels, driftWarn, headlineRow, ppText, targetPctText } from '../../selectors/rebalance';
import { upcomingItems, type UpcomingItem, type UpcomingLedgers } from '../../selectors/upcoming';
import { createStore } from '../../state/createStore';
import type { CashSource, Snapshot, TdccStatus } from '../../types';

/** 綁定來源的現金帳戶幾天沒同步就提醒（現金同步是手動的，太短會天天叫） */
export const STALE_SYNC_DAYS = 7;
/** 還沒到的固定收入，幾天內才列進來（再遠的沒有事要做） */
export const INCOME_SOON_DAYS = 14;
/** 桌機右欄先列幾項，其餘按「顯示全部」展開 */
export const TODO_VISIBLE = 5;

export type TodoKind = 'broker' | 'tdcc' | 'cashStale' | 'liability' | 'income' | 'reward' | 'drift' | 'placeholder';
export type TodoIcon = 'sync' | 'card' | 'coin' | 'target' | 'income' | 'wait';

/** 點下去做什麼：開一個 modal，或跳到某一頁 */
export type TodoTarget = { open: Pending } | { goto: View };

export interface TodoItem {
  key: string;
  kind: TodoKind;
  icon: TodoIcon;
  title: string;
  sub: string;
  /** 金額（畫面上跟著隱藏總資產遮罩）；null = 沒有可講的金額 */
  amount?: { value: number | null; currency: string };
  /** 不是金額的數字（偏離「+3.6pp」） */
  value?: string;
  /** 現在就該處理（同步失敗、本期未繳、入帳日已過、發放日已到） */
  urgent: boolean;
  /** 帶底色那一項的按鈕字 */
  actionLabel?: string;
  /** 滑過列的說明，也是螢幕報讀器聽到的「按下去會怎樣」 */
  hint?: string;
  target?: TodoTarget;
}

export interface TodoInput {
  snap: Snapshot | null;
  ledgers: UpcomingLedgers;
  now: Date;
  canEdit: boolean;
  canBroker: boolean;
  /** 集保狀態；沒綁集保、雲端、還沒問到 → null */
  tdcc: TdccStatus | null;
}

const SOURCE_NAME: Record<CashSource, string> = {
  sinopac: '永豐',
  fubon: '富邦',
  tdcc: '集保',
  esun: '玉山',
  cathay: '國泰世華',
};

const settings = (view: 'connection' | 'tdcc'): TodoTarget => ({ open: { kind: 'settings', view } });

/** 本機有裝券商 SDK、卻沒有任何一家連上行情（跟頁首的「未連線」同一條件） */
function brokerTodo({ snap, canBroker }: TodoInput): TodoItem | null {
  const conn = snap?.connection;
  if (!canBroker || !snap || snap.freshness || conn?.activeProvider) return null;
  const anySdk = Boolean(conn?.providers?.fubon?.sdk_installed || conn?.providers?.sinopac?.sdk_installed);
  if (!anySdk) return null;
  return {
    key: 'broker',
    kind: 'broker',
    icon: 'sync',
    title: '券商行情未登入',
    sub: conn?.message ? `${conn.message} · 以成本價估算市值` : '以成本價估算市值',
    urgent: true,
    actionLabel: '前往登入',
    hint: '開啟券商連線設定',
    target: settings('connection'),
  };
}

function tdccTodo({ tdcc }: TodoInput): TodoItem | null {
  if (!tdcc) return null;
  const base = { key: 'tdcc', kind: 'tdcc' as const, icon: 'sync' as const, urgent: true, target: settings('tdcc') };
  switch (tdcc.status) {
    case 'needs_action':
      return {
        ...base,
        title: '集保 e 存摺需要重新登入',
        sub: tdcc.lastError || '登入失效，餘額與庫存停止更新',
        actionLabel: '重新登入',
        hint: '開啟集保 e 存摺設定重新登入',
      };
    case 'awaiting_otp':
      return {
        ...base,
        title: '集保 e 存摺等待驗證碼',
        sub: tdcc.otpChannel === 'sms' ? '驗證碼已寄到手機簡訊' : tdcc.otpChannel === 'email' ? '驗證碼已寄到電子郵件' : '輸入驗證碼完成登入',
        actionLabel: '輸入驗證碼',
        hint: '開啟集保 e 存摺設定輸入驗證碼',
      };
    case 'broken':
      return {
        ...base,
        title: '集保 e 存摺暫時無法使用',
        sub: tdcc.lastError || '連線失敗，稍後再試',
        actionLabel: '查看',
        hint: '開啟集保 e 存摺設定',
      };
    default:
      return null;
  }
}

/** 綁了來源、但超過 {@link STALE_SYNC_DAYS} 天沒同步的現金帳戶，一個來源一項 */
function staleCashTodos({ snap, now, canEdit, canBroker }: TodoInput): TodoItem[] {
  if (!snap?.cashLinks || !canEdit || !canBroker) return [];
  const bySource = new Map<CashSource, { days: number; names: string[] }>();
  for (const [cashId, link] of Object.entries(snap.cashLinks)) {
    if (link.state !== 'active' || !link.lastSyncedAt) continue;
    const days = Math.floor((now.getTime() / 1000 - link.lastSyncedAt) / 86_400);
    if (days < STALE_SYNC_DAYS) continue;
    const name = snap.cash.find((c) => c.id === cashId)?.institution ?? link.label;
    const cur = bySource.get(link.source) ?? { days, names: [] };
    cur.days = Math.max(cur.days, days);
    if (!cur.names.includes(name)) cur.names.push(name);
    bySource.set(link.source, cur);
  }
  return [...bySource].map(([source, { days, names }]) => ({
    key: `stale-${source}`,
    kind: 'cashStale' as const,
    icon: 'sync' as const,
    title: `${SOURCE_NAME[source]} 餘額 ${days} 天沒同步`,
    sub: names.join('、'),
    urgent: false,
    actionLabel: '同步',
    hint: '開啟同步帳戶',
    target: { open: { kind: 'cashSync' } },
  }));
}

function upcomingTodo(i: UpcomingItem, { canEdit }: TodoInput): TodoItem | null {
  const amount = { value: i.amount, currency: i.currency };
  switch (i.kind) {
    case 'liability': {
      if (!i.liability) return null;
      const canPay = canEdit;
      return {
        key: i.key,
        kind: 'liability',
        icon: 'card',
        title: `${i.name}${i.pending ? ' 待繳' : ' 繳款'}`,
        sub: i.sub,
        amount,
        urgent: i.pending,
        actionLabel: canPay ? '記一筆還款' : '查看',
        hint: canPay ? '開啟記一筆還款（不會自動扣款）' : '前往負債',
        target: canPay
          ? { open: { kind: 'repayment', preset: { liabilityId: i.liability.id, amount: i.amount ?? 0 } } }
          : { goto: { group: 'funds', sub: 'liabilities' } },
      };
    }
    case 'income': {
      const overdue = i.warn;
      if (!overdue && (i.days === null || i.days > INCOME_SOON_DAYS)) return null;
      const canReceive = canEdit && overdue && i.rule && i.period;
      return {
        key: i.key,
        kind: 'income',
        icon: 'income',
        title: overdue ? `${i.name} 待確認入帳` : i.name,
        sub: i.sub,
        amount,
        urgent: overdue,
        actionLabel: canReceive ? '確認收到' : '查看',
        hint: canReceive ? '開啟確認收到' : '前往固定收支',
        target: canReceive
          ? { open: { kind: 'incomeReceive', rule: i.rule, period: i.period } }
          : { goto: { group: 'flow', sub: 'recurring' } },
      };
    }
    case 'reward': {
      if (!i.reward) return null;
      // 發放日到了（或過了）就是該去登記入帳的時候；沒寫日期的只是「待領」
      const due = i.days !== null && i.days <= 0;
      return {
        key: i.key,
        kind: 'reward',
        icon: 'coin',
        title: i.name,
        sub: i.sub,
        amount,
        urgent: due,
        actionLabel: canEdit ? '登記入帳' : '查看',
        hint: canEdit ? '開啟登記股利入帳' : '前往股息',
        target: canEdit
          ? { open: { kind: 'dividendClaim', rewardId: i.reward.id } }
          : { goto: { group: 'invest', sub: 'dividends' } },
      };
    }
    case 'placeholder':
      return { key: i.key, kind: 'placeholder', icon: 'wait', title: i.name, sub: i.sub, urgent: false };
  }
}

function driftTodo({ snap }: TodoInput): TodoItem | null {
  const r = snap?.rebalance;
  if (!r?.enabled || !driftWarn(r)) return null;
  const row = headlineRow(r);
  if (!row) return null;
  const target = r.targets[row.key] ?? row.targetPct;
  return {
    key: 'drift',
    kind: 'drift',
    icon: 'target',
    title: '目標配置偏離',
    sub: `${row.label} ${currentLabels(r.rows)[row.key]} · 目標 ${targetPctText(target)}（±${r.band}pp）`,
    value: ppText(row.driftPct),
    urgent: false,
    actionLabel: '看配置',
    hint: '前往投資 › 配置',
    target: { goto: { group: 'invest', sub: 'allocation' } },
  };
}

/**
 * 整份待辦，依「要動手的在前」：
 * 現在就該處理的（同步失敗 → 即將發生裡要提醒的）→ 其餘即將發生 → 配置偏離 →
 * 很久沒同步的帳戶 → 還沒讀到的帳（佔位，一定在最後）。
 */
export function todoItems(input: TodoInput): TodoItem[] {
  if (!input.snap) return [];
  const upcoming = upcomingItems(input.snap, input.ledgers, input.now, Number.POSITIVE_INFINITY)
    .map((i) => upcomingTodo(i, input))
    .filter((i): i is TodoItem => i !== null);
  const placeholders = upcoming.filter((i) => i.kind === 'placeholder');
  const items = [
    brokerTodo(input),
    tdccTodo(input),
    ...upcoming.filter((i) => i.kind !== 'placeholder'),
    driftTodo(input),
    ...staleCashTodos(input),
  ].filter((i): i is TodoItem => i !== null);
  // 穩定排序：急的往前，其餘維持上面的順序
  const ordered = [...items.filter((i) => i.urgent), ...items.filter((i) => !i.urgent)];
  return [...ordered, ...placeholders];
}

/** 帶底色與按鈕的那一項：最急、而且點下去有事可做 */
export function featuredTodo(items: readonly TodoItem[]): TodoItem | null {
  return items.find((i) => i.urgent && i.target && i.actionLabel) ?? null;
}

/** 側欄「總覽」旁的數字：真正的待辦（不算讀取中的佔位） */
export function todoCount(items: readonly TodoItem[]): number {
  return items.filter((i) => i.kind !== 'placeholder').length;
}

/* ---------- 集保狀態（App 與總覽共用一份，只問一次） ---------- */

const tdccStore = createStore<TdccStatus | null>(null);
let tdccAsked: string | null = null;

/** 測試用 */
export function resetTdccStatusForTests(): void {
  tdccAsked = null;
  tdccStore.set(null);
}

/**
 * 集保 e 存摺的連線狀態。只在本機、而且有現金帳戶綁集保時才問；`key` 換了才重問
 * （呼叫端帶入集保最近同步時間 ＋ 5 分鐘一格的時間，重新登入後最慢 5 分鐘待辦就會消失）。
 * 問不到不是待辦（不知道 ≠ 壞掉），維持上一次的答案。
 */
export function useTdccStatus(enabled: boolean, key: string): TdccStatus | null {
  const status = tdccStore.use();
  useEffect(() => {
    if (!enabled || tdccAsked === key) return;
    tdccAsked = key;
    api
      .tdccStatus()
      .then((s) => tdccStore.set(s))
      .catch(() => undefined);
  }, [enabled, key]);
  return enabled ? status : null;
}

/** 有沒有現金帳戶綁集保，以及那幾筆最近一次同步的時間（當作重問的 key） */
export function tdccLinkKey(snap: Snapshot | null, now: Date): { enabled: boolean; key: string } {
  const links = Object.values(snap?.cashLinks ?? {}).filter((l) => l.source === 'tdcc');
  return {
    enabled: links.length > 0,
    key: `${links.map((l) => l.lastSyncedAt ?? 0).join(',')}|${Math.floor(now.getTime() / 300_000)}`,
  };
}

/**
 * 待辦清單（hook）：集保狀態要先問過，所以包成 hook。App 用它算側欄的數字，
 * 總覽桌機與手機用它畫清單 —— 同一份輸入，數字跟清單不會對不上。
 */
export function useTodos(input: Omit<TodoInput, 'tdcc'>): TodoItem[] {
  const { enabled, key } = tdccLinkKey(input.snap, input.now);
  const tdcc = useTdccStatus(enabled && input.canBroker, key);
  return todoItems({ ...input, tdcc });
}
