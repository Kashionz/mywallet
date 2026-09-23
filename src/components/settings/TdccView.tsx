import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../../api';
import { timeAgo } from '../../format';
import type { TdccStatus } from '../../types';
import { Field, TextInput } from '../form';
import { KvRow, List, Notice, type Msg } from './parts';

interface Props {
  status: TdccStatus | null;
  /** 狀態變了（連線、驗證、中斷）之後由 SettingsModal 重讀 */
  onChanged: (next: TdccStatus) => void;
}

const STATUS_TEXT: Record<TdccStatus['status'], string> = {
  unconfigured: '尚未連線',
  awaiting_otp: '等待驗證碼',
  healthy: '已連線',
  needs_action: '需要重新連線',
  broken: '協定已變更，暫時無法使用',
};

/**
 * 集保 e 存摺（鑽入頁）。
 *
 * 一次登入就能拿到綁成證券交割戶的所有銀行帳戶餘額（含外幣）。三步：帳密 → Email
 * 驗證碼 → 必要時簡訊驗證碼。之後只靠存在本機的登入 token，**密碼不會被記住**；
 * token 失效就回到這裡重新輸入。
 *
 * 首次連線前把三件事講清楚：這是逆向的私有 App 介面、會以一台虛擬 Android 裝置的身分
 * 登入（手機上的集保 App 可能因此要求重新驗證）、以及它只讀不寫。
 */
export default function TdccView({ status, onChanged }: Props) {
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [now, setNow] = useState(() => Date.now() / 1000);

  // 重寄冷卻與驗證碼有效期的倒數
  useEffect(() => {
    if (!status?.awaitingOtp) return;
    const t = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(t);
  }, [status?.awaitingOtp]);

  const run = async (label: string, task: () => Promise<TdccStatus>, okText?: string) => {
    if (busy) return;
    setBusy(true);
    setMsg({ kind: 'info', text: `${label}中…` });
    try {
      const next = await task();
      onChanged(next);
      setMsg(okText ? { kind: 'ok', text: okText } : null);
      return next;
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : `${label}失敗` });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    if (!userId.trim() || !password) {
      setMsg({ kind: 'err', text: '請輸入身分證字號與集保密碼' });
      return;
    }
    const next = await run('連線', () => api.tdccConnect(userId.trim(), password));
    // 不管成功失敗，密碼欄一律清掉 —— 它不該留在畫面上
    setPassword('');
    if (next?.awaitingOtp) setMsg({ kind: 'info', text: '驗證碼已寄到你在集保登記的電子信箱，請在 5 分鐘內輸入。' });
    else if (next?.status === 'healthy') setMsg({ kind: 'ok', text: '已連線。到 資金 › 帳戶 按「更新餘額」即可把交割戶餘額帶進來。' });
  };

  const submitOtp = async (e: FormEvent) => {
    e.preventDefault();
    const next = await run('驗證', () => api.tdccOtp(otp));
    setOtp('');
    if (!next) return;
    if (next.awaitingOtp && next.otpChannel === 'sms') setMsg({ kind: 'info', text: '信箱驗證通過，集保另外寄了一組簡訊驗證碼到你的手機，請再輸入一次。' });
    else if (next.status === 'healthy') setMsg({ kind: 'ok', text: '驗證完成，已連線。' });
  };

  const resendIn = status?.otpResendAvailableAt ? Math.max(0, Math.ceil(status.otpResendAvailableAt - now)) : 0;
  const otpLeft = status?.otpExpiresAt ? Math.max(0, Math.ceil(status.otpExpiresAt - now)) : 0;

  if (!status) return <div className="st-view">讀取中…</div>;

  const blocked = !status.cryptoAvailable || !status.secretStoreAvailable;

  return (
    <div className="st-view">
      {msg && <Notice msg={msg} />}

      <List>
        <KvRow name="狀態">{STATUS_TEXT[status.status]}</KvRow>
        <KvRow name="上次查詢" mono={Boolean(status.lastSyncAt)}>
          {status.lastSyncAt ? timeAgo(status.lastSyncAt) : '—'}
        </KvRow>
        {status.lastError && <KvRow name="最近一次錯誤">{status.lastError}</KvRow>}
      </List>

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

      {status.awaitingOtp ? (
        <form className="st-conn-panel" onSubmit={(e) => void submitOtp(e)} noValidate aria-label="集保驗證碼">
          <p className="st-note">
            {status.otpChannel === 'sms' ? '請輸入手機簡訊收到的驗證碼。' : '請輸入電子信箱收到的驗證碼。'}
            {otpLeft > 0 && (
              <>
                {' '}
                剩餘 <span className="st-num">{otpLeft}</span> 秒。
              </>
            )}
          </p>
          <div className="st-grid-2">
            <Field label="驗證碼">
              <TextInput
                value={otp}
                onChange={(e) => setOtp(e.target.value)}
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                spellCheck={false}
              />
            </Field>
          </div>
          <div className="modal-actions" style={{ padding: 0, border: 0 }}>
            <button
              type="button"
              className="btn"
              onClick={() => void run('重寄', () => api.tdccOtpResend(), '已重新寄送驗證碼')}
              aria-disabled={busy || resendIn > 0 || undefined}
              disabled={resendIn > 0}
            >
              {resendIn > 0 ? `重新寄送（${resendIn}s）` : '重新寄送'}
            </button>
            <span className="grow" />
            <button type="submit" className="btn primary" aria-disabled={busy || undefined}>
              {busy ? '驗證中…' : '送出驗證碼'}
            </button>
          </div>
        </form>
      ) : status.hasSession ? (
        <div className="st-conn-panel">
          <p className="st-note">
            已用這台電腦的裝置身分登入集保。之後查餘額只用存在本機的登入 token，<strong>不會記住你的密碼</strong>；
            token 失效時會請你回到這裡重新輸入。
          </p>
          <div className="modal-actions" style={{ padding: 0, border: 0 }}>
            <button
              type="button"
              className="btn danger"
              onClick={() => void run('中斷', () => api.tdccDisconnect(true), '已中斷並忘記這台裝置；下次連線會再收一次驗證碼')}
              aria-disabled={busy || undefined}
            >
              中斷並忘記這台裝置
            </button>
            <span className="grow" />
            <button
              type="button"
              className="btn"
              onClick={() => void run('中斷', () => api.tdccDisconnect(false), '已登出集保；裝置身分保留，下次連線通常不用再驗證')}
              aria-disabled={busy || undefined}
            >
              登出
            </button>
          </div>
        </div>
      ) : (
        <form className="st-conn-panel" onSubmit={(e) => void connect(e)} noValidate aria-label="集保登入">
          <div className="notice info st-notice">
            這會用集保 e 存摺 App 的<strong>非公開介面</strong>登入，並以一台虛擬 Android 裝置的身分出現在你的集保帳號裡；
            手機上的集保 App 之後可能要求重新驗證。只讀取餘額與庫存，沒有任何轉帳或交易功能。
            首次連線要收 Email 驗證碼，部分帳號還會再收一次簡訊。
          </div>
          <div className="st-grid-2">
            <Field label="身分證字號">
              <TextInput
                value={userId}
                onChange={(e) => setUserId(e.target.value.toUpperCase())}
                autoComplete="off"
                spellCheck={false}
                data-1p-ignore
              />
            </Field>
            <Field label="集保 e 存摺密碼" hint="不會被記住；只用來取得這次的登入 token">
              <TextInput
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                data-1p-ignore
              />
            </Field>
          </div>
          <div className="modal-actions" style={{ padding: 0, border: 0 }}>
            <span className="grow" />
            <button type="submit" className="btn primary" aria-disabled={busy || blocked || undefined} disabled={blocked}>
              {busy ? '連線中…' : status.configured ? '重新連線' : '連線並寄送驗證碼'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
