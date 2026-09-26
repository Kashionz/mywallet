import { api, setLocalBackendToken } from './api';
import { restartBrokerBackend } from './tauri';

/**
 * 重啟 App 自己管理的本機後端（永豐 SDK 連線卡住時唯一停得掉它的方法），換上新的
 * 啟動權杖，並等新後端開始回應才返回 —— Tauri 的 spawn 成功不代表 HTTP 已在監聽。
 *
 * 重啟會中斷後端手上所有進行中的事（銀行查詢開著的瀏覽器、等驗證碼的流程），
 * 所以只由使用者按鈕觸發，不自動做。新後端的永豐自動登入暫停到下次開啟 App。
 */
export async function restartLocalBackend(): Promise<void> {
  setLocalBackendToken(await restartBrokerBackend());
  for (let i = 0; i < 30; i += 1) {
    try {
      await api.health();
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  throw new Error('本機服務重啟後沒有回應，請完全結束 MyWallet 再重新開啟');
}
