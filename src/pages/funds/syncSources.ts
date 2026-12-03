/**
 * 帳戶與同步：每個同步來源（永豐／富邦交割戶、集保、玉山、國泰）現在的狀態。純函式。
 *
 * 只整理 snapshot 已經有的東西（`cashLinks`／`liabilityLinks` 的綁定與上次同步時間、
 * `connection.providers` 的券商登入）加上集保的 `GET /api/tdcc/status` —— 不另外打
 * 銀行或券商，也不改同步規則。真正的同步一律走既有的「同步帳戶」視窗。
 */

import type { CashLinkInfo, CashRow, CashSource, Liability, Snapshot, TdccStatus } from '../../types';

/** 畫面上的來源名稱（順序即清單順序） */
export const SOURCE_LABELS: Record<CashSource, string> = {
  sinopac: '永豐證券',
  fubon: '富邦證券',
  tdcc: '集保 e 存摺',
  esun: '玉山銀行',
  cathay: '國泰世華',
};

const ORDER: readonly CashSource[] = ['sinopac', 'fubon', 'tdcc', 'esun', 'cathay'];

/** ok = 可以直接同步；warn = 要先處理（登入、驗證碼）；muted = 沒有即時狀態可講 */
export type SourceTone = 'ok' | 'warn' | 'muted';

/**
 * 狀態列上那顆動作鈕要做什麼：
 * - `sync`：開「同步帳戶」視窗（玉山／國泰在視窗裡輸入網銀密碼與 OTP）
 * - `brokerLogin`：券商沒登入 → 設定 › 券商連線
 * - `tdccLogin`：集保登入失效或在等驗證碼 → 就地展開集保登入
 */
export type SourceAction = 'sync' | 'brokerLogin' | 'tdccLogin';

export interface SourceStatus {
  tone: SourceTone;
  text: string;
  action: SourceAction;
  /** 動作鈕的字 */
  actionLabel: string;
}

export interface SyncSourceRow {
  code: CashSource;
  label: string;
  /** 綁到這個來源的現金帳戶與信用卡負債（畫面上的名字） */
  linked: string[];
  /** 這個來源所有綁定裡最近一次同步（epoch 秒）；從沒同步過 = null */
  lastSyncedAt: number | null;
  status: SourceStatus;
}

/** 「剛剛／12 分鐘前／3 小時前／2 天前／09/14」—— 超過一天的「72 小時前」讀起來很吃力 */
export function syncAgo(ts: number | null | undefined, nowMs: number = Date.now()): string {
  if (!ts) return '尚未同步';
  const diff = Math.max(0, nowMs / 1000 - ts);
  if (diff < 60) return '剛剛';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分鐘前`;
  if (diff < 86_400) return `${Math.floor(diff / 3600)} 小時前`;
  if (diff < 7 * 86_400) return `${Math.floor(diff / 86_400)} 天前`;
  const d = new Date(ts * 1000);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}

function sourceStatus(code: CashSource, snap: Snapshot, tdcc: TdccStatus | null | undefined): SourceStatus {
  const sync = (tone: SourceTone, text: string): SourceStatus => ({ tone, text, action: 'sync', actionLabel: '同步' });
  switch (code) {
    case 'sinopac':
    case 'fubon': {
      const p = snap.connection?.providers?.[code];
      if (!p) return sync('muted', '—');
      if (!p.sdk_installed) return { tone: 'warn', text: 'SDK 未安裝', action: 'brokerLogin', actionLabel: '查看' };
      if (!p.logged_in) return { tone: 'warn', text: '尚未登入', action: 'brokerLogin', actionLabel: '登入' };
      return sync('ok', '已登入');
    }
    case 'tdcc': {
      // 還沒讀到（或讀失敗）：不猜，照常可以從同步視窗進去（視窗裡失效時一樣能重新登入）
      if (!tdcc) return sync('muted', '—');
      if (tdcc.awaitingOtp || tdcc.status === 'awaiting_otp')
        return { tone: 'warn', text: '等待驗證碼', action: 'tdccLogin', actionLabel: '輸入驗證碼' };
      if (tdcc.status === 'healthy') return sync('ok', '已連線');
      if (tdcc.status === 'unconfigured')
        return { tone: 'warn', text: '尚未登入', action: 'tdccLogin', actionLabel: '登入' };
      return { tone: 'warn', text: '需要重新登入', action: 'tdccLogin', actionLabel: '重新登入' };
    }
    case 'esun':
      return sync('muted', '每次輸入網銀密碼');
    case 'cathay':
      return sync('muted', '每次輸入密碼與驗證碼');
  }
}

/**
 * 有綁定的來源才列（沒綁過的來源從「同步帳戶」視窗第一次對應）；集保另外在
 * 已經設定過時也列 —— 它的登入失效是最常需要處理的一件事。
 */
export function syncSources(snap: Snapshot, tdcc?: TdccStatus | null): SyncSourceRow[] {
  const cash = new Map<string, CashRow>(snap.cash.map((c) => [c.id, c]));
  const lia = new Map<string, Liability>((snap.liabilities ?? []).map((l) => [l.id, l]));
  const bySource = new Map<CashSource, { linked: string[]; last: number | null }>();
  const add = (links: Record<string, CashLinkInfo> | undefined, name: (id: string) => string | null) => {
    for (const [id, link] of Object.entries(links ?? {})) {
      const label = name(id);
      if (!label) continue;
      const entry = bySource.get(link.source) ?? { linked: [], last: null };
      entry.linked.push(label);
      if (link.lastSyncedAt && (!entry.last || link.lastSyncedAt > entry.last)) entry.last = link.lastSyncedAt;
      bySource.set(link.source, entry);
    }
  };
  add(snap.cashLinks, (id) => cash.get(id)?.institution ?? null);
  add(snap.liabilityLinks, (id) => lia.get(id)?.institution ?? null);
  if (tdcc?.configured && !bySource.has('tdcc')) bySource.set('tdcc', { linked: [], last: null });

  return ORDER.filter((code) => bySource.has(code)).map((code) => {
    const entry = bySource.get(code)!;
    const last = code === 'tdcc' && tdcc?.lastSyncAt && (!entry.last || tdcc.lastSyncAt > entry.last) ? tdcc.lastSyncAt : entry.last;
    return {
      code,
      label: SOURCE_LABELS[code],
      linked: entry.linked,
      lastSyncedAt: last,
      status: sourceStatus(code, snap, tdcc),
    };
  });
}

/** 一個現金帳戶的同步資訊：綁了哪個來源、上次同步、那個來源現在的狀態。沒綁 = null（手動） */
export function accountSync(
  snap: Snapshot,
  row: CashRow,
  sources: readonly SyncSourceRow[],
): { label: string; lastSyncedAt: number | null; tone: SourceTone } | null {
  const link = snap.cashLinks?.[row.id];
  if (!link) return null;
  const src = sources.find((s) => s.code === link.source);
  return {
    label: SOURCE_LABELS[link.source] ?? link.label,
    lastSyncedAt: link.lastSyncedAt,
    tone: src?.status.tone ?? 'muted',
  };
}
