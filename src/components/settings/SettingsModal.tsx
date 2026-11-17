import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import * as Dialog from 'radix-ui/dialog';
import { api, TIMEOUT_MESSAGE } from '../../api';
import { restartLocalBackend } from '../../backendRestart';
import type { ProviderMode, ProviderName, Snapshot, StatusResponse, TdccStatus } from '../../types';
import type { SettingsView } from '../../pages/types';
import { intervalLabel } from '../../format';
import {
  THEMES,
  TREND_PALETTES,
  APPEARANCES,
  applyAppearance,
  applyTheme,
  applyTrendPalette,
  loadAppearance,
  loadTheme,
  loadTrendPalette,
  saveAppearance,
  saveTheme,
  saveTrendPalette,
  type Appearance,
  type TrendPalette,
} from '../../theme';
import { DENSITIES, applyDensity, loadDensity, saveDensity, type Density } from '../../density';
import { setHoldingAmountsHidden, useHoldingAmountsHidden } from '../../privacy';
import { getAutostart, setAutostart } from '../../tauri';
import { useIsMobile } from '../../hooks/useMediaQuery';
import Modal from '../Modal';
import DataExportPanel from '../DataExportPanel';
import { FormSegmented, cx } from '../form';
import ConnectionView, { type Credentials } from './ConnectionView';
import UpdatesView from './UpdatesView';
import CloudView from './CloudView';
import TdccView from './TdccView';
import BinanceView, { type BinanceFormState } from './BinanceView';
import FeesView, { type FeesFormState } from './FeesView';
import { DrillRow, KvRow, List, Notice, Section, type Msg } from './parts';
import {
  FEE_ROWS,
  PROVIDERS,
  TAX_TEXT,
  cloudSummary,
  feeProfileOf,
  feeSummary,
  providerStatusText,
  type FeeCode,
} from './settingsText';

interface Props {
  onClose: () => void;
  /** 改了會影響 snapshot 的設定（行情來源、登入、更新間隔）之後重拉 */
  onChanged: () => void;
  /**
   * 桌面版才有券商／更新間隔／雲端 agent 設定。
   * 瀏覽器版（遠端）只留外觀、費率與資料匯出，否則設定鈕被藏起來、外觀也進不去。
   */
  showBrokerSettings?: boolean;
  snapshot: Snapshot | null;
  /** 直接開在某個鑽入頁（「尚未連上行情」橫幅的前往設定 → 券商連線） */
  initialView?: SettingsView;
}

type DrillView = Exclude<SettingsView, 'main'>;

/** 鑽入頁的標題；`local` = 只有桌面版（直連本機後端）才有 */
const VIEWS: Record<DrillView, { title: string; local: boolean }> = {
  connection: { title: '券商連線', local: true },
  tdcc: { title: '集保 e 存摺', local: true },
  binance: { title: '幣安', local: true },
  updates: { title: '更新與背景', local: true },
  cloud: { title: '雲端同步', local: true },
  export: { title: '資料匯出', local: false },
  // 瀏覽器版也看得到（唯讀）：費率存在本機，跟著 snapshot 推上雲
  fees: { title: '手續費率', local: false },
};

/** 主畫面上可以按的列 → 它鑽進哪一頁。返回時焦點回到按下去的那一列 */
type RowKey = ProviderName | 'tdcc' | 'binance' | 'interval' | 'cloud' | 'export' | `fee-${FeeCode}`;
const ROW_VIEW: Record<RowKey, DrillView> = {
  'fee-cathay': 'fees',
  'fee-sinopac': 'fees',
  'fee-fubon': 'fees',
  'fee-default': 'fees',
  sinopac: 'connection',
  fubon: 'connection',
  tdcc: 'tdcc',
  binance: 'binance',
  interval: 'updates',
  cloud: 'cloud',
  export: 'export',
};

const EMPTY_CREDS: Credentials = {
  accountId: '',
  password: '',
  certPath: '',
  certPassword: '',
  apiKey: '',
  secretKey: '',
  save: true,
};

/**
 * 一按就送的設定（更新間隔、行情來源）：依序送、只算最後一次。
 *
 * 那兩排 segmented 是 radiogroup，方向鍵移動就等於選取 —— 鍵盤從「15 分鐘」按到
 * 「1 小時」會連選三次。舊寫法是「送出中就停用整排」，停用會把焦點從剛按的那顆
 * 踢到 body；改成排隊，還沒輪到就已經被更新的選擇蓋掉的那幾次直接不送。
 */
function useLatest() {
  const seq = useRef(0);
  const chain = useRef<Promise<void>>(Promise.resolve());
  return useCallback((task: (isLatest: () => boolean) => Promise<void>) => {
    const mine = ++seq.current;
    const isLatest = () => mine === seq.current;
    chain.current = chain.current.then(() => (isLatest() ? task(isLatest) : undefined)).catch(() => undefined);
  }, []);
}

/** 主畫面「集保 e 存摺」那一列右邊的一句話 */
function tdccStatusText(t: TdccStatus): string {
  switch (t.status) {
    case 'healthy':
      return '已連線';
    case 'awaiting_otp':
      return '等待驗證碼';
    case 'needs_action':
      return '需要重新連線';
    case 'broken':
      return '暫時無法使用';
    default:
      return '未連線';
  }
}

const FOOT_NOTE: Partial<Record<SettingsView, string>> = {
  main: '變更已即時生效',
  updates: '變更已即時生效',
};

/**
 * 設定（設計稿「Modal 2 — 設定」，桌機 620px）。
 *
 * 主畫面照設計稿：主題色系（六個色圓）→ 漲跌色 → 表格密度 → 行情與帳務（兩家券商 ＋
 * 更新間隔）→ 費率（三張唯讀小卡）→ 資料（雲端同步、資料匯出）。設計稿沒畫的舊設定
 * 從列鑽進去（標題左邊 ‹ 返回）：券商連線、更新與背景、雲端同步、資料匯出。
 *
 * 主畫面的設定一按就生效（主題、漲跌色、密度寫 localStorage；間隔、行情來源打後端），
 * 所以操作列只有一顆「完成」。幣安金鑰在鑽入頁填寫、明確按儲存後才生效。
 *
 * 瀏覽器版（`showBrokerSettings = false`）沒有本機後端的 /api/status，行情與帳務、
 * 雲端同步、更新與背景都不出現，也不去問。
 */
export default function SettingsModal({
  onClose,
  onChanged,
  showBrokerSettings = true,
  snapshot,
  initialView = 'main',
}: Props) {
  const isMobile = useIsMobile();
  const allowed = (v: SettingsView) => v === 'main' || !VIEWS[v].local || showBrokerSettings;
  const [view, setView] = useState<SettingsView>(() => (allowed(initialView) ? initialView : 'main'));
  // 返回主畫面時焦點回到哪一列（深連結直接開在鑽入頁時，就是那一頁對應的列）
  const [origin, setOrigin] = useState<RowKey>(() =>
    initialView === 'updates'
      ? 'interval'
      : initialView === 'cloud' || initialView === 'export' || initialView === 'tdcc' || initialView === 'binance'
        ? initialView
        : initialView === 'fees'
          ? 'fee-default'
          : 'sinopac',
  );
  const focusNext = useRef<'back' | RowKey | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [tdcc, setTdcc] = useState<TdccStatus | null>(null);
  const [binanceConfigured, setBinanceConfigured] = useState<boolean | null>(null);
  const [binanceLoading, setBinanceLoading] = useState(true);
  const binanceFormId = `st-binance-${useId().replace(/:/g, '')}`;
  const [binanceFormState, setBinanceFormState] = useState<BinanceFormState>({ busy: false, canSubmit: false });
  const feesFormId = `st-fees-${useId().replace(/:/g, '')}`;
  const [feesFormState, setFeesFormState] = useState<FeesFormState>({ busy: false, canSubmit: false });
  // 費率頁顯示哪一家；儲存後的 snapshot 先放這裡，不等父層重拉就能看到新值
  const [feeCode, setFeeCode] = useState<FeeCode>('default');
  const [savedFees, setSavedFees] = useState<Snapshot['fees'] | null>(null);
  // 父層的 snapshot 換新（含剛存的費率）就以它為準
  useEffect(() => setSavedFees(null), [snapshot?.fees]);
  const [tab, setTab] = useState<ProviderName>('sinopac');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [theme, setTheme] = useState(loadTheme);
  const [appearance, setAppearance] = useState<Appearance>(loadAppearance);
  const [trend, setTrend] = useState<TrendPalette>(loadTrendPalette);
  const holdingAmountsHidden = useHoldingAmountsHidden();
  const [density, setDensity] = useState<Density>(loadDensity);
  const [interval, setIntervalSeconds] = useState<number | null>(null);
  // 行情來源按下去就換，不等 status 重讀回來（送出中不停用那排鈕，見 useLatest）
  const [pendingMode, setPendingMode] = useState<ProviderMode | null>(null);
  const [autostart, setAutostartState] = useState<boolean | null>(null);
  // 自動連線開關按下去就換，不等 status 重讀回來（跟行情來源一樣排隊、只算最後一次）
  const [pendingAutoLogin, setPendingAutoLogin] = useState<Partial<Record<ProviderName, boolean>>>({});
  const [creds, setCreds] = useState<Credentials>(EMPTY_CREDS);
  const onCreds = useCallback((patch: Partial<Credentials>) => setCreds((cur) => ({ ...cur, ...patch })), []);

  const reload = async () => {
    try {
      const s = await api.status();
      setStatus(s);
      // 富邦帳號與憑證路徑只拿得到遮罩值，不預填 —— 留空送出，後端就沿用已存的
      setIntervalSeconds(s.settings.refreshSeconds);
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '讀取狀態失敗' });
    }
    // 集保狀態是另一支端點；舊後端沒有它時只是那一列顯示「—」，不影響其他設定
    try {
      setTdcc(await api.tdccStatus());
    } catch {
      setTdcc(null);
    }
  };

  useEffect(() => {
    // 瀏覽器版沒有本機的 status／autostart，不必問
    if (!showBrokerSettings) return;
    let active = true;
    void reload();
    void getAutostart().then(setAutostartState);
    // 只讀本機金鑰設定狀態，不查詢帳戶或嘗試連線。
    void api.binanceStatus().then((result) => {
      if (active) setBinanceConfigured(result.configured);
    }).catch(() => {
      if (active) setBinanceConfigured(null);
    }).finally(() => {
      if (active) setBinanceLoading(false);
    });
    return () => { active = false; };
    // reload 只讀 setter，掛載時跑一次就好
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showBrokerSettings]);

  // 換頁之後：捲回頂端；鑽進去焦點放在 ‹，返回時回到剛剛按的那一列
  useEffect(() => {
    const target = focusNext.current;
    focusNext.current = null;
    const body = rootRef.current?.closest('.modal-body');
    if (body) body.scrollTop = 0;
    if (!target) return;
    const dialog = rootRef.current?.closest('[role="dialog"]');
    const el =
      target === 'back'
        ? dialog?.querySelector<HTMLElement>('.modal-back')
        : dialog?.querySelector<HTMLElement>(`[data-st-row="${target}"]`);
    el?.focus();
  }, [view]);

  const drill = (row: RowKey) => {
    if (row === 'sinopac' || row === 'fubon') setTab(row);
    if (row.startsWith('fee-')) setFeeCode(row.slice(4) as FeeCode);
    setOrigin(row);
    setMsg(null);
    focusNext.current = 'back';
    setView(ROW_VIEW[row]);
  };

  const back = () => {
    setMsg(null);
    focusNext.current = origin;
    setView('main');
  };

  const pickTheme = (id: string) => {
    setTheme(id);
    applyTheme(id);
    saveTheme(id);
  };

  const pickAppearance = (id: Appearance) => {
    setAppearance(id);
    applyAppearance(id);
    saveAppearance(id);
  };

  const pickTrend = (id: TrendPalette) => {
    setTrend(id);
    applyTrendPalette(id);
    saveTrendPalette(id);
  };

  const pickDensity = (id: Density) => {
    setDensity(id);
    applyDensity(id);
    saveDensity(id);
  };

  const toggleAutostart = async (next: boolean) => {
    const result = await setAutostart(next);
    if (result === null) {
      setMsg({ kind: 'err', text: '瀏覽器模式無法設定開機啟動' });
      return;
    }
    setAutostartState(result);
    setMsg({ kind: 'ok', text: result ? '已設定開機時自動啟動' : '已取消開機自動啟動' });
  };

  const runInterval = useLatest();
  const pickInterval = (seconds: number) => {
    setIntervalSeconds(seconds);
    runInterval(async (isLatest) => {
      try {
        await api.setRefreshSeconds(seconds);
        if (!isLatest()) return;
        await reload();
        onChanged();
        setMsg({ kind: 'ok', text: `自動更新間隔已改為每 ${intervalLabel(seconds)}` });
      } catch (e) {
        if (!isLatest()) return;
        setMsg({ kind: 'err', text: e instanceof Error ? e.message : '設定失敗' });
        await reload();
      }
    });
  };

  const runMode = useLatest();
  const changeMode = (next: ProviderMode) => {
    setPendingMode(next);
    runMode(async (isLatest) => {
      try {
        await api.setProvider(next);
        if (!isLatest()) return;
        await reload();
        onChanged();
      } catch (e) {
        if (isLatest()) setMsg({ kind: 'err', text: e instanceof Error ? e.message : '切換失敗' });
      } finally {
        if (isLatest()) setPendingMode(null);
      }
    });
  };

  const runAutoLogin = useLatest();
  const toggleAutoLogin = (name: ProviderName, next: boolean) => {
    setPendingAutoLogin((cur) => ({ ...cur, [name]: next }));
    runAutoLogin(async (isLatest) => {
      const label = name === 'sinopac' ? '永豐' : '富邦';
      try {
        await api.setProviderAutoLogin(name, next);
        if (!isLatest()) return;
        await reload();
        setMsg({
          kind: 'ok',
          text: next ? `下次開啟 App 時會自動連線${label}` : `已關閉${label}自動連線，之後請在這裡手動登入`,
        });
      } catch (e) {
        if (!isLatest()) return;
        setMsg({ kind: 'err', text: e instanceof Error ? e.message : '設定失敗' });
        await reload();
      } finally {
        if (isLatest()) setPendingAutoLogin({});
      }
    });
  };

  const doLogin = async () => {
    if (busy) return;
    setBusy(true);
    setMsg({ kind: 'info', text: '連線中，可能需要幾秒…' });
    try {
      const r =
        tab === 'fubon'
          ? await api.loginFubon({
              accountId: creds.accountId,
              password: creds.password || undefined,
              certPath: creds.certPath,
              certPassword: creds.certPassword,
              save: creds.save,
            })
          : await api.loginSinopac({
              apiKey: creds.apiKey || undefined,
              secretKey: creds.secretKey || undefined,
              save: creds.save,
            });
      setMsg({ kind: r.ok ? 'ok' : 'err', text: r.message });
      setCreds((cur) => ({ ...cur, password: '', secretKey: '' }));
      await reload();
      onChanged();
    } catch (e) {
      setMsg({
        kind: 'err',
        text: e instanceof Error && e.message === TIMEOUT_MESSAGE
          ? '券商連線逾時；後端可能仍在嘗試連線。請稍後查看狀態，勿重複登入。'
          : e instanceof Error ? e.message : '登入失敗',
      });
    } finally {
      setBusy(false);
    }
  };

  const doLogout = async () => {
    // aria-disabled 不會擋住點擊，所以兩個條件都要自己擋（跟 doLogin 一樣）
    if (busy || !status?.providers[tab]?.logged_in) return;
    setBusy(true);
    try {
      await api.logoutProvider(tab);
      await reload();
      onChanged();
      setMsg({ kind: 'info', text: '已登出' });
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '登出失敗' });
    } finally {
      setBusy(false);
    }
  };

  const doRestartBrokerBackend = async () => {
    if (busy) return;
    setBusy(true);
    setMsg({ kind: 'info', text: '正在重啟本機服務…' });
    try {
      await restartLocalBackend();
      await reload();
      onChanged();
      setMsg({ kind: 'ok', text: '本機服務已重啟，永豐自動登入暫停到下次開啟 App；現在可以手動登入測試。' });
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '重啟本機服務失敗' });
    } finally {
      setBusy(false);
    }
  };

  // 主畫面的券商列：status 還沒回來前先用 snapshot 帶的連線狀態，不要一開就一片「讀取中」
  const conn = status ?? snapshot?.connection ?? null;
  const mode: ProviderMode = pendingMode ?? conn?.provider ?? 'auto';
  const shownInterval = interval ?? snapshot?.refreshSeconds ?? null;
  const fees = savedFees ?? snapshot?.fees;
  const cloud = cloudSummary(status?.cloud);
  const autoLogin: Partial<Record<ProviderName, boolean>> = {
    sinopac: pendingAutoLogin.sinopac ?? status?.settings.sinopac.autoLogin,
    fubon: pendingAutoLogin.fubon ?? status?.settings.fubon.autoLogin,
  };

  const done = (
    <Dialog.Close asChild>
      <button type="button" className="btn primary">
        完成
      </button>
    </Dialog.Close>
  );

  const note = FOOT_NOTE[view];
  let footer: ReactNode = (
    <>
      {note && <span className="footer-note">{note}</span>}
      {done}
    </>
  );
  if (view === 'export' || view === 'tdcc') {
    // 匯出、集保頁各自有操作按鈕，底下不重複放「完成」；
    // 關閉用標題的 ×、返回用 ‹
    footer = undefined;
  } else if (view === 'fees' && showBrokerSettings) {
    footer = (
      <button type="submit" form={feesFormId} className="btn primary" disabled={!feesFormState.canSubmit}>
        {feesFormState.busy ? '儲存中…' : '儲存'}
      </button>
    );
  } else if (view === 'binance') {
    footer = (
      <button type="submit" form={binanceFormId} className="btn primary" disabled={!binanceFormState.canSubmit}>
        {binanceFormState.busy ? '儲存中…' : '儲存'}
      </button>
    );
  } else if (view === 'connection') {
    const current = status?.providers[tab];
    footer = (
      <>
        {tab === 'sinopac' && current?.restartRequired && (
          <button type="button" className="btn" onClick={() => void doRestartBrokerBackend()} aria-disabled={busy || undefined}>
            重啟本機服務
          </button>
        )}
        {/* 兩顆都用 aria-disabled（不是 disabled）：登入要跑幾秒到十幾秒，真的
            disabled 會讓焦點在 busy 前後被丟掉。停用的樣子由 CSS 負責，點擊由
            doLogin／doLogout 開頭的 guard 擋。 */}
        <button
          type="button"
          className="btn danger"
          onClick={() => void doLogout()}
          aria-disabled={busy || !current?.logged_in || undefined}
        >
          登出
        </button>
        <span className="grow" />
        <button type="button" className="btn primary" onClick={() => void doLogin()} aria-disabled={busy || undefined}>
          {busy ? '連線中…' : '登入 / 重新連線'}
        </button>
      </>
    );
  }

  const main = (
    <div className="st-main">
      <Section label="主題色系">
        {(id) => (
          <div className="st-swatches" role="group" aria-labelledby={id}>
            {THEMES.map((t) => (
              <button
                key={t.id}
                type="button"
                className="st-swatch"
                style={{ '--sw': t.swatch } as CSSProperties}
                aria-pressed={theme === t.id}
                aria-label={t.label}
                title={t.label}
                onClick={() => pickTheme(t.id)}
              />
            ))}
          </div>
        )}
      </Section>

      <Section label="外觀模式">
        {(id) => (
          <FormSegmented
            aria-labelledby={id}
            options={APPEARANCES.map((a) => ({ value: a.id, label: a.label }))}
            value={appearance}
            onChange={pickAppearance}
            className="st-seg"
          />
        )}
      </Section>

      <Section label="漲跌色">
        {(id) => (
          <FormSegmented
            aria-labelledby={id}
            options={TREND_PALETTES.map((p) => ({ value: p.id, label: p.label, sub: p.hint }))}
            value={trend}
            onChange={pickTrend}
            className="st-seg"
          />
        )}
      </Section>

      {/* 持股的市值與未實現損益金額遮起來，損益只留 %（只是畫面遮罩，跟「隱藏總資產」的眼睛各自獨立） */}
      <Section label="持股金額">
        {(id) => (
          <FormSegmented<'show' | 'pct'>
            aria-labelledby={id}
            options={[
              { value: 'show', label: '顯示金額', sub: '市值與損益照常顯示' },
              { value: 'pct', label: '只看 %', sub: '遮住市值、損益金額與股數' },
            ]}
            value={holdingAmountsHidden ? 'pct' : 'show'}
            onChange={(v) => setHoldingAmountsHidden(v === 'pct')}
            className="st-seg"
          />
        )}
      </Section>

      {/* 表格密度只管桌機表格的列高；手機列高固定（density.ts），那裡不給這個選項 */}
      {!isMobile && (
        <Section label="表格密度">
          {(id) => (
            <FormSegmented
              aria-labelledby={id}
              options={DENSITIES.map((d) => ({ value: d.id, label: d.label }))}
              value={density}
              onChange={pickDensity}
              className="st-seg"
            />
          )}
        </Section>
      )}

      {!showBrokerSettings && snapshot?.capabilities?.remoteSyncTools && <Section label="Windows 同步端">
        {() => <Notice msg={{ kind: 'info', text: '行情、永豐庫存與成交、幣安、銀行帳戶與信用卡、集保對帳由 Windows 執行。請保持 Windows 的 MyWallet 開啟；券商／幣安金鑰、銀行登入與 OTP、首次帳戶綁定請在 Windows 設定。' }} />}
      </Section>}
      {showBrokerSettings && (
        <Section label="行情與帳務">
          {(id) => (
            <List labelledBy={id}>
              {PROVIDERS.map((p) => {
                const st = conn?.providers?.[p.code];
                return (
                  <DrillRow
                    key={p.code}
                    rowKey={p.code}
                    name={p.name}
                    dot={st?.logged_in ? 'live' : 'off'}
                    status={providerStatusText(st, p.code, mode, isMobile)}
                    onClick={() => drill(p.code)}
                  />
                );
              })}
              <DrillRow
                rowKey="binance"
                name="幣安"
                dot={binanceConfigured ? 'live' : 'off'}
                status={binanceLoading ? null : binanceConfigured === null ? '—' : binanceConfigured ? '已設定' : '尚未設定'}
                onClick={() => drill('binance')}
              />
              <DrillRow
                rowKey="tdcc"
                name="集保 e 存摺"
                dot={tdcc?.status === 'healthy' ? 'live' : 'off'}
                status={tdcc ? tdccStatusText(tdcc) : status ? '—' : null}
                statusTone={tdcc?.status === 'needs_action' || tdcc?.status === 'broken' ? 'warn' : undefined}
                onClick={() => drill('tdcc')}
              />
              <DrillRow
                rowKey="interval"
                name="更新間隔"
                muted
                value={shownInterval ? intervalLabel(shownInterval) : '—'}
                onClick={() => drill('interval')}
              />
            </List>
          )}
        </Section>
      )}

      <Section label="費率">
        {(id) => (
          <List labelledBy={id}>
            {FEE_ROWS.map((r) => (
              <DrillRow
                key={r.code}
                rowKey={`fee-${r.code}`}
                name={r.name}
                muted={r.code === 'default'}
                value={fees ? feeSummary(feeProfileOf(fees, r.code)) : '—'}
                onClick={() => drill(`fee-${r.code}`)}
              />
            ))}
            <KvRow name="證交稅" mono>
              {TAX_TEXT.stock} · {TAX_TEXT.etf}
            </KvRow>
          </List>
        )}
      </Section>

      <Section label="資料">
        {(id) => (
          <List labelledBy={id}>
            {showBrokerSettings && (
              <DrillRow
                rowKey="cloud"
                name="雲端同步"
                muted
                status={status ? cloud.text : null}
                statusTone={cloud.tone === 'err' ? 'err' : cloud.tone === 'warn' ? 'warn' : undefined}
                onClick={() => drill('cloud')}
              />
            )}
            <DrillRow rowKey="export" name="資料匯出" muted onClick={() => drill('export')} />
          </List>
        )}
      </Section>
    </div>
  );

  let body: ReactNode = main;
  if (view === 'connection') {
    body = (
      <ConnectionView
        status={status}
        mode={mode}
        tab={tab}
        onTab={setTab}
        onMode={(m) => void changeMode(m)}
        creds={creds}
        onCreds={onCreds}
        autoLogin={autoLogin}
        onAutoLogin={toggleAutoLogin}
      />
    );
  } else if (view === 'fees') {
    body = (
      <FeesView
        code={feeCode}
        fees={fees ?? undefined}
        editable={showBrokerSettings}
        formId={feesFormId}
        onState={setFeesFormState}
        onSaved={(snap) => {
          setSavedFees(snap.fees);
          onChanged();
        }}
      />
    );
  } else if (view === 'binance') {
    body = <BinanceView formId={binanceFormId} onState={setBinanceFormState} onChanged={setBinanceConfigured} />;
  } else if (view === 'tdcc') {
    body = (
      <TdccView
        status={tdcc}
        onChanged={(next) => {
          setTdcc(next);
          onChanged();
        }}
      />
    );
  } else if (view === 'updates') {
    body = (
      <UpdatesView
        // 用跟主畫面那列同一個值：status 還沒回來（或讀不到）時照 snapshot 的間隔，
        // 不然整排會是停用又沒有選中的狀態，連改都改不了
        interval={shownInterval}
        onInterval={(s) => void pickInterval(s)}
        autostart={autostart}
        onAutostart={(next) => void toggleAutostart(next)}
      />
    );
  } else if (view === 'cloud') {
    body = <CloudView cloud={status?.cloud} />;
  } else if (view === 'export') {
    body = <DataExportPanel snapshot={snapshot} />;
  }

  return (
    <Modal
      title={
        view === 'main'
          ? '設定'
          : view === 'fees'
            ? `${FEE_ROWS.find((r) => r.code === feeCode)?.name ?? ''}手續費率`
            : VIEWS[view].title
      }
      maxWidth={620}
      className={cx('st-modal', `st-modal--${view}`)}
      onBack={view === 'main' ? undefined : back}
      backLabel="返回設定"
      onClose={onClose}
      footer={footer}
    >
      <div ref={rootRef} className="st-body">
        {msg && <Notice msg={msg} />}
        {body}
      </div>
    </Modal>
  );
}
