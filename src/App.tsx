import { startTransition, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, AuthError, ConflictError, exchangeMobileCode } from './api';
import type { Snapshot } from './types';
import { isoStamp } from './format';
import LoginScreen from './components/LoginScreen';
import { loadView, saveView } from './prefs';
import {
  firstSub,
  ledgerNeeds,
  normalizeView,
  subsFor,
  viewKey,
  type Group,
  type LedgerId,
  type SubId,
  type View,
} from './nav';
import { groupShell, mobileHero } from './selectors/shell';
import { flowReady, flowRows } from './selectors/cashflow';
import { trendSeries } from './selectors/history';
import { DEFAULT_HOLD_SORT, nextSort, type HoldSort, type HoldSortKey } from './selectors/holdings';
import { useBrokerInfo } from './brokers';
import { GroupScreen, groupMenu } from './pages/routes';
import { askVia } from './pages/pageActions';
import NoticeToast from './components/shell/NoticeToast';
import Rail from './components/shell/Rail';
import SubNav, { type ConnState } from './components/shell/SubNav';
import MobileHero from './components/shell/MobileHero';
import MobileTabBar from './components/shell/MobileTabBar';
import AnimatedNumber from './components/AnimatedNumber';
import { HoldingMasked } from './components/TotalsPrivacy';
import { useHoldingAmountsHidden } from './privacy';
import ModalHost from './components/ModalHost';
import PageTransition from './components/PageTransition';
import { useIsMobile } from './hooks/useMediaQuery';
import { useScrollMemory } from './hooks/useScrollMemory';
import { useLedger } from './hooks/useLedger';
import { LEDGER_LABELS } from './hooks/ledgerStatus';
import { useHistory } from './hooks/useHistory';
import { useFlowMonth } from './state/flowMonth';
import { clearAuthToken, ensureAuthUnlocked, getAuthToken, parseAuthCallbackUrl, setAuthToken, takeOAuthVerifier } from './authToken';
import { isCloudShell } from './cloudShell';
import { restartLocalBackend } from './backendRestart';
import { remoteJob } from './remoteSync';
import type { Ledgers, PageProps, Pending, ScreenProps } from './pages/types';

/** 開機寬限期：這段時間內連不上後端只說「連線中」，不亮紅字 */
const BOOT_GRACE_MS = 10_000;
/** 第一份 snapshot 回來之前的重試間隔（最後一個之後一直用它） */
const BOOT_RETRY_MS = [500, 1_000, 2_000, 4_000, 5_000];

/**
 * 外殼：snapshot 的取得與輪詢、兩層導覽、橫幅、子分頁切換、modal 掛載。
 *
 * 桌機是三欄工作台（58px 窄軌 ＋ 236px 第二層清單 ＋ 內容），手機是
 * hero ＋ segmented 子頁 ＋ 底部 4 tab。兩者共用同一個 `view`（群組／子分頁），
 * 只是子分頁清單不同 —— 換斷點時由 `normalizeView` 對到另一份清單。
 *
 * **每一頁自己的畫面與狀態住在 `pages/` 底下**，各流水帳的載入共用
 * `hooks/useLedger`，要載哪幾本由 `nav.ledgerNeeds()` 決定。這裡只留
 * 「所有分頁都需要」的東西 —— 判斷標準是：加一個新子分頁時要不要動到它。
 */
export default function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 只有雲端會走到這裡；桌面版直連本機後端，沒有身分這回事
  const [needLogin, setNeedLogin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(0);
  const [view, setView] = useState<View>(loadView);
  const isMobile = useIsMobile();
  // 收支群組正在看的月（流水與分類共用）。手機 hero 要講同一個月
  const [flowMonth] = useFlowMonth();
  const [modal, setModal] = useState<Pending>(null);
  // 殼層層級的一行提示（存完一筆交易之類），幾秒後自己消失
  const [notice, setNotice] = useState<{ id: number; text: string } | null>(null);
  const notify = useCallback((text: string) => setNotice({ id: Date.now(), text }), []);
  const clearNotice = useCallback(() => setNotice(null), []);
  const timer = useRef<number | null>(null);

  // 使用者選的位置可能是另一個斷點才有的子分頁（例如桌機的「目標偏離」），
  // 這裡對到目前這份清單。`view` 本身不改：拉回桌機時還會回到原本那一頁。
  const shown = normalizeView(view, isMobile);

  // pull 是 useCallback([])，closure 裡的 snap 會是舊的，所以用 ref 帶著
  const canBrokerRef = useRef(true);
  // 雲端推送連續失敗超過 30 分鐘 —— 由後端判定，前端只負責顯示那顆紅點
  const [cloudAlert, setCloudAlert] = useState(false);

  // 目前畫面上那一份（pull 是 useCallback([])，要比 version 只能靠 ref）
  const snapRef = useRef<Snapshot | null>(null);
  /**
   * 寫入結果套用了幾次。輪詢的請求在寫入之前就發出、寫入之後才回來時，帶回的是
   * **寫入前**的持倉 —— 直接套上去會把剛存的數字蓋回舊的（雲端還會把 version
   * 退回去，下一次寫入就 409）。pull 記下發出當下的值，回來時變了就丟掉。
   */
  const writeSeq = useRef(0);
  // 正在等的 snapshot 請求（輪詢不疊上去：後端卡住時不會一直多開請求）
  const inFlight = useRef(0);
  const [restarting, setRestarting] = useState(false);
  // 「立即更新」或樂觀鎖衝突正在重抓全部的流水帳
  const reloadingAll = useRef(false);
  // 後端回答了幾次（不管資料有沒有套用）—— 「後端回來了」的訊號，給讀取失敗的帳重抓用。
  // 不看 updatedAt：同一毫秒內兩次、或時鐘被固定時，時間戳不會變
  const [answered, setAnswered] = useState(0);

  const applySnap = (s: Snapshot) => {
    snapRef.current = s;
    setSnap(s);
    setError(null);
    setUpdatedAt(Date.now() / 1000);
    canBrokerRef.current = s.capabilities?.brokerActions ?? true;
  };

  /** 寫入端點回來的完整快照（頁面、modal、同步都走這個） */
  const apply = (s: Snapshot) => {
    writeSeq.current += 1;
    applySnap(s);
  };

  const pull = useCallback(async (force = false) => {
    const seq = writeSeq.current;
    inFlight.current += 1;
    try {
      // 雲端沒有 /api/refresh —— 它每次請求都重算，重抓 snapshot 就是最新的。
      // 「強制更新」在那邊的意思本來就只有「再問一次」。
      const next = force && canBrokerRef.current ? await api.refresh() : await api.snapshot();
      setNeedLogin(false);
      setAnswered((n) => n + 1);
      const cur = snapRef.current;
      const stale =
        writeSeq.current !== seq || (next.version != null && cur?.version != null && next.version < cur.version);
      if (stale) {
        // 後端是活的（錯誤可以收掉），但這份是寫入前的舊資料：留著畫面上那一份
        setError(null);
        return;
      }
      applySnap(next);
    } catch (e) {
      if (e instanceof AuthError) {
        setNeedLogin(true);
        return;
      }
      setError(e instanceof ApiError ? e.message : '讀取資料時發生錯誤');
    } finally {
      inFlight.current -= 1;
    }
  }, []);

  // 能力由後端宣告，不是前端偵測環境。舊版本機後端不回傳 capabilities，
  // 視為「什麼都能做」。
  const canBroker = snap?.capabilities?.brokerActions ?? true;
  const brokerRestartRequired = snap?.connection.providers.sinopac?.restartRequired === true;

  // Shioaji 的原生 login 逾時後仍在行程內重試，只有結束後端才停得掉。重啟會中斷
  // 後端手上進行中的事（銀行查詢、等驗證碼），所以不自動做：橫幅講清楚，讓使用者按。
  const restartBackend = useCallback(async () => {
    if (restarting) return;
    setRestarting(true);
    try {
      await restartLocalBackend();
      notify('本機服務已重啟，永豐自動登入暫停到下次開啟 App');
      void pull();
    } catch (e) {
      notify(e instanceof Error ? e.message : '重啟本機服務失敗');
    } finally {
      setRestarting(false);
    }
  }, [restarting, notify, pull]);
  // 還沒有 snapshot（載入中、後端沒回應）時不知道能不能寫 —— 先當不能，不然唯讀的
  // 遠端會先閃一下「記一筆」再消失，後端掛掉時也不該邀人記帳
  const canEdit = snap ? (snap.capabilities?.edit ?? true) : false;
  // 遠端：這裡連不到券商，但可以下指令請本機去同步（指令佇列）。
  // 跟 canBroker 是兩件事 —— 舊後端沒有這個欄位，視為不支援。
  const canRemoteSync = snap?.capabilities?.remoteSync ?? false;
  const fresh = snap?.freshness;

  // 流水帳不跟 snapshot 一起回來 —— 目前畫面（子分頁 ∪ 群組 ∪ 開著的 modal）
  // 需要的才抓。用 hasSnap 而不是 snap 本身，避免輪詢換 snapshot 時重複請求。
  const hasSnap = Boolean(snap);
  const needs = ledgerNeeds(shown, modal?.kind ?? null);
  const on = (id: LedgerId) => hasSnap && needs.has(id);

  const trades = useLedger(LEDGER_LABELS.trades, (signal) => api.trades(0, '', signal), on('trades'));
  const expenses = useLedger(LEDGER_LABELS.expenses, (signal) => api.expenses(0, {}, signal), on('expenses'));
  const incomes = useLedger(LEDGER_LABELS.incomes, (signal) => api.incomes(0, '', signal), on('incomes'));
  const recurringExpenses = useLedger(
    LEDGER_LABELS.recurringExpenses,
    (signal) => api.recurringExpenses(0, '', signal),
    on('recurringExpenses'),
  );
  const fx = useLedger(LEDGER_LABELS.fx, (signal) => api.fxTransfers(0, signal), on('fx'));
  const repayments = useLedger(LEDGER_LABELS.repayments, (signal) => api.liabilities(0, signal), on('repayments'));
  const dividends = useLedger(LEDGER_LABELS.dividends, (signal) => api.dividends(0, '', signal), on('dividends'));
  const rewards = useLedger(LEDGER_LABELS.rewards, (signal) => api.dividendRewards(signal), on('rewards'));

  // 本月收支（淨流入、分類、筆數）：四本帳合成一份。任一本還沒回來就是 null，
  // 殼層顯示「—」而不是一個少算了一本的數字。
  // 匯率依**內容**換：每次輪詢的 snapshot 都是新物件，拿 `snap.fx.rates` 當依賴
  // 會讓整份流水每 15 秒重建一次（下游拿 flow 做 memo 的也跟著全部失效）。
  const ratesKey = snap ? JSON.stringify(snap.fx.rates) : '';
  const fxRates = useMemo<Record<string, number> | undefined>(
    () => (ratesKey ? (JSON.parse(ratesKey) as Record<string, number>) : undefined),
    [ratesKey],
  );
  const flow = useMemo(() => {
    const books = {
      expenses: expenses.data,
      incomes: incomes.data,
      recurringExpenses: recurringExpenses.data,
      repayments: repayments.data,
    };
    return flowReady(books) ? flowRows(books, fxRates) : null;
  }, [expenses.data, incomes.data, recurringExpenses.data, repayments.data, fxRates]);

  const ledgers: Ledgers = {
    trades,
    expenses,
    incomes,
    recurringExpenses,
    fx,
    repayments,
    dividends,
    rewards,
  };

  // 資金群組選中的帳戶（第二層側欄與「帳戶」子分頁共用）。存 id 不存索引 ——
  // 帳戶會被新增刪除。null = 第一個。
  const [cashId, setCashId] = useState<string | null>(null);

  // 持股表的排序。總覽／投資的持股表與手機共用一份，切子分頁不重置
  // （刻意不存 localStorage，重開 App 回預設的市值降序）。
  const [holdSort, setHoldSort] = useState<HoldSort>(DEFAULT_HOLD_SORT);
  const onHoldSort = (key: HoldSortKey) => setHoldSort((cur) => nextSort(cur, key));
  const brokerInfo = useBrokerInfo();

  // 原生殼 deep link 只攜帶一次性登入碼；verifier 始終留在 App。
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      if (!(await isCloudShell())) return;
      if (cancelled) return;
      // 冷啟已有 token 時，裝置驗證成功前不能讀取資料。
      if (getAuthToken()) {
        const ok = await ensureAuthUnlocked();
        if (cancelled) return;
        if (!ok) {
          clearAuthToken();
          setNeedLogin(true);
          // 繼續註冊回呼，使用者重新登入後仍能在本次執行完成 PKCE 交換。
        }
      }
      try {
        const { onOpenUrl } = await import('@tauri-apps/plugin-deep-link');
        if (cancelled) return;
        const dispose = await onOpenUrl((urls) => { void (async () => {
          for (const url of urls) {
            if (cancelled) return;
            const parsed = parseAuthCallbackUrl(url);
            if (!parsed) continue;
            const verifier = takeOAuthVerifier(parsed.state);
            if (!verifier) {
              setError('登入狀態不符，請再試一次');
              continue;
            }
            try {
              const token = await exchangeMobileCode(parsed.code, parsed.state, verifier);
              if (cancelled) return;
              setAuthToken(token);
            } catch (error) {
              if (cancelled) return;
              setError(error instanceof Error ? error.message : '登入失敗，請再試一次');
              continue;
            }
            setNeedLogin(false);
            void pull(true);
          }
        })(); });
        if (cancelled) dispose();
        else unlisten = dispose;
      } catch {
        // 非 iOS 建置或 plugin 未裝
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [pull]);

  // 首次載入 + 依後端設定的秒數輪詢
  useEffect(() => {
    void pull();
  }, [pull]);

  const goto = (next: View) => {
    setView(next);
    saveView(next);
  };

  /*
   * 換頁之後，焦點要是掉到 body（按的是內容裡的「看明細 →」這種會跟著舊頁消失的
   * 連結）就放到新頁的內容區，鍵盤使用者不用從頁首重新 Tab 過來。窄軌、tab bar
   * 的鈕還在畫面上，焦點本來就留在它們身上，不動。第一次載入不動。
   */
  const mainRef = useRef<HTMLElement | null>(null);
  const shownKey = viewKey(shown);
  const lastKey = useRef(shownKey);
  useEffect(() => {
    if (lastKey.current === shownKey) return;
    lastKey.current = shownKey;
    // 等分頁的 chunk 載完、舊頁拿掉（Suspense ＋ 淡入）
    const id = window.setTimeout(() => {
      const el = document.activeElement;
      if (!el || el === document.body) mainRef.current?.focus({ preventScroll: true });
    }, 250);
    return () => window.clearTimeout(id);
  }, [shownKey]);
  // 換群組一律回到第一個子分頁（桌機窄軌、手機底部 tab 都一樣）
  const gotoGroup = (group: Group) => goto({ group, sub: firstSub(group, isMobile) });
  const gotoSub = (sub: SubId) => goto({ group: shown.group, sub });

  /**
   * 樂觀鎖衝突：提示後重拉 snapshot 與目前畫面載入中的流水帳，不自動重送。
   * 回傳 true 表示已處理，呼叫端不要再當一般錯誤往上丟。
   *
   * 重載清單跟載入清單是同一份（`needs`），不會有某一本漏掉。
   */
  const handleConflict = async (e: unknown): Promise<boolean> => {
    if (!(e instanceof ConflictError)) return false;
    window.alert(e.message || '資料已被其他地方更新，畫面已重新整理，請再試一次');
    reloadingAll.current = true;
    try {
      await pull();
      await Promise.all([...needs].map((id) => ledgers[id].reload()));
    } finally {
      reloadingAll.current = false;
    }
    return true;
  };

  const activeProvider = snap?.connection.activeProvider ?? null;
  const refreshSeconds = snap?.refreshSeconds ?? 15;

  useEffect(() => {
    // 第一份 snapshot 回來之前由下面的開機重試負責
    if (!hasSnap) return;
    // 尚未連上任何行情來源時（例如 App 剛啟動、券商還在登入）先用短間隔重試，
    // 否則間隔設成 30 分鐘就得枯等半小時才會發現已經連上了
    const secs = !activeProvider ? 15 : refreshSeconds;

    if (timer.current) window.clearInterval(timer.current);
    timer.current = window.setInterval(() => {
      // 上一輪還沒回來（後端卡住）就不再疊一個
      if (inFlight.current === 0) void pull();
    }, Math.max(5, secs) * 1000);
    return () => {
      if (timer.current) window.clearInterval(timer.current);
    };
  }, [activeProvider, hasSnap, refreshSeconds, pull]);

  /*
   * 開機：Tauri 視窗一開就在，Python 後端還在載入（FastAPI ＋ 券商 SDK 要幾秒）。
   * 第一份 snapshot 回來之前用短間隔重試（0.5／1／2／4 秒，之後每 5 秒），不要
   * 等一整個輪詢間隔；頭 BOOT_GRACE_MS 內連不上是正常的，橫幅講「連線中」
   * 而不是紅字。
   */
  const [booting, setBooting] = useState(true);
  useEffect(() => {
    const id = window.setTimeout(() => setBooting(false), BOOT_GRACE_MS);
    return () => window.clearTimeout(id);
  }, []);
  useEffect(() => {
    if (hasSnap || needLogin) return;
    let cancelled = false;
    let attempt = 0;
    let id = 0;
    const schedule = () => {
      const delay = BOOT_RETRY_MS[Math.min(attempt, BOOT_RETRY_MS.length - 1)]!;
      attempt += 1;
      id = window.setTimeout(async () => {
        if (cancelled) return;
        if (inFlight.current === 0) await pull();
        if (!cancelled) schedule();
      }, delay);
    };
    schedule();
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, [hasSnap, needLogin, pull]);
  // 還在開機寬限期、而且真的還沒有資料：連不上不算錯（後端還在起來）
  const connecting = !snap && booting;

  // 系統匣選單的「立即更新」會在視窗裡派這個事件
  useEffect(() => {
    const onTrayRefresh = () => void pull(true);
    window.addEventListener('mywallet:refresh', onTrayRefresh);
    return () => window.removeEventListener('mywallet:refresh', onTrayRefresh);
  }, [pull]);

  // 雲端推送的健康狀況。跟持倉無關，所以不跟著 snapshot 走 —— 五分鐘問一次
  // 就夠了，那顆紅點的門檻本來就是 30 分鐘。
  useEffect(() => {
    if (!canBroker) return; // 瀏覽器版沒有 /api/status，也沒有 agent 可言
    const ask = async () => {
      try {
        setCloudAlert(Boolean((await api.status()).cloud?.alert));
      } catch {
        /* 這只是指示燈，問不到就當作沒事 */
      }
    };
    void ask();
    const id = window.setInterval(() => void ask(), 300_000);
    return () => window.clearInterval(id);
  }, [canBroker]);

  /**
   * 「立即更新」：snapshot ＋ 目前畫面載入中的流水帳（跟樂觀鎖衝突重載同一份
   * `needs`）。群組層級的帳在切子分頁時一直是 active、不會自己重抓 —— 讀失敗
   * 過一次的話，不重載就只能離開群組再回來才會好。
   */
  const manualRefresh = async () => {
    setBusy(true);
    reloadingAll.current = true;
    try {
      if (!canBroker && snap?.capabilities?.remoteSyncTools) {
        if (snap.freshness?.agent === 'offline') throw new ApiError('Windows 同步端目前離線，請開啟 Windows 的 MyWallet 後再更新行情');
        await remoteJob('quotes.refresh', {}, notify);
      }
      await Promise.all([pull(true), ...[...needs].map((id) => ledgers[id].reload())]);
    } catch (e) {
      notify(e instanceof Error ? e.message : '更新失敗');
    } finally {
      reloadingAll.current = false;
      setBusy(false);
    }
  };

  /*
   * 後端回來了（snapshot 又拉得到）：讀取失敗過的流水帳跟著重抓。不然橫幅消失、
   * 燈號轉綠，頁面上卻還掛著「無法連線到後端」，而且沒有一顆鈕能讓它好起來。
   */
  const needsRef = useRef(needs);
  needsRef.current = needs;
  const ledgersRef = useRef(ledgers);
  ledgersRef.current = ledgers;
  useEffect(() => {
    // 「立即更新」／衝突重載自己就會重抓全部的帳，這裡再抓一次只會把它們的請求中止重來
    if (!answered || reloadingAll.current) return;
    for (const id of needsRef.current) {
      const ledger = ledgersRef.current[id];
      if (ledger.error) void ledger.reload();
    }
  }, [answered]);

  const conn = snap?.connection;
  const active = conn?.activeProvider ?? null;
  const live = Boolean(active);
  const historyRevision = snap
    ? [
        fresh?.quotesAt ?? '',
        snap.stocks.map((stock) => `${stock.symbol}:${stock.quoteDate ?? ''}:${stock.price}`).join('|'),
      ].join('::')
    : '';

  // 淨資產的 90 天變化（總覽 hero 的第二個 KPI）。走勢圖換區間是它自己的事。
  // 只在總覽群組抓：historyRevision 每次報價更新都會換，不擋的話在別的群組
  // 也會每 15 秒多打一次 /api/history。離開時保留上一份，回來再重抓。
  const history90 = useHistory(90, historyRevision, hasSnap && shown.group === 'overview');
  const hideHoldingAmounts = useHoldingAmountsHidden();
  const trend90 = useMemo(
    () => (history90.data ? trendSeries(history90.data.points, '90D') : null),
    [history90.data],
  );

  // 全部用選擇性存取。雲端在 agent 還沒推過任何東西之前，connection 是一份
  // 預設值（providers 是空物件）—— 直接 conn.providers.fubon.sdk_installed
  // 會丟 TypeError，整頁會變空白。
  const anySdk = Boolean(
    conn?.providers?.fubon?.sdk_installed || conn?.providers?.sinopac?.sdk_installed,
  );

  // 連線指示。雲端要講的是「本機那台在不在」，不是「這裡有沒有裝 SDK」——
  // 遠端顯示「未安裝 SDK」是完全看不懂的訊息。
  // 還沒有 snapshot：後端根本還沒回答，什麼 SDK 都不知道 —— 不能說「未安裝 SDK」
  let connState: ConnState = !snap ? 'off' : live ? 'live' : anySdk ? 'warn' : 'off';
  let connLabel = !snap
    ? error && !connecting
      ? '後端未連線'
      : '連線中…'
    : live
      ? `${(active && conn?.providers?.[active]?.label) || active}行情`
      : anySdk
        ? '未連線'
        : '未安裝 SDK';

  if (fresh) {
    if (fresh.agent === 'offline') {
      connState = 'off';
      connLabel = '本機未連線';
    } else if (fresh.basis === 'cost') {
      connState = 'warn';
      connLabel = '本機無行情';
    } else {
      connState = 'live';
    }
  }
  const connTitle = conn?.message ? `${connLabel} · ${conn.message}` : connLabel;

  const ask = askVia(setModal);

  // 每一頁都要的那一包。加新子分頁時只要接這個介面就好。
  const pageProps: PageProps = {
    snap,
    canEdit,
    canBroker,
    canRemoteSync,
    apply,
    open: setModal,
    ask,
    handleConflict,
    goto,
  };

  // 換子頁時把捲動位置換成那一頁自己的（同一個容器裝不同的內容）。
  // **要在下面的 early return 之前**：hook 放在它後面的話，session 過期（401）
  // 那一次重畫少跑一個 hook，React 直接丟「Rendered fewer hooks than expected」，
  // 整個畫面變成錯誤邊界，登入畫面出不來。
  const mobileScroll = useScrollMemory<HTMLElement>(`${shown.group}/${shown.sub}`);
  // 手機的 <main>：捲動記憶 ＋ 換頁後放焦點的目標（callback 要穩定，不然每次重畫都重接）
  const mobileMainRef = useCallback(
    (el: HTMLElement | null) => {
      mobileScroll(el);
      mainRef.current = el;
    },
    [mobileScroll],
  );

  if (needLogin) return <LoginScreen error={error} />;

  const openSettings = () => setModal({ kind: 'settings' });
  // 窄軌 ＋／手機 FAB：記一筆（交易／消費兩個分頁，預設交易）
  const openRecord = canEdit ? () => setModal({ kind: 'record', tab: 'trade' }) : undefined;

  const now = new Date();
  const shell = groupShell(
    shown.group,
    snap,
    {
      trades: trades.data,
      dividends: dividends.data,
      rewards: rewards.data,
      incomes: incomes.data,
      recurringExpenses: recurringExpenses.data,
      repayments: repayments.data,
      flow,
      failed: { rewards: Boolean(rewards.error), incomes: Boolean(incomes.error) },
    },
    now,
    brokerInfo,
    { hideHoldingAmounts },
  );

  // 選中的帳戶被刪掉（或還沒選過）時退回第一個
  const selectedCashId =
    (cashId && snap?.cash.some((c) => c.id === cashId) ? cashId : snap?.cash[0]?.id) ?? null;
  const asides = shell.asides.map((section) => ({
    title: section.title,
    empty: section.empty,
    items: section.items.map((item) =>
      item.cashId
        ? {
            ...item,
            selected: item.cashId === selectedCashId,
            onClick: () => {
              setCashId(item.cashId!);
              if (shown.sub !== 'accounts') goto({ group: 'funds', sub: 'accounts' });
            },
          }
        : item,
    ),
  }));

  /*
   * 橫幅放在兩個**一直掛著**的 live region 裡（錯誤 assertive、其餘 polite）：
   * 要先有容器、內容後來才塞進去，螢幕報讀器才會唸。不然後端半途掛掉時畫面上
   * 多了一條紅字，非視覺使用者卻完全不知道數字停了。只用 aria-live、不掛
   * role=alert／status —— 空的容器不該在無障礙樹裡多出兩個「狀態」地標。
   */
  const errorBanner = error && !connecting;
  const banners = (
    <>
      <div className="wb-live" aria-live="assertive">
        {errorBanner && (
          <div className="banner err">
            <span className="grow">{error}</span>
            <button type="button" className="pill sm" onClick={() => void pull()}>
              重試
            </button>
          </div>
        )}

        {/* 雲端版本落後。後端沒問題時**根本不會回這個欄位**，所以這裡不需要
            任何判斷 —— 有值就是真的該去部署了。

            用 err 樣式而不是一般橫幅：這條的後果是「存進去的欄位會不見」，
            跟「報價舊了」不是同一個等級。 */}
        {snap?.schemaDrift && (
          <div className="banner err">
            <span className="grow">{snap.schemaDrift.message}</span>
          </div>
        )}
      </div>

      <div className="wb-live" aria-live="polite">
        {/* 開機寬限期：後端還在起來，連不上是正常的 */}
        {!snap && connecting && error && (
          <div className="banner info">
            <span className="grow">正在連線後端…</span>
          </div>
        )}

        {/* 雲端：新鮮度由伺服器判定，前端只挑文案。
            三條各自獨立 —— 「數字是估算的」「聯絡不上本機」「匯率是備援值」
            是三個不同的問題，不該壓成一個 stale 布林。

            刻意沒有「報價很舊」這一條：台股 13:30 收盤，晚上看到 20 小時前的
            報價是正常的。心跳還在跳就代表本機也拿不到更新的價。 */}
        {!error && fresh && (
          <>
            {fresh.basis === 'cost' && (
              <div className="banner">
                <span className="grow">
                  本機目前沒有行情來源，市值以成本價估算，未實現損益會顯示為 0。
                </span>
              </div>
            )}
            {fresh.agent === 'offline' && (
              <div className="banner">
                <span className="grow">
                  桌面同步目前離線，行情最後更新於 {isoStamp(fresh.quotesAt)}。
                </span>
              </div>
            )}
            {fresh.rates === 'fallback' && (
              <div className="banner">
                <span className="grow">
                  匯率為離線備援值，外幣現金僅供參考。
                  {fresh.missingRates.length > 0 &&
                    `查不到 ${fresh.missingRates.join('、')} 的匯率，那幾筆以 1:1 計算。`}
                </span>
              </div>
            )}
          </>
        )}

        {canBroker && brokerRestartRequired && (
          <div className="banner">
            <span className="grow">
              永豐 SDK 連線卡住，背景仍在重試。重啟本機服務可以停止它，但會中斷正在進行的銀行查詢。
            </span>
            <button type="button" className="pill sm" disabled={restarting} onClick={() => void restartBackend()}>
              {restarting ? '重啟中…' : '重啟本機服務'}
            </button>
          </div>
        )}

        {/* 桌面版：直連本機，沒有新鮮度的問題，但要講「還沒連上行情」 */}
        {!error && !fresh && snap && !live && (
          <div className="banner">
            <span className="grow">尚未連上行情，以成本價估算中。{conn?.message}</span>
            {/* 直接開在「券商連線」那一頁（舊設定預設就停在行情連線） */}
            <button
              type="button"
              className="pill sm"
              onClick={() => setModal({ kind: 'settings', view: 'connection' })}
            >
              前往設定
            </button>
          </div>
        )}
      </div>
    </>
  );

  // 子分頁要的整包：PageProps ＋ App 持有、跨子分頁要記得住的狀態
  const screenProps: ScreenProps = {
    ...pageProps,
    sub: shown.sub,
    isMobile,
    ledgers,
    flow,
    historyRevision,
    history90,
    trend90,
    holdSort,
    onHoldSort,
    cashId: selectedCashId,
    onCashId: setCashId,
    reloadSnapshot: pull,
    onError: setError,
    notify,
  };

  // Suspense 在外、淡入在內：第一次進到還沒載過的分頁時，淡入要播在真正的內容上，
  // 不是播在「載入分頁中…」那行字上（內容載完再硬切進來）
  // 後端從一開始就連不上（過了開機寬限期）：流水帳根本不會去抓（要等 snapshot），
  // 頁面上的「讀取中…」是假的 —— 換成一行實話，橫幅講原因
  const page =
    !snap && error && !connecting ? (
      <div className="wb-empty wb-wait">等待後端連線…</div>
    ) : (
      <Suspense fallback={<div className="empty">載入分頁中…</div>}>
        <PageTransition routeKey={viewKey(shown)}>
          <GroupScreen group={shown.group} {...screenProps} />
        </PageTransition>
      </Suspense>
    );

  const modals = (
    <ModalHost
      modal={modal}
      snap={snap}
      canBroker={canBroker}
      canEdit={canEdit}
      // 對話框轉開對話框（個股明細 → 記一筆）用 transition：新的那個第一次打開時 chunk
      // 還在載，一般更新會讓 Suspense 先把舊的藏起來 —— 焦點掉到 body，新的就不知道
      // 關掉後要回哪裡（useReturnFocus）。transition 讓舊的留著直到新的畫好。
      open={(next) => startTransition(() => setModal(next))}
      close={() => setModal(null)}
      apply={apply}
      handleConflict={handleConflict}
      reloadSnapshot={pull}
      notify={notify}
      trades={trades}
      fx={fx}
      repayments={repayments}
      dividends={dividends}
      rewards={rewards}
      expenses={expenses}
      incomes={incomes}
      recurringExpenses={recurringExpenses}
    />
  );

  // 固定收支沒有月份（看的是規則與本期），hero 回到本月
  const mobileHeroData = mobileHero(shown.group, snap, now, {
    trend90,
    flow,
    flowMonth: shown.sub === 'recurring' ? undefined : flowMonth,
    hideHoldingAmounts,
  });
  // 投資群組的總額就是持股市值：設定「持股只看 %」時跟著遮
  const maskGroupTotal = (node: ReactNode) =>
    shown.group === 'invest' ? <HoldingMasked>{node}</HoldingMasked> : node;
  // 手機沒有 hero 右上的動作鈕列，設計稿沒畫的既有入口收在 ⋯
  const mobileMore = groupMenu(shown.group, screenProps);
  const skipLink = (
    <a className="skip-link" href="#main">
      跳到內容
    </a>
  );
  const mobileShell = (
    <div className="m-app">
      {skipLink}
      <MobileHero
        eyebrow={mobileHeroData.eyebrow}
        big={
          mobileHeroData.big === null ? (
            '—'
          ) : (
            // key：換群組／換月份是「另一個數字」，直接顯示；同一個數字被輪詢更新才 count-up
            maskGroupTotal(
              <AnimatedNumber
                key={mobileHeroData.eyebrow}
                value={mobileHeroData.big}
                signed={mobileHeroData.bigSigned}
              />,
            )
          )
        }
        kpis={mobileHeroData.kpis}
        subs={subsFor(shown.group, true)}
        sub={shown.sub}
        onSub={gotoSub}
        busy={busy}
        onRefresh={manualRefresh}
        // 外觀（主題／漲跌色）人人都要；券商連線等分頁在 Settings 裡依 canBroker 隱藏
        onSettings={openSettings}
        alert={cloudAlert}
        more={mobileMore}
        showTotalsToggle={shown.group !== 'overview'}
      />
      <main
        id="main"
        tabIndex={-1}
        className="m-content"
        ref={mobileMainRef}
      >
        {banners}
        {page}
      </main>
      <MobileTabBar group={shown.group} onGroup={gotoGroup} onRecord={openRecord} />
    </div>
  );

  const desktopShell = (
    <div className="wb">
      {skipLink}
      <div className="wb-shell">
        <Rail
          group={shown.group}
          onGroup={gotoGroup}
          onRecord={openRecord}
          // snapshot 還沒回來：「＋」的位置先留著（不能按），回來之後不會把下面的鈕擠下去
          recordPending={!snap}
          busy={busy}
          onRefresh={manualRefresh}
          onSettings={openSettings}
          alert={cloudAlert}
        />
        <SubNav
          title={shell.title}
          meta={shell.meta}
          total={
            shell.total === null ? (
              '—'
            ) : (
              // key：換群組時是另一個總額（淨資產 → 市值 → 可動用…），不要從上一個數字滾過去
              maskGroupTotal(<AnimatedNumber key={shown.group} value={shell.total} signed={shell.totalSigned} />)
            )
          }
          subs={subsFor(shown.group, false).map((s) => ({ ...s, count: shell.counts[s.id] }))}
          sub={shown.sub}
          onSub={gotoSub}
          asides={asides}
          sourceLabel={connLabel}
          connState={connState}
          connTitle={connTitle}
          updatedAt={updatedAt}
          failed={!snap && Boolean(error) && !connecting}
        />
        <main id="main" tabIndex={-1} ref={mainRef} className="wb-main" aria-label={`${shell.title}內容`}>
          {banners}
          {page}
        </main>
      </div>
    </div>
  );

  // modal 的掛載點在兩種殼層之外、位置固定：跨過 720px（手機轉橫、拉視窗）
  // 時殼層會整個換掉，modal 要是跟著換，填到一半的表單就沒了。
  return (
    <>
      {isMobile ? mobileShell : desktopShell}
      {modals}
      {/* modal 開著時先收著：浮在彈出上面會擋住欄位，點它還會被當成點外面而關掉表單 */}
      <NoticeToast notice={notice} onDone={clearNotice} mobile={isMobile} suspended={Boolean(modal)} />
    </>
  );
}
