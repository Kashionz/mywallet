import { isoStamp, twdSigned } from '../format';

/**
 * 「自上次查看」（UI Stacks since-last-visit）：總覽淨資產底下一行小字，
 * 跟**這台裝置上一次**看總覽時的淨資產比。
 *
 * 淨資產的變化不是損益（記一筆支出、還一筆款都會動），所以不套漲跌色 —— 這裡只出文字。
 */

/** 存在 localStorage 的「上次看到的淨資產」 */
export interface VisitRecord {
  netWorth: number;
  /** ISO 時間戳（帶時區） */
  at: string;
}

/** 上次紀錄太舊就不比：一個月前的數字當「上次」沒有意義 */
export const SINCE_LAST_VISIT_MAX_DAYS = 30;

export interface SinceLastVisit {
  delta: number;
  at: string;
  /** 「+NT$12,345」 */
  amount: string;
  /** 「12/07 21:30」 */
  when: string;
  /** 「自上次查看 +NT$12,345 · 12/07 21:30」 */
  text: string;
}

/** localStorage 讀回來的字串 → 紀錄；格式不對（手改過、舊版）一律當沒有 */
export function parseVisitRecord(raw: string | null | undefined): VisitRecord | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<VisitRecord> | null;
    if (!v || typeof v !== 'object') return null;
    if (typeof v.netWorth !== 'number' || !Number.isFinite(v.netWorth)) return null;
    if (typeof v.at !== 'string' || Number.isNaN(new Date(v.at).getTime())) return null;
    return { netWorth: v.netWorth, at: v.at };
  } catch {
    return null;
  }
}

/**
 * 要不要顯示、顯示什麼。以下情況回 null（整行不出現）：
 * - 沒有上次紀錄、或現在還沒有淨資產（資料沒回來 ≠ 0）；
 * - 差額四捨五入到整數是 0（「+NT$0」只是雜訊）；
 * - 上次紀錄超過 {@link SINCE_LAST_VISIT_MAX_DAYS} 天、或時間在未來（時鐘被調過）。
 */
export function sinceLastVisit(
  prev: VisitRecord | null,
  netWorth: number | null | undefined,
  now: Date,
): SinceLastVisit | null {
  if (!prev || netWorth === null || netWorth === undefined || !Number.isFinite(netWorth)) return null;
  const at = new Date(prev.at).getTime();
  if (Number.isNaN(at)) return null;
  const age = now.getTime() - at;
  // 容許一分鐘的時鐘誤差；再更未來就是壞資料
  if (age < -60_000 || age > SINCE_LAST_VISIT_MAX_DAYS * 86_400_000) return null;
  const delta = netWorth - prev.netWorth;
  if (Math.round(delta) === 0) return null;
  const amount = twdSigned(delta);
  const when = isoStamp(prev.at);
  return { delta, at: prev.at, amount, when, text: `自上次查看 ${amount} · ${when}` };
}
