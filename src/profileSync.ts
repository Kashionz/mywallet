/**
 * 顯示名稱與頭貼跟後端（GET/PUT /api/profile）同步。開了雲端同步，後端那份就是雲端的，
 * 其他電腦、手機、網頁版都看得到；沒開就是這台電腦的本機後端。
 *
 * - 畫面一律讀 localStorage 那份（{@link ./displayName}），打開就有、後端連不上也照樣顯示。
 * - 使用者改名稱：停手 {@link NAME_DEBOUNCE_MS} 後才推（打字時不要每個字送一次）；換／移除頭貼馬上推。
 * - 推不上去（離線、後端還沒起來、5xx）就先記著，下次整理時再推；後端說資料不對（4xx）就不重送。
 *   舊版後端沒有這支 API（404/405）也一樣安靜跳過，名稱與頭貼留在這台電腦。
 * - 回到視窗、每 {@link REFRESH_MS} 拉一次；後端那份比上次看到的新才寫回來。
 *   還有沒推上去的修改、或正在輸入名稱時，不拿後端的蓋掉使用者手上的。
 * - 後端從沒設定過（updatedAt 是 null）而這台電腦有：把這台電腦的推上去（舊版只存本機的資料）。
 */

import { ApiError, api } from './api';
import {
  DISPLAY_NAME_INPUT_ID,
  applyServerProfile,
  getLocalProfile,
  onProfileEdit,
  type ProfileField,
} from './displayName';
import type { Profile, ProfilePatch } from './types';

export const NAME_DEBOUNCE_MS = 800;
export const REFRESH_MS = 60_000;

/** 會再試的失敗：連不上（沒有狀態碼）或後端自己出錯 */
function retryable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status === undefined || error.status >= 500;
}

/** 開始同步；回傳停止函式（App 卸載時呼叫） */
export function startProfileSync(): () => void {
  const dirty = new Set<ProfileField>();
  let nameTimer: ReturnType<typeof setTimeout> | undefined;
  /** 上次套用／推上去後後端的 updatedAt；undefined = 還沒跟後端講過話 */
  let lastSeen: string | null | undefined;
  let busy: Promise<void> | null = null;
  let stopped = false;

  const editingName = () =>
    nameTimer !== undefined ||
    (typeof document !== 'undefined' && document.activeElement?.id === DISPLAY_NAME_INPUT_ID);

  async function push(): Promise<void> {
    if (!dirty.size) return;
    const local = getLocalProfile();
    const fields = [...dirty];
    const patch: ProfilePatch = {};
    for (const f of fields) patch[f] = local[f];
    fields.forEach((f) => dirty.delete(f));
    try {
      const saved = await api.setProfile(patch);
      lastSeen = saved.updatedAt;
    } catch (error) {
      // 推的期間又改了的欄位本來就在 dirty 裡；這裡只把這次沒送成的放回去
      if (retryable(error)) fields.forEach((f) => dirty.add(f));
    }
  }

  function apply(p: Profile): void {
    const patch: { displayName?: string; avatar?: string } = {};
    if (!dirty.has('displayName') && !editingName()) patch.displayName = p.displayName;
    if (!dirty.has('avatar')) patch.avatar = p.avatar;
    applyServerProfile(patch);
  }

  async function pull(): Promise<void> {
    if (dirty.size) {
      await push();
      return;
    }
    let p: Profile;
    try {
      p = await api.profile();
    } catch {
      return; // 後端還沒起來、沒登入、舊版沒有這支：下次再說
    }
    if (stopped) return;
    if (p.updatedAt === null) {
      // 後端從沒設定過：這台電腦有的推上去（第一次開同步、或從只存本機的舊版升上來）
      const local = getLocalProfile();
      if (local.displayName) dirty.add('displayName');
      if (local.avatar) dirty.add('avatar');
      lastSeen = null;
      await push();
      return;
    }
    if (p.updatedAt === lastSeen) return;
    lastSeen = p.updatedAt;
    apply(p);
  }

  /** 同一時間只跑一個；跑的期間又被叫就等它跑完再跑一次 */
  function run(task: () => Promise<void>): void {
    if (stopped) return;
    const prev = busy ?? Promise.resolve();
    const next: Promise<void> = prev.then(() => (stopped ? undefined : task())).finally(() => {
      if (busy === next) busy = null;
    });
    busy = next;
  }

  const offEdit = onProfileEdit((field) => {
    dirty.add(field);
    if (field === 'displayName') {
      clearTimeout(nameTimer);
      nameTimer = setTimeout(() => {
        nameTimer = undefined;
        run(push);
      }, NAME_DEBOUNCE_MS);
    } else {
      run(push);
    }
  });

  const refresh = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    run(pull);
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') refresh();
  };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', refresh);
  const interval = setInterval(refresh, REFRESH_MS);
  run(pull);

  return () => {
    stopped = true;
    offEdit();
    // 名稱剛改完還在等停手：關掉前照樣送出去
    if (nameTimer !== undefined) void push();
    clearTimeout(nameTimer);
    clearInterval(interval);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('focus', refresh);
  };
}
