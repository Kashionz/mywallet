import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { api, TIMEOUT_MESSAGE } from '../../api';
import { restartLocalBackend } from '../../backendRestart';
import type { ProviderMode, ProviderName, Snapshot, StatusResponse, TdccStatus } from '../../types';
import type { SettingsView } from '../../modalTypes';
import { intervalLabel } from '../../format';
import {
  THEMES,
  TREND_PALETTES,
  APPEARANCES,
  applyAppearance,
  applyTheme,
  applyTrendPalette,
  withThemeTransition,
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
import DataExportPanel from '../DataExportPanel';
import { FormSegmented, TextInput, cx } from '../form';
import {
  DEFAULT_DISPLAY_NAME,
  DISPLAY_NAME_INPUT_ID,
  DISPLAY_NAME_MAX,
  pickImageFile,
  removeAvatar,
  setAvatar,
  setDisplayName,
  undoRemoveAvatar,
  useAvatar,
  useCanUndoAvatar,
  useDisplayNameInput,
} from '../../displayName';
import Avatar from '../shell/Avatar';
import AvatarCropper from './AvatarCropper';
import ConnectionView, { type Credentials } from './ConnectionView';
import UpdatesView from './UpdatesView';
import CloudView from './CloudView';
import TdccView from './TdccView';
import BinanceView, { type BinanceFormState } from './BinanceView';
import FeesView, { type FeeDraft, type FeesFormState } from './FeesView';
import { Notice, NoticeSlot, ReadFail, SettingGroup, SettingRow, type Msg, type ReadState } from './parts';
import { FEE_ROWS, brokerLine, cloudSummary, feesLine, type FeeCode } from './settingsText';
import { MobileAppearance, MobileHead, MobileIndex, MobileProfile, type IndexItem } from './MobileSettings';
import ChoiceCards, { AppearanceArt, DensityArt, TrendArt } from './ChoiceCards';
import { SectionIcon } from './icons';

interface Props {
  /**
   * 目前的分類。`null` = 手機的分類清單（桌機沒有清單這一層，當成「外觀」）。
   * id 沿用舊設定 Modal 的 `SettingsView`：`main` 是外觀（舊的主畫面）。
   */
  view: SettingsView | null;
  onView: (view: SettingsView | null) => void;
  /** 手機：分類清單左上的 ‹，離開設定回到原本那一頁 */
  onExit: () => void;
  /** 改了會影響 snapshot 的設定（行情來源、登入、更新間隔、費率）之後重拉 */
  onChanged: () => void;
  /**
   * 桌面版才有券商／集保／幣安／更新／雲端同步。
   * 瀏覽器版（遠端）只留外觀、手續費（唯讀）與資料匯出。
   */
  showBrokerSettings?: boolean;
  snapshot: Snapshot | null;
}

type Tone = 'err' | 'warn';

/** 分類的順序與名稱；`local` = 只有桌面版（直連本機後端）才有 */
const SECTIONS: readonly { id: SettingsView; nav: string; title: string; local: boolean }[] = [
  { id: 'main', nav: '外觀', title: '外觀', local: false },
  { id: 'connection', nav: '券商連線', title: '券商連線', local: true },
  { id: 'tdcc', nav: '集保', title: '集保 e 存摺', local: true },
  { id: 'binance', nav: '幣安', title: '幣安', local: true },
  // 瀏覽器版也看得到（唯讀）：費率存在本機，跟著 snapshot 推上雲
  { id: 'fees', nav: '手續費', title: '手續費率', local: false },
  { id: 'cloud', nav: '雲端同步', title: '雲端同步', local: true },
  { id: 'updates', nav: '更新', title: '更新與背景', local: true },
  { id: 'export', nav: '資料匯出', title: '資料匯出', local: false },
];

/** 桌機：分類標題底下的一句話；沒寫的那幾頁內容自己就有開場白。手機的頁首已經是分類名，直接看內容 */
const SECTION_DESC: Partial<Record<SettingsView, string>> = {
  main: '存在這台裝置，按下去立即生效。',
  connection: '行情來源，以及永豐、富邦的登入。',
  tdcc: '一次登入，帶進交割戶的銀行餘額與各券商庫存。',
  binance: '用唯讀 API Key 同步幣安現貨，金鑰只存在本機。',
  fees: '記帳試算與持股賣出估算用的費率，每家券商一組。',
  updates: '自動更新間隔與背景常駐，變更立即生效。',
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
 * 一按就送的設定（更新間隔、行情來源、自動連線）：依序送、只算最後一次。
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

/** 集保那個分類旁邊的一句話 */
function tdccStatusText(t: TdccStatus): string {
  switch (t.status) {
    case 'healthy':
      return '已連線';
    case 'awaiting_otp':
      return '等待驗證碼';
    case 'needs_action':
      return '需要重新登入';
    case 'broken':
      return '暫時無法使用';
    default:
      return '未連線';
  }
}

/**
 * 設定（2026-12 改版：從 Modal 改成整頁，跟 Monarch／Copilot／macOS 設定一樣）。
 *
 * 桌機：左邊分類清單、右邊那個分類的內容，每一類是平鋪的髮絲線列（左名稱＋說明、右控制項）。
 * 手機：設定首頁（個人區＋分組清單，MobileSettings.tsx）→ 點進去是那一類，左上圓鈕返回。
 *
 * 行為跟舊 Modal 一樣：外觀一按就生效（寫 localStorage）；間隔、行情來源、自動連線
 * 一按就打後端（排隊、只送最後一次）；券商登入、幣安金鑰、費率要明確按鈕才送。
 *
 * 瀏覽器版（`showBrokerSettings = false`）沒有本機後端的 /api/status：券商、集保、
 * 幣安、更新、雲端同步這幾類不出現，也不去問。
 */
export default function SettingsPage({ view, onView, onExit, onChanged, showBrokerSettings = true, snapshot }: Props) {
  const isMobile = useIsMobile();
  const sections = SECTIONS.filter((s) => !s.local || showBrokerSettings);
  const allowed = (v: SettingsView) => sections.some((s) => s.id === v);
  // 桌機沒有清單這一層；要開的分類這個環境沒有（瀏覽器版的券商連線）就退回外觀
  const current: SettingsView | null = view && allowed(view) ? view : isMobile && view === null ? null : 'main';
  const meta = current ? SECTIONS.find((s) => s.id === current)! : null;

  // 換分類之後焦點去哪：手機點進去 → 返回鈕；手機返回清單 → 剛剛那一列
  const focusNext = useRef<'back' | 'profile' | SettingsView | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // 手機的「名稱與頭貼」自己一頁（桌機在外觀裡）。只有設定首頁點得進去，不是一個分類，
  // 所以不放進 SettingsView；App 換了分類就以分類為準
  const [profileOpen, setProfileOpen] = useState(false);
  const page: SettingsView | 'profile' | null = current ?? (profileOpen ? 'profile' : null);

  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [tdcc, setTdcc] = useState<TdccStatus | null>(null);
  const [binanceConfigured, setBinanceConfigured] = useState<boolean | null>(null);
  const [binanceLoading, setBinanceLoading] = useState(true);
  const binanceFormId = `st-binance-${useId().replace(/:/g, '')}`;
  const [binanceFormState, setBinanceFormState] = useState<BinanceFormState>({ busy: false, canSubmit: false });
  const feesFormId = `st-fees-${useId().replace(/:/g, '')}`;
  const [feesFormState, setFeesFormState] = useState<FeesFormState>({ busy: false, canSubmit: false });
  // 手續費顯示哪一家；儲存後的 snapshot 先放這裡，不等父層重拉就能看到新值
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
  const displayName = useDisplayNameInput();
  const avatar = useAvatar();
  const canUndoAvatar = useCanUndoAvatar();
  // 選好的圖片（object URL）：開著裁切視窗
  const [cropSrc, setCropSrc] = useState<string | null>(null);
  const closeCrop = () => {
    if (cropSrc) URL.revokeObjectURL(cropSrc);
    setCropSrc(null);
  };
  const [density, setDensity] = useState<Density>(loadDensity);
  const [interval, setIntervalSeconds] = useState<number | null>(null);
  // 行情來源按下去就換，不等 status 重讀回來（送出中不停用那排鈕，見 useLatest）
  const [pendingMode, setPendingMode] = useState<ProviderMode | null>(null);
  const [autostart, setAutostartState] = useState<boolean | null>(null);
  // 自動連線開關按下去就換，不等 status 重讀回來（跟行情來源一樣排隊、只算最後一次）
  const [pendingAutoLogin, setPendingAutoLogin] = useState<Partial<Record<ProviderName, boolean>>>({});
  const [creds, setCreds] = useState<Credentials>(EMPTY_CREDS);
  // 手機：改到一半的費率，每一家各留一份；儲存成功才清掉那一家的
  const [feeDrafts, setFeeDrafts] = useState<Partial<Record<FeeCode, FeeDraft>>>({});
  const onFeeDraft = useCallback(
    (code: FeeCode, draft: FeeDraft | undefined) => setFeeDrafts((cur) => (cur[code] === draft ? cur : { ...cur, [code]: draft })),
    [],
  );
  // 手機：操作結果放進底部操作列的這一格（見 Notice）
  const [noticeSlot, setNoticeSlot] = useState<HTMLElement | null>(null);
  // 「還在讀」跟「讀不到」分開記。讀不到是持續的狀態，不放在 msg（那是操作結果，換頁就清掉）
  const [statusRead, setStatusRead] = useState<{ state: ReadState; text: string }>({ state: 'loading', text: '' });
  const [tdccState, setTdccState] = useState<ReadState>('loading');
  const onCreds = useCallback((patch: Partial<Credentials>) => setCreds((cur) => ({ ...cur, ...patch })), []);

  const reload = async () => {
    try {
      const s = await api.status();
      setStatus(s);
      // 富邦帳號與憑證路徑只拿得到遮罩值，不預填 —— 留空送出，後端就沿用已存的
      setIntervalSeconds(s.settings.refreshSeconds);
      savedInterval.current = s.settings.refreshSeconds;
      setStatusRead({ state: 'ok', text: '' });
    } catch (e) {
      const text = e instanceof Error ? e.message : '讀取狀態失敗';
      setStatusRead({ state: 'error', text });
      if (!isMobile) setMsg({ kind: 'err', text });
    }
    // 集保狀態是另一支端點；舊後端沒有它時只是那一類顯示「—」，不影響其他設定
    try {
      setTdcc(await api.tdccStatus());
      setTdccState('ok');
    } catch {
      setTdcc(null);
      setTdccState('error');
    }
  };

  useEffect(() => {
    // 瀏覽器版沒有本機的 status／autostart，不必問
    if (!showBrokerSettings) return;
    let active = true;
    void reload();
    void getAutostart().then(setAutostartState);
    // 只讀本機金鑰設定狀態，不查詢帳戶或嘗試連線。
    void api
      .binanceStatus()
      .then((result) => {
        if (active) setBinanceConfigured(result.configured);
      })
      .catch(() => {
        if (active) setBinanceConfigured(null);
      })
      .finally(() => {
        if (active) setBinanceLoading(false);
      });
    return () => {
      active = false;
    };
    // reload 只讀 setter，掛載時跑一次就好
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showBrokerSettings]);

  // 換分類：上一類的訊息不帶過去，內容捲回頂端；手機再把焦點放好
  const lastView = useRef(page);
  const scrollerOf = () => rootRef.current?.closest<HTMLElement>('.wb-main, .mx-main');
  // 手機設定首頁離開時捲到哪：返回時還原，剛剛點的那一列才會在原本的位置
  const indexTop = useRef(0);
  useLayoutEffect(() => {
    if (lastView.current === page) return;
    lastView.current = page;
    setMsg(null);
    const scroller = scrollerOf();
    if (scroller) scroller.scrollTop = page === null ? indexTop.current : 0;
    const target = focusNext.current;
    focusNext.current = null;
    if (!target) return;
    const el =
      target === 'back'
        ? rootRef.current?.querySelector<HTMLElement>('.mx-set-back')
        : rootRef.current?.querySelector<HTMLElement>(`[data-st-row="${target}"]`);
    el?.focus(page === null ? { preventScroll: true } : undefined);
  }, [page]);

  const select = (next: SettingsView) => {
    if (isMobile) {
      focusNext.current = 'back';
      indexTop.current = scrollerOf()?.scrollTop ?? 0;
    }
    onView(next);
  };

  const backToList = () => {
    focusNext.current = page;
    setProfileOpen(false);
    if (current) onView(null);
  };

  const openProfile = () => {
    focusNext.current = 'back';
    indexTop.current = scrollerOf()?.scrollTop ?? 0;
    setProfileOpen(true);
  };

  const pickAvatar = () =>
    pickImageFile(
      (file) => setCropSrc(URL.createObjectURL(file)),
      (text) => setMsg({ kind: 'err', text }),
    );

  // 手機不用整頁的 View Transition：它播的 0.28 秒裡整頁接不到點擊，而這一頁就是拿來一個接一個
  // 點著比較的。底色的柔和過渡交給 CSS（settings.css），隨時可以被下一次點擊打斷
  const recolor = isMobile ? (update: () => void) => update() : withThemeTransition;

  const pickTheme = (id: string) => {
    setTheme(id);
    recolor(() => applyTheme(id));
    saveTheme(id);
  };

  const pickAppearance = (id: Appearance) => {
    setAppearance(id);
    recolor(() => applyAppearance(id));
    saveAppearance(id);
  };

  const pickTrend = (id: TrendPalette) => {
    setTrend(id);
    recolor(() => applyTrendPalette(id));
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
  // 後端確認過的間隔。寫不進去時退回這個值，不靠重讀 —— 後端斷線時重讀也會失敗，
  // 畫面就會停在一個根本沒存進去的間隔
  const savedInterval = useRef<number | null>(null);
  const pickInterval = (seconds: number) => {
    setIntervalSeconds(seconds);
    runInterval(async (isLatest) => {
      try {
        await api.setRefreshSeconds(seconds);
        savedInterval.current = seconds;
        if (!isLatest()) return;
        await reload();
        onChanged();
        setMsg({ kind: 'ok', text: `自動更新間隔已改為每 ${intervalLabel(seconds)}` });
      } catch (e) {
        if (!isLatest()) return;
        const reason = e instanceof Error ? e.message : '設定失敗';
        if (isMobile) {
          const back = savedInterval.current ?? snapshot?.refreshSeconds ?? null;
          setIntervalSeconds(back);
          setMsg({ kind: 'err', text: back ? `沒有改成，仍是每 ${intervalLabel(back)}（${reason}）` : reason });
        } else {
          setMsg({ kind: 'err', text: reason });
        }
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
    setMsg({ kind: 'info', text: '連線中，可能需要幾秒…', wait: true });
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
        text:
          e instanceof Error && e.message === TIMEOUT_MESSAGE
            ? '券商連線逾時；後端可能仍在嘗試連線。請稍後查看狀態，勿重複登入。'
            : e instanceof Error
              ? e.message
              : '登入失敗',
      });
    } finally {
      setBusy(false);
    }
  };

  const doLogout = async () => {
    // aria-disabled 不會擋住點擊，所以兩個條件都要自己擋（跟 doLogin 一樣）
    if (busy || !tabStatus?.logged_in) return;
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
    setMsg({ kind: 'info', text: '正在重啟本機服務…', wait: true });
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

  // status 還沒回來前先用 snapshot 帶的連線狀態，不要一開就一片「讀取中」
  const conn = status ?? snapshot?.connection ?? null;
  // 手機：登出能不能按，跟畫面上那張券商卡看同一份
  const tabStatus = (isMobile ? conn : status)?.providers?.[tab];
  const mode: ProviderMode = pendingMode ?? conn?.provider ?? 'auto';
  const shownInterval = interval ?? snapshot?.refreshSeconds ?? null;
  const fees = savedFees ?? snapshot?.fees;
  const cloud = cloudSummary(status?.cloud);
  const autoLogin: Partial<Record<ProviderName, boolean>> = {
    sinopac: pendingAutoLogin.sinopac ?? status?.settings.sinopac.autoLogin,
    fubon: pendingAutoLogin.fubon ?? status?.settings.fubon.autoLogin,
  };

  /**
   * 每一類旁邊的狀態（舊主畫面那幾列右邊的字）。手機清單照列出來；桌機分類清單
   * 只在要注意時點一個燈（雲端連續失敗、集保要重登）。null = 還在讀。
   */
  const sectionStatus = (id: SettingsView): { text?: string | null; value?: string; tone?: Tone } => {
    switch (id) {
      case 'connection': {
        if (!conn?.providers) return { text: null };
        const any = Object.values(conn.providers).some((p) => p?.logged_in);
        return { text: any ? '已登入' : '未連線' };
      }
      case 'tdcc':
        return {
          text: tdcc ? tdccStatusText(tdcc) : tdccState === 'error' ? '讀不到' : null,
          tone: tdcc?.status === 'needs_action' || tdcc?.status === 'broken' ? 'warn' : undefined,
        };
      case 'binance':
        return {
          text: binanceLoading ? null : binanceConfigured === null ? '讀不到' : binanceConfigured ? '已設定' : '尚未設定',
        };
      case 'cloud':
        return {
          text: status ? cloud.text : statusRead.state === 'error' ? '讀不到' : null,
          tone: !status ? undefined : cloud.tone === 'err' ? 'err' : cloud.tone === 'warn' ? 'warn' : undefined,
        };
      case 'updates':
        return { value: shownInterval ? intervalLabel(shownInterval) : '—' };
      default:
        return {};
    }
  };

  const cropper = cropSrc && (
    <AvatarCropper
      src={cropSrc}
      onCancel={closeCrop}
      onDone={(dataUrl) => {
        if (!setAvatar(dataUrl)) setMsg({ kind: 'err', text: '這張圖片存不進這台電腦（空間不足），這次開著的期間先用著。' });
        closeCrop();
      }}
    />
  );

  const remoteNote = !showBrokerSettings && snapshot?.capabilities?.remoteSyncTools && (
    <SettingGroup title="Windows 同步端">
      <Notice
        pinned
        msg={{
          kind: 'info',
          text: '行情、永豐庫存與成交、幣安、銀行帳戶與信用卡、集保對帳由 Windows 執行。請保持 Windows 的 MyWallet 開啟；券商／幣安金鑰、銀行登入與 OTP、首次帳戶綁定請在 Windows 設定。',
        }}
      />
    </SettingGroup>
  );

  const appearancePane = isMobile ? (
    <>
      <MobileAppearance
        theme={theme}
        onTheme={pickTheme}
        appearance={appearance}
        onAppearance={pickAppearance}
        trend={trend}
        onTrend={pickTrend}
        snapshot={snapshot}
      />
      {remoteNote}
    </>
  ) : (
    <>
      <SettingGroup title="帳號">
        <SettingRow label="頭貼">
          {(id, desc) => (
            <div className="stp-avatar-ctrl" role="group" aria-labelledby={id} aria-describedby={desc}>
              <Avatar size="xl" />
              <button
                type="button"
                className="pill"
                onClick={pickAvatar}
              >
                {avatar ? '更換圖片' : '選擇圖片'}
              </button>
              {avatar && (
                <button type="button" className="pill" onClick={removeAvatar}>
                  移除
                </button>
              )}
              {!avatar && canUndoAvatar && (
                <button type="button" className="pill" onClick={undoRemoveAvatar}>
                  復原剛移除的頭貼
                </button>
              )}
            </div>
          )}
        </SettingRow>
        <SettingRow label="顯示名稱">
          {(id, desc) => (
            <TextInput
              id={DISPLAY_NAME_INPUT_ID}
              className="stp-name-input"
              aria-labelledby={id}
              aria-describedby={desc}
              value={displayName}
              maxLength={DISPLAY_NAME_MAX}
              placeholder={DEFAULT_DISPLAY_NAME}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          )}
        </SettingRow>
      </SettingGroup>

      {cropper}

      <SettingGroup title="顏色">
        <SettingRow label="主題色系" desc="按鈕、選取與連結的顏色">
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
        </SettingRow>
        <SettingRow label="外觀模式" desc="跟著系統，或固定淺色、深色">
          {(id, desc) => (
            <ChoiceCards
              aria-labelledby={id}
              aria-describedby={desc}
              options={APPEARANCES.map((a) => ({ value: a.id, label: a.label, icon: <AppearanceArt mode={a.id} /> }))}
              value={appearance}
              onChange={pickAppearance}
            />
          )}
        </SettingRow>
        <SettingRow label="漲跌色" desc="損益與漲跌用的紅綠">
          {(id, desc) => (
            <ChoiceCards
              aria-labelledby={id}
              aria-describedby={desc}
              options={TREND_PALETTES.map((p) => ({
                value: p.id,
                label: p.label,
                sub: p.hint,
                icon: <TrendArt />,
                // 卡片上的 K 棒用這個選項自己的紅綠（深色模式換亮版，見 16-settings.css）
                style: {
                  '--tu-l': p.up,
                  '--td-l': p.down,
                  '--tu-d': p.darkUp,
                  '--td-d': p.darkDown,
                } as CSSProperties,
              }))}
              value={trend}
              onChange={pickTrend}
            />
          )}
        </SettingRow>
      </SettingGroup>

      {/* 表格密度只管桌機表格的列高；手機列高固定（density.ts），那裡沒有這個選項 */}
      <SettingGroup title="表格">
        <SettingRow label="表格密度" desc="桌機表格的列高">
          {(id, desc) => (
            <ChoiceCards
              aria-labelledby={id}
              aria-describedby={desc}
              options={DENSITIES.map((d) => ({
                value: d.id,
                label: d.label,
                icon: <DensityArt gap={d.id === 'comfortable' ? 4 : d.id === 'compact' ? 0 : 2} />,
              }))}
              value={density}
              onChange={pickDensity}
            />
          )}
        </SettingRow>
      </SettingGroup>

      {/* 持股的市值與未實現損益金額遮起來，損益只留 %（只是畫面遮罩，跟「隱藏總資產」的眼睛各自獨立） */}
      <SettingGroup title="隱私">
        <SettingRow label="持股金額">
          {(id, desc) => (
            <FormSegmented<'show' | 'pct'>
              aria-labelledby={id}
              aria-describedby={desc}
              options={[
                { value: 'show', label: '顯示金額' },
                { value: 'pct', label: '只看 %' },
              ]}
              value={holdingAmountsHidden ? 'pct' : 'show'}
              onChange={(v) => setHoldingAmountsHidden(v === 'pct')}
              className="st-seg"
            />
          )}
        </SettingRow>
      </SettingGroup>

      {remoteNote}
    </>
  );

  // 操作列的鈕：手機是整寬大鈕、黏在畫面底部
  const btn = {
    plain: isMobile ? 'mx-set-btn' : 'pill',
    danger: isMobile ? 'mx-set-btn is-danger' : 'pill danger',
    primary: isMobile ? 'mx-set-btn is-primary' : 'pill primary',
  };
  const grow = !isMobile && <span className="grow" />;
  // 手機用 aria-disabled：剛按下的鈕一送出就 disabled 的話焦點會掉到 body。點了由表單自己的 canSubmit 擋
  const off = (no: boolean) => (isMobile ? { 'aria-disabled': no || undefined } : { disabled: no });

  let pane: ReactNode = null;
  let actions: ReactNode = null;
  if (current === 'main') {
    pane = appearancePane;
  } else if (current === 'connection') {
    const cur = tabStatus;
    pane = (
      <ConnectionView
        status={status}
        conn={isMobile ? conn : status}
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
    actions = (
      <>
        {tab === 'sinopac' && cur?.restartRequired && (
          <button
            type="button"
            className={btn.plain}
            onClick={() => void doRestartBrokerBackend()}
            aria-disabled={busy || undefined}
          >
            重啟本機服務
          </button>
        )}
        {/* 兩顆都用 aria-disabled（不是 disabled）：登入要跑幾秒到十幾秒，真的
            disabled 會讓焦點在 busy 前後被丟掉。停用的樣子由 CSS 負責，點擊由
            doLogin／doLogout 開頭的 guard 擋。 */}
        <button
          type="button"
          className={btn.danger}
          onClick={() => void doLogout()}
          aria-disabled={busy || !cur?.logged_in || undefined}
        >
          登出
        </button>
        {grow}
        <button type="button" className={btn.primary} onClick={() => void doLogin()} aria-disabled={busy || undefined}>
          {busy ? '連線中…' : '登入 / 重新連線'}
        </button>
      </>
    );
  } else if (current === 'fees') {
    const feeOptions = FEE_ROWS.map((r) => ({
      value: r.code,
      label: feeDrafts[r.code] ? <>{r.name}<span className="mx-set-unsaved"><span className="visually-hidden">（未儲存）</span></span></> : r.name,
    }));
    pane = (
      <>
        {isMobile ? (
          <FormSegmented<FeeCode> aria-label="券商" options={feeOptions} value={feeCode} onChange={setFeeCode} className="mx-set-fee-seg" />
        ) : (
          <SettingGroup>
            <SettingRow label="券商" desc="沒列出的券商都用「其他券商」">
              {(id, desc) => (
                <FormSegmented<FeeCode>
                  aria-labelledby={id}
                  aria-describedby={desc}
                  options={feeOptions}
                  value={feeCode}
                  onChange={setFeeCode}
                  className="st-seg stp-fee-seg"
                />
              )}
            </SettingRow>
          </SettingGroup>
        )}
        <FeesView
          key={isMobile ? feeCode : undefined}
          saved={isMobile ? feeDrafts[feeCode] : undefined}
          onDraft={isMobile ? onFeeDraft : undefined}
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
      </>
    );
    // 手機：費率還沒讀到就沒有東西可存，不留一顆停用的鈕
    if (showBrokerSettings && (!isMobile || fees)) {
      actions = (
        <>
          {grow}
          <button type="submit" form={feesFormId} className={btn.primary} {...off(!feesFormState.canSubmit)}>
            {feesFormState.busy ? '儲存中…' : '儲存'}
          </button>
        </>
      );
    }
  } else if (current === 'binance') {
    pane = <BinanceView formId={binanceFormId} onState={setBinanceFormState} onChanged={setBinanceConfigured} />;
    actions = (
      <>
        {grow}
        <button type="submit" form={binanceFormId} className={btn.primary} {...off(!binanceFormState.canSubmit)}>
          {binanceFormState.busy ? '儲存中…' : '儲存'}
        </button>
      </>
    );
  } else if (current === 'tdcc') {
    pane = (
      <TdccView
        status={tdcc}
        state={tdccState}
        onRetry={reload}
        onChanged={(next) => {
          setTdcc(next);
          onChanged();
        }}
      />
    );
  } else if (current === 'updates') {
    pane = (
      <UpdatesView
        // 用跟分類清單同一個值：status 還沒回來（或讀不到）時照 snapshot 的間隔，
        // 不然整排會是停用又沒有選中的狀態，連改都改不了
        interval={shownInterval}
        onInterval={(s) => void pickInterval(s)}
        autostart={autostart}
        onAutostart={(next) => void toggleAutostart(next)}
      />
    );
  } else if (current === 'cloud') {
    pane = <CloudView cloud={status?.cloud} state={statusRead.state} onRetry={reload} />;
  } else if (current === 'export') {
    pane = <DataExportPanel snapshot={snapshot} />;
  }

  const desc = current ? SECTION_DESC[current] : undefined;
  const notice = msg && <Notice msg={msg} />;

  if (isMobile) {
    const items: IndexItem[] = sections.filter((s) => s.id !== 'main').map((s) => {
      const st = sectionStatus(s.id);
      const broker = brokerLine(conn);
      switch (s.id) {
        case 'connection':
          return { id: s.id, name: s.nav, status: broker.text, alert: broker.alert };
        case 'fees':
          return { id: s.id, name: s.nav, status: feesLine(fees) };
        case 'updates':
          return { id: s.id, name: s.nav, status: shownInterval ? `每 ${intervalLabel(shownInterval)}` : '—' };
        case 'export':
          return { id: s.id, name: s.nav, status: 'CSV 或 JSON 檔' };
        default:
          // 雲端短暫斷線會自己重試、使用者沒有事可做：只有連續失敗或版本落後才浮上來
          return { id: s.id, name: s.nav, status: st.text ?? null, alert: s.id === 'cloud' ? st.tone === 'err' : Boolean(st.tone) };
      }
    });
    // 這幾頁的內容靠 /api/status；雲端同步自己會講讀不到
    const usesStatus = !meta ? !profileOpen : meta.id === 'connection' || meta.id === 'updates';
    const readFail = statusRead.state === 'error' && usesStatus && <ReadFail text={statusRead.text} onRetry={reload} />;
    const bar = (
      <div className={cx('mx-set-acts', !actions && 'is-bare')}>
        <div className="mx-set-msg" ref={setNoticeSlot} />
        {actions}
      </div>
    );
    return (
      <NoticeSlot value={noticeSlot}>
      <div ref={rootRef} className="mx-set">
        <MobileHead
          title={meta ? meta.title : profileOpen ? '名稱與頭貼' : '設定'}
          backLabel={page ? '返回設定' : '離開設定'}
          onBack={page ? backToList : onExit}
        />
        {meta ? (
          <div key={meta.id} className={cx('mx-set-body', `is-${meta.id}`)}>
            {notice}
            {readFail}
            {pane}
            {/* 匯出頁自己有一條操作列 */}
            {meta.id !== 'export' && bar}
          </div>
        ) : profileOpen ? (
          <div className="mx-set-body">
            {notice}
            <MobileProfile avatar={avatar} canUndo={canUndoAvatar} onPick={pickAvatar} onRemove={removeAvatar} onUndo={undoRemoveAvatar} />
            {cropper}
            {bar}
          </div>
        ) : (
          <MobileIndex
            items={items}
            theme={theme}
            appearance={appearance}
            snapshot={snapshot}
            onOpen={select}
            onProfile={openProfile}
            notice={<>{notice}{readFail}</>}
          />
        )}
      </div>
      </NoticeSlot>
    );
  }

  const content = meta && (
    <div key={meta.id} className={cx('stp-body', `stp-body--${meta.id}`)}>
      <header className="stp-head">
        <h2 className="stp-title">{meta.title}</h2>
        {desc && <p className="stp-desc">{desc}</p>}
      </header>
      {notice}
      <div className="stp-pane">{pane}</div>
      {actions && <div className="stp-actions">{actions}</div>}
    </div>
  );

  return (
    <div ref={rootRef} className="stp">
      <nav className="stp-nav" aria-label="設定分類">
        {sections.map((s) => {
          const tone = sectionStatus(s.id).tone;
          return (
            <button
              key={s.id}
              type="button"
              className="stp-nav-item"
              data-st-row={s.id}
              aria-current={s.id === current ? 'page' : undefined}
              // 燈本身是裝飾，名稱裡講出來（跟側欄的「設定（雲端同步異常）」同一個寫法）
              aria-label={tone ? `${s.nav}（${tone === 'err' ? '異常' : '需要注意'}）` : undefined}
              onClick={() => select(s.id)}
            >
              <SectionIcon id={s.id} />
              <span className="t">{s.nav}</span>
              {tone && <span className={`stp-nav-dot is-${tone}`} aria-hidden="true" />}
            </button>
          );
        })}
      </nav>
      {content}
    </div>
  );
}
