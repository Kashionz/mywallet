/**
 * 側欄左下帳號鈕上的顯示名稱與頭貼。桌面版沒有登入帳號，這是使用者自己取的名字
 * （例如自己的名字、「家裡的帳本」），在設定 › 外觀改。
 *
 * 這裡是畫面用的那份：存在這台電腦的 localStorage，打開就有、離線也有。跟後端
 * （開了雲端同步就是雲端）來回同步的是 {@link ./profileSync}：使用者改了會通知它
 * （{@link onProfileEdit}），後端有新的就用 {@link applyServerProfile} 寫回來。
 *
 * 沒設定時顯示 {@link DEFAULT_DISPLAY_NAME}。沒頭貼時頭像是名稱的第一個字。
 */

import { useSyncExternalStore } from 'react';

export const DISPLAY_NAME_KEY = 'mywallet.displayName';
export const DEFAULT_DISPLAY_NAME = 'MyWallet';
/** 名稱上限：側欄放得下、也不會被當成備註欄用 */
export const DISPLAY_NAME_MAX = 24;
/** 設定裡顯示名稱輸入框的 id（帳號選單「更改名稱與頭貼…」打開設定後把焦點放過去） */
export const DISPLAY_NAME_INPUT_ID = 'stp-display-name';

function read(): string {
  try {
    return (localStorage.getItem(DISPLAY_NAME_KEY) ?? '').slice(0, DISPLAY_NAME_MAX);
  } catch {
    return '';
  }
}

let value = read();
const listeners = new Set<() => void>();

/* ---------- 使用者改了什麼（給 profileSync 推上去） ---------- */

export type ProfileField = 'displayName' | 'avatar';
const editListeners = new Set<(field: ProfileField) => void>();

/** 使用者在這台電腦改了名稱或頭貼（後端寫回來的不算） */
export function onProfileEdit(listener: (field: ProfileField) => void): () => void {
  editListeners.add(listener);
  return () => editListeners.delete(listener);
}

function emitEdit(field: ProfileField): void {
  editListeners.forEach((l) => l(field));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 設定裡輸入框的值（空字串 = 沒設定，顯示預設名稱） */
export function setDisplayName(next: string): void {
  storeName(next);
  emitEdit('displayName');
}

function storeName(next: string): void {
  value = next.slice(0, DISPLAY_NAME_MAX);
  try {
    if (value.trim()) localStorage.setItem(DISPLAY_NAME_KEY, value);
    else localStorage.removeItem(DISPLAY_NAME_KEY);
  } catch {
    /* 私密視窗之類存不了：這次開著的期間照樣有效 */
  }
  listeners.forEach((l) => l());
}

/** 使用者輸入的原始值（設定的輸入框用） */
export function useDisplayNameInput(): string {
  return useSyncExternalStore(subscribe, () => value, () => value);
}

/** 畫面上顯示的名稱：去掉頭尾空白，沒設定就是預設名稱 */
export function useDisplayName(): string {
  return useDisplayNameInput().trim() || DEFAULT_DISPLAY_NAME;
}

/** 頭像上的字：第一個字（英文轉大寫；emoji 之類的組合字元整個拿） */
export function avatarInitial(name: string): string {
  const first = Array.from(name.trim())[0] ?? 'M';
  return first.toLocaleUpperCase();
}

/** 測試用：清掉記憶體裡的值 */
export function resetDisplayNameForTests(): void {
  value = read();
  listeners.forEach((l) => l());
}

/* ---------- 頭貼 ----------
   使用者選一張圖片、在裁切視窗（settings/AvatarCropper）調好位置與大小，裁成 160px
   的 JPEG data URL（幾十 KB）存在這台電腦。沒選就是名稱第一個字。 */

export const AVATAR_KEY = 'mywallet.avatar';
/** 頭貼存成幾 px 見方 */
export const AVATAR_PX = 160;

function readAvatar(): string {
  try {
    const v = localStorage.getItem(AVATAR_KEY) ?? '';
    return v.startsWith('data:image/') ? v : '';
  } catch {
    return '';
  }
}

let avatar = readAvatar();
const avatarListeners = new Set<() => void>();

function subscribeAvatar(listener: () => void): () => void {
  avatarListeners.add(listener);
  return () => avatarListeners.delete(listener);
}

/** 頭貼的 data URL；空字串 = 沒設定（顯示名稱的第一個字） */
export function useAvatar(): string {
  return useSyncExternalStore(subscribeAvatar, () => avatar, () => avatar);
}

/** 換頭貼；回傳 false = 存不進這台電腦（空間滿、私密視窗），這次開著的期間照樣有效 */
export function setAvatar(dataUrl: string): boolean {
  const stored = storeAvatar(dataUrl);
  emitEdit('avatar');
  return stored;
}

function storeAvatar(dataUrl: string): boolean {
  avatar = dataUrl;
  let stored = true;
  try {
    if (dataUrl) localStorage.setItem(AVATAR_KEY, dataUrl);
    else localStorage.removeItem(AVATAR_KEY);
  } catch {
    stored = false;
  }
  avatarListeners.forEach((l) => l());
  return stored;
}

/* ---------- 移除頭貼可以復原（30 秒內） ---------- */

const UNDO_MS = 30_000;
let removed = '';
let removedTimer: ReturnType<typeof setTimeout> | undefined;

/** 移除頭貼，30 秒內可以 {@link undoRemoveAvatar} 拿回來（原圖可能已經不在電腦裡了） */
export function removeAvatar(): void {
  if (!avatar) return;
  removed = avatar;
  clearTimeout(removedTimer);
  removedTimer = setTimeout(() => {
    removed = '';
    avatarListeners.forEach((l) => l());
  }, UNDO_MS);
  setAvatar('');
}

export function undoRemoveAvatar(): void {
  if (!removed) return;
  const back = removed;
  removed = '';
  clearTimeout(removedTimer);
  setAvatar(back);
}

/** 剛移除、還能復原 */
export function useCanUndoAvatar(): boolean {
  return useSyncExternalStore(subscribeAvatar, () => Boolean(removed), () => false);
}

/** 跳出選檔視窗；選了一張圖片就交給 onFile（接著開裁切視窗），不是圖片就 onError */
export function pickImageFile(onFile: (file: File) => void, onError?: (message: string) => void): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.onchange = () => {
    const file = input.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) onError?.('請選一張圖片（JPG、PNG…）。');
    else onFile(file);
  };
  input.click();
}

/* ---------- 跟後端同步 ---------- */

/** 現在的名稱（去掉頭尾空白；空字串 = 沒設定）與頭貼，推上後端用 */
export function getLocalProfile(): { displayName: string; avatar: string } {
  return { displayName: value.trim(), avatar };
}

/** 後端那份寫回這台電腦；只給要套用的欄位。不算使用者改的，不會再推回去 */
export function applyServerProfile(p: { displayName?: string; avatar?: string }): void {
  if (p.displayName !== undefined && p.displayName !== value.trim()) storeName(p.displayName);
  if (p.avatar !== undefined) {
    const next = p.avatar.startsWith('data:image/') ? p.avatar : '';
    if (next !== avatar) storeAvatar(next);
  }
}
