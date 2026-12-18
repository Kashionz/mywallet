import { useEffect, useState, type FormEvent } from 'react';
import { api, TIMEOUT_MESSAGE } from '../api';
import type { TdccStatus } from '../types';
import { Field, TextInput } from './form';
import { useIsMobile } from '../hooks/useMediaQuery';
import Button from './Button';

interface Props {
  /** 由外層管狀態（設定頁）時傳進來；不傳就自己讀一次（同步、對帳視窗裡） */
  status?: TdccStatus | null;
  onChanged?: (next: TdccStatus) => void;
  /** 登入完成（不必再輸入驗證碼）：同步／對帳視窗接著重查 */
  onConnected?: (next: TdccStatus) => void;
  /** `settings`：設定頁的鑽入頁；`inline`：嵌在同步／對帳視窗裡 */
  variant?: 'settings' | 'inline';
}

type Msg = { kind: 'ok' | 'err' | 'info'; text: string } | null;

/**
 * 集保 e 存摺的登入（密碼 → Email 驗證碼 → 必要時簡訊驗證碼）。設定頁、同步帳戶、
 * 集保對帳共用這一塊：token 失效時就地重新登入，不必跳去設定頁再回來。
 *
 * 身分證字號第一次之後記在本機（機密存放），重新登入只要密碼；**密碼不會被記住**，
 * 送出後一律從畫面清掉。登入成功時後端已經把餘額與庫存抓回來（10 分鐘內的比對、
 * 套用、對帳都用那份），所以呼叫端在 `onConnected` 直接重查即可。
 */
export default function TdccLoginPanel({ status, onChanged, onConnected, variant = 'settings' }: Props) {
  const [own, setOwn] = useState<TdccStatus | null>(null);
  const [userId, setUserId] = useState('');
  const [changeId, setChangeId] = useState(false);
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [now, setNow] = useState(() => Date.now() / 1000);
  const mobile = useIsMobile();
  const managed = status !== undefined;
  const st = managed ? status : own;

  useEffect(() => {
    if (managed) return;
    let alive = true;
    api
      .tdccStatus()
      .then((next) => alive && setOwn(next))
      .catch((e: unknown) => alive && setMsg({ kind: 'err', text: e instanceof Error ? e.message : '讀不到集保狀態' }));
    return () => {
      alive = false;
    };
  }, [managed]);

  // 重寄冷卻與驗證碼有效期的倒數
  useEffect(() => {
    if (!st?.awaitingOtp) return;
    const t = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(t);
  }, [st?.awaitingOtp]);

  const changed = (next: TdccStatus) => {
    if (!managed) setOwn(next);
    onChanged?.(next);
    if (next.status === 'healthy' && !next.awaitingOtp) onConnected?.(next);
  };

  const run = async (label: string, task: () => Promise<TdccStatus>) => {
    if (busy) return null;
    setBusy(true);
    // 進行中不另外跳一行「登入中…」：按鈕上已經寫了，只清掉上一次的訊息
    setMsg(null);
    try {
      const next = await task();
      setMsg(null);
      changed(next);
      return next;
    } catch (e) {
      const detail = e instanceof Error ? e.message : `${label}失敗`;
      setMsg({
        kind: 'err',
        text: label === '登入' && detail === TIMEOUT_MESSAGE
          ? '集保連線等待逾時。後端可能仍在處理，請稍後重新開啟查看狀態。'
          : detail,
      });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const askId = !st?.configured || changeId;

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    if ((askId && !userId.trim()) || !password) {
      setMsg({ kind: 'err', text: askId ? '請輸入身分證字號與集保密碼' : '請輸入集保 e 存摺密碼' });
      return;
    }
    // 沿用存著的身分證字號時送空字串：後端自己拿，畫面上不會出現它
    const next = await run('登入', () => api.tdccConnect(askId ? userId.trim() : '', password));
    // 不管成功失敗，密碼欄一律清掉 —— 它不該留在畫面上
    setPassword('');
    if (!next) return;
    setChangeId(false);
    if (next.awaitingOtp) setMsg({ kind: 'info', text: '驗證碼已寄到你在集保登記的電子信箱，請在 5 分鐘內輸入。' });
    else if (next.status === 'healthy' && variant === 'settings') setMsg({ kind: 'ok', text: '已連線。到 資金 › 帳戶 按「同步帳戶」即可把交割戶餘額帶進來。' });
  };

  const submitOtp = async (e: FormEvent) => {
    e.preventDefault();
    if (!otp.trim()) {
      setMsg({ kind: 'err', text: '請輸入驗證碼' });
      return;
    }
    const next = await run('驗證', () => api.tdccOtp(otp));
    setOtp('');
    if (!next) return;
    if (next.awaitingOtp && next.otpChannel === 'sms') setMsg({ kind: 'info', text: '信箱驗證通過，集保另外寄了一組簡訊驗證碼到你的手機，請再輸入一次。' });
    else if (next.status === 'healthy' && variant === 'settings') setMsg({ kind: 'ok', text: '驗證完成，已連線。' });
  };

  const resend = async () => {
    const next = await run('重寄', () => api.tdccOtpResend());
    if (next) setMsg({ kind: 'ok', text: '已重新寄送驗證碼' });
  };

  const notice = msg && (
    <div className={`notice ${msg.kind}${variant === 'settings' ? ' st-notice' : ''}`} role={msg.kind === 'err' ? 'alert' : 'status'}>
      {msg.text}
    </div>
  );

  if (!st) return notice || <div className="st-note">讀取集保狀態中…</div>;

  const blocked = !st.cryptoAvailable || !st.secretStoreAvailable;
  const box = variant === 'settings' ? 'st-conn-panel' : 'mf-stack';
  // 視窗裡（inline）只有一個欄位時整排滿寬，不要縮在半欄；兩個欄位（含身分證字號）才並排
  const grid = (pair: boolean) => (variant === 'settings' ? 'st-grid-2' : pair ? 'rec-grid-2' : 'mf-stack');
  const actions = variant === 'settings' ? 'modal-actions' : mobile ? 'mx-form-actions' : 'sy-form-actions';
  const actionsStyle = variant === 'settings' ? { padding: 0, border: 0 } : undefined;
  const resendIn = st.otpResendAvailableAt ? Math.max(0, Math.ceil(st.otpResendAvailableAt - now)) : 0;
  const otpLeft = st.otpExpiresAt ? Math.max(0, Math.ceil(st.otpExpiresAt - now)) : 0;

  if (st.awaitingOtp) {
    return (
      <>
        {notice}
        <form className={box} onSubmit={(e) => void submitOtp(e)} noValidate aria-label="集保驗證碼">
          <p className="st-note">
            {st.otpChannel === 'sms' ? '請輸入手機簡訊收到的集保驗證碼。' : '請輸入電子信箱收到的集保驗證碼。'}
            {otpLeft > 0 && (
              <>
                {' '}
                剩餘 <span className="st-num">{otpLeft}</span> 秒。
              </>
            )}
          </p>
          <div className={grid(false)}>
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
          <div className={actions} style={actionsStyle}>
            <button type="button" className="btn" onClick={() => void resend()} aria-disabled={busy || resendIn > 0 || undefined} disabled={resendIn > 0}>
              {resendIn > 0 ? `重新寄送（${resendIn}s）` : '重新寄送'}
            </button>
            <span className="grow" />
            <Button type="submit" className="btn primary" aria-disabled={busy || undefined} busy={busy} busyLabel="驗證中…">
              送出驗證碼
            </Button>
          </div>
        </form>
      </>
    );
  }

  return (
    <>
      {notice}
      {variant === 'inline' && !st.cryptoAvailable && (
        <div className="notice err" role="alert">
          後端缺少 <code>cryptography</code> 套件，無法連線集保。
        </div>
      )}
      {variant === 'inline' && !st.secretStoreAvailable && (
        <div className="notice err" role="alert">
          這個平台沒有可用的機密存放，無法保存集保的裝置身分。
        </div>
      )}
      <form className={box} onSubmit={(e) => void connect(e)} noValidate aria-label="集保登入">
        {!st.configured && (
          <div className={`notice info${variant === 'settings' ? ' st-notice' : ''}`}>
            只讀取餘額與庫存。首次連線需要 Email 驗證碼，手機上的集保 App 之後可能要重新驗證。
          </div>
        )}
        <div className={grid(askId)}>
          {askId && (
            <Field label="身分證字號">
              <TextInput
                value={userId}
                onChange={(e) => setUserId(e.target.value.toUpperCase())}
                autoComplete="off"
                spellCheck={false}
                data-1p-ignore
              />
            </Field>
          )}
          <Field
            label="集保 e 存摺密碼"
            aside={
              // 視窗裡：改身分證字號的連結放在密碼欄名右邊，操作列只留登入鈕
              variant === 'inline' &&
              st.configured &&
              !changeId && (
                <button type="button" className="fm-link" disabled={busy} onClick={() => setChangeId(true)}>
                  更換身分證字號
                </button>
              )
            }
          >
            <TextInput
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              autoFocus={!askId}
              data-1p-ignore
            />
          </Field>
        </div>
        <div className={actions} style={actionsStyle}>
          {/* 第一次存下的身分證字號打錯的話，之後每次都會送錯的：給一個改的地方 */}
          {variant === 'settings' && st.configured && !changeId && (
            <button type="button" className="m-link" disabled={busy} onClick={() => setChangeId(true)}>
              更換身分證字號
            </button>
          )}
          <span className="grow" />
          <Button
            type="submit"
            className="btn primary"
            aria-disabled={busy || blocked || undefined}
            disabled={blocked}
            busy={busy}
            busyLabel="登入中…"
          >
            {st.configured ? '登入集保' : '連線並寄送驗證碼'}
          </Button>
        </div>
      </form>
    </>
  );
}
