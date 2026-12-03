import { useState } from 'react';
import { api } from '../../api';
import { timeAgo } from '../../format';
import type { TdccStatus } from '../../types';
import TdccLoginPanel from '../TdccLoginPanel';
import { Notice, type Msg, StatusCard, type StatusTone } from './parts';
import { BrandIcon } from './brandIcons';

interface Props {
  status: TdccStatus | null;
  /** 狀態變了（連線、驗證、中斷）之後由 SettingsPage 重讀 */
  onChanged: (next: TdccStatus) => void;
}

const STATUS_TONE: Record<TdccStatus['status'], StatusTone> = {
  unconfigured: 'off',
  awaiting_otp: 'warn',
  healthy: 'ok',
  needs_action: 'warn',
  broken: 'err',
};

const STATUS_TEXT: Record<TdccStatus['status'], string> = {
  unconfigured: '尚未連線',
  awaiting_otp: '等待驗證碼',
  healthy: '已連線',
  needs_action: '需要重新登入',
  broken: '集保回應格式跟預期不同，暫停中',
};

/**
 * 集保 e 存摺。
 *
 * 一次登入就能拿到綁成證券交割戶的所有銀行帳戶餘額（含外幣）與各券商庫存。登入表單
 * 是共用的 `TdccLoginPanel`（同步帳戶、集保對帳視窗裡也用同一塊，token 失效時就地重登）；
 * 這頁另外給狀態、登出與忘記裝置。**密碼不會被記住**；身分證字號記在本機，重登只要密碼。
 */
export default function TdccView({ status, onChanged }: Props) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  const disconnect = async (forget: boolean) => {
    if (busy) return;
    setBusy(true);
    setMsg({ kind: 'info', text: '中斷中…' });
    try {
      onChanged(await api.tdccDisconnect(forget));
      setMsg({ kind: 'ok', text: forget ? '已中斷，下次連線需要重新驗證' : '已登出，下次登入通常不用再驗證' });
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '中斷失敗' });
    } finally {
      setBusy(false);
    }
  };

  if (!status) return <div className="st-view">讀取中…</div>;

  return (
    <div className="st-view">
      {msg && <Notice msg={msg} />}

      <StatusCard
        icon={<BrandIcon brand="tdcc" />}
        title="集保 e 存摺"
        status={STATUS_TEXT[status.status]}
        tone={STATUS_TONE[status.status]}
        sub={`上次查詢 ${status.lastSyncAt ? timeAgo(status.lastSyncAt) : '—'}`}
      />
      {status.lastError && (
        <div className="notice err st-notice" role="alert">
          最近一次錯誤：{status.lastError}
        </div>
      )}

      {!status.cryptoAvailable && (
        <div className="notice err st-notice" role="alert">
          後端缺少 <code>cryptography</code> 套件。請在後端用的 Python 執行{' '}
          <code>python -m pip install cryptography</code> 後重啟 App。
        </div>
      )}
      {!status.secretStoreAvailable && (
        <div className="notice err st-notice" role="alert">
          這個平台沒有可用的機密存放（Windows 憑證保護／macOS 鑰匙圈），無法保存集保的裝置身分。
        </div>
      )}

      {status.hasSession && !status.awaitingOtp ? (
        <div className="st-conn-panel">
          <p className="st-note">
            已連線，密碼不會被記住。集保閒置一段時間就會登出，到時在同步視窗輸入密碼即可重新登入。
          </p>
          <div className="modal-actions" style={{ padding: 0, border: 0 }}>
            <button type="button" className="btn danger" onClick={() => void disconnect(true)} aria-disabled={busy || undefined}>
              中斷並忘記這台裝置
            </button>
            <span className="grow" />
            <button type="button" className="btn" onClick={() => void disconnect(false)} aria-disabled={busy || undefined}>
              登出
            </button>
          </div>
        </div>
      ) : (
        <TdccLoginPanel status={status} onChanged={onChanged} />
      )}
    </div>
  );
}
