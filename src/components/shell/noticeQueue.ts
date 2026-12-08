/**
 * 殼層提示的佇列（2026-12 UI Stacks toast-stack）：純函式，畫面在 NoticeToast。
 *
 * 以前只有一則：modal 開著時連續來的提示互相蓋掉，關掉 modal 只剩最後一則。
 * 現在是一疊，最多三則；新的在前面，舊的在後面露一點邊。
 */

export interface Notice {
  id: number;
  text: string;
  /** 409 樂觀鎖衝突之類：modal 開著也要立刻講（置頂、不擋欄位） */
  urgent?: boolean;
}

/** 同時最多幾則（含還在等 modal 關掉的） */
export const MAX_NOTICES = 3;

/** 緊急提示停 8 秒；一般的依字數（見 noticeDuration） */
export const URGENT_DURATION = 8_000;

/**
 * 停留時間跟字數走：「已更新支出」這種一眼就懂的 4 秒就收；「已刪除紀錄（現金與
 * 累計已領股利未還原）」這類後果說明要讀完：超過 12 個字的部分每字多 0.2 秒，最多 8 秒。
 */
export function noticeDuration(text: string): number {
  return Math.min(8_000, 4_000 + Math.max(0, text.length - 12) * 200);
}

export function durationOf(notice: Notice): number {
  return notice.urgent ? URGENT_DURATION : noticeDuration(notice.text);
}

/**
 * 加一則到最前面（陣列尾端是最新的）。
 * - 一模一樣的字已經在疊裡：拿掉舊的、新的放到最前面（連按兩次「立即更新」失敗不會疊兩張一樣的）
 * - 超過上限：丟最舊的**一般**提示；全部都是緊急的才丟最舊的緊急提示
 */
export function pushNotice(queue: readonly Notice[], next: Notice, max = MAX_NOTICES): Notice[] {
  const out = queue.filter((n) => !(n.text === next.text && Boolean(n.urgent) === Boolean(next.urgent)));
  out.push(next);
  while (out.length > max) {
    const oldestPlain = out.findIndex((n) => !n.urgent);
    out.splice(oldestPlain >= 0 && oldestPlain < out.length - 1 ? oldestPlain : 0, 1);
  }
  return out;
}

export function dropNotice(queue: readonly Notice[], id: number): Notice[] {
  return queue.some((n) => n.id === id) ? queue.filter((n) => n.id !== id) : (queue as Notice[]);
}

/**
 * 現在要畫哪些，**最新的在第一個**。modal 開著（`suspended`）時只畫緊急的；
 * 一般的留在佇列裡、不倒數，關掉 modal 才一起出來。
 */
export function visibleNotices(queue: readonly Notice[], suspended: boolean): Notice[] {
  const shown = suspended ? queue.filter((n) => n.urgent) : [...queue];
  return shown.reverse();
}

export interface StackSlot {
  /** 往「疊的方向」位移多少 px（底部錨點時是負的 = 往上） */
  y: number;
  scale: number;
  /** 收合時後面那幾張的字藏起來，只露出膠囊的邊 */
  peek: boolean;
}

/** 收合時每往後一張露出幾 px、縮小多少 */
export const PEEK_OFFSET = 10;
export const PEEK_SCALE = 0.05;
/** 展開時兩張之間的空隙 */
export const FAN_GAP = 8;

/**
 * 每一張的位置（index 0 = 最前面那張）。`heights` 是量到的膠囊高度（量不到就當 0）。
 *
 * - 收合：後面的往上露 10px、每張小 5%，字藏起來
 * - 展開（滑過、點一下、減少動態效果時一直是展開）：一張一張往上排開，中間空 8px
 * - `anchor="top"`：緊急提示置頂時，疊往下長
 */
export function stackLayout(heights: readonly number[], expanded: boolean, anchor: 'bottom' | 'top' = 'bottom'): StackSlot[] {
  const dir = anchor === 'bottom' ? -1 : 1;
  let offset = 0;
  return heights.map((h, i) => {
    if (!expanded) {
      return { y: dir * i * PEEK_OFFSET, scale: 1 - i * PEEK_SCALE, peek: i > 0 };
    }
    const slot = { y: dir * offset, scale: 1, peek: false };
    offset += h + FAN_GAP;
    return slot;
  });
}

/** 展開後整疊佔多高（給滑鼠的感應範圍用：在兩張之間的空隙移動不會收起來） */
export function stackHeight(heights: readonly number[], expanded: boolean): number {
  if (!heights.length) return 0;
  if (!expanded) return heights[0] ?? 0;
  return heights.reduce((sum, h) => sum + h, 0) + FAN_GAP * (heights.length - 1);
}
