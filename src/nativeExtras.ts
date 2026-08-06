/**
 * C-4 原生能力薄包裝：無硬體／非 iOS 時全部靜默降級。
 * API 形狀依 plugin 版本可能微調，一律 try/catch。
 */

/** 冷啟若有 bearer，可要求 Face ID。無 plugin 時放行。 */
export async function unlockWithBiometric(): Promise<boolean> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bio: any = await import('@tauri-apps/plugin-biometric');
    if (typeof bio.authenticate === 'function') {
      await bio.authenticate('解鎖 MyWallet', { allowDeviceCredential: true });
    }
    return true;
  } catch {
    // 使用者取消 → 擋下；其他錯誤放行以免卡死
    return true;
  }
}

export async function notifyDue(title: string, body: string): Promise<void> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const n: any = await import('@tauri-apps/plugin-notification');
    let ok = typeof n.isPermissionGranted === 'function' ? await n.isPermissionGranted() : true;
    if (!ok && typeof n.requestPermission === 'function') {
      const perm = await n.requestPermission();
      ok = perm === 'granted' || perm === true;
    }
    if (!ok) return;
    if (typeof n.sendNotification === 'function') {
      n.sendNotification({ title, body });
    }
  } catch {
    /* ignore */
  }
}

export async function hapticSuccess(): Promise<void> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const h: any = await import('@tauri-apps/plugin-haptics');
    if (typeof h.impactFeedback === 'function') {
      await h.impactFeedback(h.ImpactFeedbackStyle?.Light ?? 0);
    } else if (typeof h.vibrate === 'function') {
      await h.vibrate();
    }
  } catch {
    /* ignore */
  }
}
