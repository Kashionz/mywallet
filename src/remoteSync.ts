import { api, ApiError } from './api';
import type { AccountProvider, Job, SyncPlan, SyncResult } from './types';

/**
 * 遠端請本機同步券商庫存。
 *
 * 桌面版直接打 `/api/sync/...`，一個請求就有答案。瀏覽器版做不到 —— 券商憑證
 * 只在那台電腦上，雲端連 SDK 都沒裝。所以改成下指令、等回報：
 *
 * ```
 * 瀏覽器 POST /api/jobs      → pending
 * 本機 agent 每 30 秒領一次  → running
 * 本機用自己的憑證跑同步      → done / failed
 * 瀏覽器輪詢 GET /api/jobs/{id}
 * ```
 *
 * **等待可能很久**（本機每 30 秒才領一次，加上券商查詢本身的時間），所以每一支
 * 都吃一個 `onProgress` —— 一個沒有任何回饋的三十秒等待，使用者會以為當掉了。
 */

/** 輪詢間隔。比本機領取的 30 秒密，才不會白白多等一輪。 */
const POLL_MS = 2000;

/**
 * 放棄前最多等多久。
 *
 * 比雲端的 `PENDING_TTL`（10 分鐘）長一點 —— 讓**雲端**去宣告逾時，
 * 這樣使用者看到的是「沒有本機來領，已作廢」這種說得出原因的訊息，
 * 而不是前端自己編的「逾時」。
 */
const GIVE_UP_MS = 11 * 60 * 1000;

export type Progress = (text: string) => void;

const STATUS_TEXT: Record<string, string> = {
  pending: '已送出，等待那台電腦領取…（本機每 30 秒領一次）',
  running: 'Windows 同步端正在處理…',
};

async function waitFor(job: Job, onProgress?: Progress): Promise<Job> {
  const deadline = Date.now() + GIVE_UP_MS;
  let current = job;

  while (current.status === 'pending' || current.status === 'running') {
    onProgress?.(STATUS_TEXT[current.status] ?? '處理中…');
    if (Date.now() > deadline) {
      throw new ApiError('等太久了，先關掉再試一次。指令仍在排隊，本機上線後會自己處理。');
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
    current = await api.job(current.id);
  }

  if (current.status !== 'done') {
    // expired / failed 的 error 都是雲端或本機寫好的人話，直接用
    throw new ApiError(current.error || '指令沒有完成');
  }
  return current;
}

/** 僅接白名單同步意圖，呼叫端不可放入登入憑證。 */
export async function remoteJob<T>(kind: Job['kind'], payload: Record<string, unknown> = {}, onProgress?: Progress): Promise<T> {
  // React StrictMode 會重跑掛載 effect；查詢共用正在等的指令，避免同一次開視窗
  // 送兩筆到 Windows（券商查詢有流量限制，銀行登入則不可重送）。不快取完成結果。
  const readOnly = ['sync.plan', 'cash.plan', 'tdcc.reconcile', 'binance.status', 'binance.plan', 'card.transactions'].includes(kind);
  const key = `${kind}:${JSON.stringify(payload)}`;
  const existing = readOnly ? inFlightReads.get(key) : undefined;
  if (existing) {
    if (onProgress) existing.progress.add(onProgress);
    return existing.promise as Promise<T>;
  }
  const progress = new Set<Progress>(onProgress ? [onProgress] : []);
  const promise = (async () => {
    try {
      const job = await waitFor(await api.createJob(kind, payload), (text) => progress.forEach((fn) => fn(text)));
      if (!job.result || typeof job.result !== 'object' || Array.isArray(job.result)) throw new ApiError('Windows 未回傳同步結果，請重新讀取確認');
      return job.result;
    } finally {
      if (readOnly) inFlightReads.delete(key);
    }
  })();
  if (readOnly) inFlightReads.set(key, { promise, progress });
  return promise as Promise<T>;
}

const inFlightReads = new Map<string, { promise: Promise<Record<string, unknown>>; progress: Set<Progress> }>();

/** 寫入後以服務端 snapshot 為準，只附帶本次操作的摘要。 */
export async function remoteApply(kind: Job['kind'], payload: Record<string, unknown>, onProgress?: Progress) {
  const result = await remoteJob<Record<string, unknown>>(kind, payload, onProgress);
  const snapshot = await api.snapshot();
  return { ...snapshot, ...Object.fromEntries(Object.entries(result).filter(([key]) =>
    ['cashSyncResult', 'cardSyncResult', 'binanceSyncResult'].includes(key))) };
}

/** 請本機查券商庫存並與持倉比對。**唯讀**，不會改動任何東西。 */
export async function remoteSyncPlan(
  provider: AccountProvider,
  onProgress?: Progress,
): Promise<SyncPlan> {
  return remoteJob<SyncPlan>('sync.plan', { provider }, onProgress);
}

/**
 * 請本機套用選定的代碼。
 *
 * **參數裡沒有 removeSymbols，這是刻意的。** 移除是唯一會讓持倉變少的路徑，
 * 遠端連表達這個意圖的欄位都不該有（雲端那一側也會 400 擋掉）。
 *
 * 回傳同步結果；呼叫端要自己重新抓一次 snapshot —— 市值是雲端用本機推上來的
 * 報價重算的，不從 job 的結果裡搬（同一份資料兩個來源遲早會不一致）。
 */
export async function remoteSyncApply(
  provider: AccountProvider,
  symbols: string[],
  importDividends: boolean,
  onProgress?: Progress,
): Promise<SyncResult | undefined> {
  const job = await waitFor(
    await api.createJob('sync.apply', { provider, symbols, importDividends }),
    onProgress,
  );
  return (job.result as { syncResult?: SyncResult } | null)?.syncResult;
}
