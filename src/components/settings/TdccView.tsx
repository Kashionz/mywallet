import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { timeAgo } from '../../format';
import type { TdccStatus } from '../../types';
import ConfirmDialog from '../ConfirmDialog';
import TdccLoginPanel from '../TdccLoginPanel';
import { useIsMobile } from '../../hooks/useMediaQuery';
import { Callout, Notice, RetryButton, type Msg, type ReadState, StatusCard, type StatusTone } from './parts';
import { clockText } from './settingsText';
import { cx } from '../form';
import { BrandIcon } from './brandIcons';

interface Props {
  status: TdccStatus | null;
  /** 狀態變了（連線、驗證、中斷）之後由 SettingsPage 重讀 */
  onChanged: (next: TdccStatus) => void;
  /** 手機：還在讀、或讀不到（桌機兩種都只寫「讀取中…」） */
  state?: ReadState;
  onRetry?: () => Promise<unknown>;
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
export default function TdccView({ status, onChanged, state = 'loading', onRetry }: Props) {
  const isMobile = useIsMobile();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  const disconnect = async (forget: boolean) => {
    if (busy) return;
    setBusy(true);
    setMsg({ kind: 'info', text: '中斷中…', wait: true });
    try {
      onChanged(await api.tdccDisconnect(forget));
      setMsg({ kind: 'ok', text: forget ? '已中斷，下次連線需要重新驗證' : '已登出，下次登入通常不用再驗證' });
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '中斷失敗' });
    } finally {
      setBusy(false);
    }
  };

  const rootRef = useRef<HTMLDivElement>(null);
  const [askForget, setAskForget] = useState(false);
  /** 手機先問過才做：忘記之後要重填身分證字號、重收驗證碼。失敗交給確認框講，框留著可以再按一次 */
  const forget = async () => {
    onChanged(await api.tdccDisconnect(true));
    setMsg({ kind: 'ok', text: '已中斷，下次連線需要重新驗證' });
  };

  // 驗證碼的有效時間：手機把倒數寫在狀態大字底下，過期就換成另一個狀態
  const waiting = isMobile && Boolean(status?.awaitingOtp);
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!waiting) return;
    setNow(Date.now() / 1000);
    const timer = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(timer);
  }, [waiting]);

  if (isMobile && !status) {
    return (
      <div className="mx-set-panel">
        {state === 'error' ? (
          <StatusCard icon={<BrandIcon brand="tdcc" />} title="集保 e 存摺" status="讀不到集保狀態" tone="warn" sub="本機服務沒有回應，登入資料不受影響。">
            {onRetry && <RetryButton onRetry={onRetry} />}
          </StatusCard>
        ) : (
          <StatusCard icon={<BrandIcon brand="tdcc" />} title="集保 e 存摺" status="讀取中…" tone={null} />
        )}
      </div>
    );
  }
  if (!status) return <div className="st-view">讀取中…</div>;

  if (isMobile) {
    const left = status.otpExpiresAt ? Math.max(0, Math.ceil(status.otpExpiresAt - now)) : null;
    const expired = waiting && left === 0;
    const connected = status.hasSession && !status.awaitingOtp;
    const sub = waiting
      ? expired
        ? '重新寄送一組新的，再輸入一次。'
        : `已寄到你的${status.otpChannel === 'sms' ? '手機簡訊' : '電子信箱'}${left ? `，剩餘 ${clockText(left)}` : ''}`
      : status.lastSyncAt ? `上次查詢 ${timeAgo(status.lastSyncAt)}` : undefined;
    return (
      <div className={cx('mx-set-panel', waiting && 'is-otp', expired && 'is-expired')} ref={rootRef}>
        {msg && <Notice msg={msg} />}
        <StatusCard
          icon={<BrandIcon brand="tdcc" />}
          title="集保 e 存摺"
          status={expired ? '驗證碼已過期' : status.status === 'broken' ? '暫時無法使用' : STATUS_TEXT[status.status]}
          tone={STATUS_TONE[status.status]}
          sub={sub}
        />
        {status.lastError && <Callout kind="err" role="alert">最近一次錯誤：{status.lastError}</Callout>}
        {!status.cryptoAvailable && (
          <Callout kind="err" role="alert">
            後端缺少 <code>cryptography</code> 套件。請在後端用的 Python 執行{' '}
            <code>python -m pip install cryptography</code> 後重啟 App。
          </Callout>
        )}
        {!status.secretStoreAvailable && (
          <Callout kind="err" role="alert">
            這個平台沒有可用的機密存放（Windows 憑證保護／macOS 鑰匙圈），無法保存集保的裝置身分。
          </Callout>
        )}
        {connected ? (
          <div className="mx-set-leave">
            <button type="button" className="mx-set-btn" onClick={() => void disconnect(false)} aria-disabled={busy || undefined}>
              登出
            </button>
            <p className="mx-set-desc">
              <span>密碼不會被記住，集保閒置一段時間也會登出。</span>
              <span>到時在同步視窗輸入密碼就能再登入。</span>
            </p>
            <button type="button" className="mx-set-quiet is-danger" onClick={() => setAskForget(true)} aria-disabled={busy || undefined}>
              中斷並忘記這台裝置
            </button>
          </div>
        ) : (
          <>
            {!waiting && !status.configured && (
              <p className="mx-set-desc">
                <span>一次登入，帶進交割戶的銀行餘額</span>
                <span>與各券商庫存。</span>
              </p>
            )}
            <TdccLoginPanel status={status} onChanged={onChanged} />
          </>
        )}
        {askForget && (
          <ConfirmDialog
            title="忘記這台裝置？"
            body={'集保會中斷連線，已經帶進來的餘額與庫存不受影響。\n\n下次連線要重新輸入身分證字號並收驗證碼。'}
            confirmLabel="中斷並忘記"
            tone="danger"
            onConfirm={forget}
            onCancel={() => setAskForget(false)}
            onAfterConfirm={() => {
              setAskForget(false);
              // 按的那顆鈕已經不在了，焦點不能掉到 body
              rootRef.current?.closest('.mx-set')?.querySelector<HTMLElement>('.mx-set-back')?.focus();
            }}
          />
        )}
      </div>
    );
  }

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
