import { lazy, startTransition, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, AuthError, ConflictError } from './api';
import type { Snapshot } from './types';
import { isoStamp } from './format';
import LoginScreen from './components/LoginScreen';
import { loadView, saveView } from './prefs';
import {
  firstSub,
  groupLabel,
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
import Sidebar, { type ConnState } from './components/shell/Sidebar';
import PageHeader from './components/shell/PageHeader';
import ContextAside from './components/shell/ContextAside';
import { TotalsToggle } from './components/TotalsPrivacy';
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
import { usePortfolioBootstrap } from './hooks/usePortfolioBootstrap';
import { useFlowMonth } from './state/flowMonth';
import { toggleFlowCategory, useFlowCategory } from './state/flowCategory';
import { restartLocalBackend } from './backendRestart';
import { remoteJob } from './remoteSync';
import type { Ledgers, PageProps, Pending, ScreenProps } from './pages/types';
import type { SettingsView } from './modalTypes';

const SettingsPage = lazy(() => import('./components/settings/SettingsPage'));

const MOBILE_TOTALS_SUBJECT: Record<Group, string> = {
  overview: '總資產',
  invest: '市值',
  funds: '可動用現金',
  flow: '本月淨流入',
};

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
  const [flowCategory] = useFlowCategory();
  const [modal, setModal] = useState<Pending>(null);
  /**
   * 設定頁（2026-12 起是整頁，不是 modal）。null = 沒開；`view: null` = 手機的分類清單
   * （桌機當成外觀）。不存 localStorage：重開 App 回到原本那一頁，不是設定。
   */
  const [settings, setSettings] = useState<{ view: SettingsView | null } | null>(null);
  /**
   * 所有「打開某個 modal」都走這裡：`{ kind: 'settings', view }` 換成設定頁、停在那一類，
   * 開著的 modal 收掉（同步視窗的「前往設定」）。呼叫端不用知道設定已經不是 modal。
   */
  const openModal = useCallback((next: Pending) => {
    if (next?.kind === 'settings') {
      setSettings({ view: next.view ?? null });
      setModal(null);
      return;
    }
    setModal(next);
  }, []);
  // 殼層層級的一行提示（存完一筆交易、409 樂觀鎖衝突），幾秒後自己消失
  const [notice, setNotice] = useState<{ id: number; text: string; urgent?: boolean } | null>(null);
  const notify = useCallback((text: string) => setNotice({ id: Date.now(), text }), []);
  const notifyUrgent = useCallback((text: string) => setNotice({ id: Date.now(), text, urgent: true }), []);
  const clearNotice = useCallback(() => setNotice(null), []);

  // 使用者選的位置可能是另一個斷點才有的子分頁（例如桌機的「目標偏離」），
  // 這裡對到目前這份清單。`view` 本身不改：拉回桌機時還會回到原本那一頁。
  const shown = normalizeView(view, isMobile);

  // pull 是 useCallback([])，closure 裡的 snap 會是舊的，所以用 ref 帶著
  const canBrokerRef = useRef(true);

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

  const goto = (next: View) => {
    setSettings(null);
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
    notifyUrgent(e.message || '資料已被其他地方更新，畫面已重新整理，請再試一次');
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
  const { booting, cloudAlert } = usePortfolioBootstrap({
    hasSnap,
    needLogin,
    activeProvider,
    refreshSeconds,
    canBroker,
    inFlight,
    pull,
    setNeedLogin,
    setError,
  });
  // 還在開機寬限期、而且真的還沒有資料：連不上不算錯（後端還在起來）
  const connecting = !snap && booting;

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
    open: openModal,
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

  // 側欄「記一筆」／手機 FAB：依目前所在群組決定預設分頁（收支群組預設開收支，其餘開交易）
  const openRecord = canEdit
    ? () => setModal({ kind: 'record', tab: shown.group === 'flow' ? 'expense' : 'trade' })
    : undefined;

  // 快捷鍵 N：記一筆。打字中、開著對話框、按著修飾鍵時不攔
  const recordRef = useRef(openRecord);
  recordRef.current = modal ? undefined : openRecord;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'n' && e.key !== 'N') return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const run = recordRef.current;
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (needLogin) return <LoginScreen error={error} />;

  const openSettings = () => openModal({ kind: 'settings' });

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
    items: section.items.map((item) => {
      if (item.cashId) {
        return {
          ...item,
          selected: item.cashId === selectedCashId,
          onClick: () => {
            setCashId(item.cashId!);
            if (shown.sub !== 'accounts') goto({ group: 'funds', sub: 'accounts' });
          },
        };
      }
      if (item.stockId) {
        return {
          ...item,
          onClick: () => setModal({ kind: 'stockDetail', stockId: item.stockId! }),
        };
      }
      if (item.category) {
        return {
          ...item,
          selected: shown.group === 'flow' && flowCategory === item.category,
          onClick: () => {
            toggleFlowCategory(item.category!);
            if (shown.sub !== 'ledger') goto({ group: 'flow', sub: 'ledger' });
          },
        };
      }
      if (item.upcoming) {
        const u = item.upcoming;
        return {
          ...item,
          title:
            u.kind === 'liability'
              ? canEdit
                ? '點一下記一筆還款'
                : '查看負債'
              : u.kind === 'reward'
                ? '前往股息分頁'
                : '前往固定收支',
          onClick: () => {
            if (u.kind === 'liability') {
              if (canEdit && u.liability) {
                setModal({ kind: 'repayment', preset: { liabilityId: u.liability.id, amount: u.amount ?? 0 } });
              } else {
                goto({ group: 'funds', sub: 'liabilities' });
              }
            } else if (u.kind === 'reward') {
              goto({ group: 'invest', sub: 'dividends' });
            } else if (u.kind === 'income') {
              goto({ group: 'flow', sub: 'recurring' });
            }
          },
        };
      }
      return item;
    }),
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
              onClick={() => openModal({ kind: 'settings', view: 'connection' })}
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
      open={(next) => startTransition(() => openModal(next))}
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

  // 設定頁：桌機放在內容欄（頁首「設定」底下），手機自己一整頁（有返回鈕，沒有 hero／tab bar）
  const settingsPage = settings && (
    <Suspense fallback={<div className="empty">載入設定中…</div>}>
      <SettingsPage
        view={settings.view}
        onView={(next) => setSettings({ view: next })}
        onExit={() => {
          setSettings(null);
          // 回到原本那一頁之後，焦點放回開設定的齒輪（跟關掉 modal 一樣）
          requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-focus-key="settings"]')?.focus());
        }}
        onChanged={() => void pull(true)}
        showBrokerSettings={canBroker}
        snapshot={snap}
      />
    </Suspense>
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
  const mobileShell = settingsPage ? (
    <div className="m-app m-app--settings">
      {skipLink}
      <main id="main" tabIndex={-1} className="m-content stp-m-main" ref={mainRef} aria-label="設定">
        {banners}
        {settingsPage}
      </main>
    </div>
  ) : (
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
        showTotalsToggle
        totalsSubject={MOBILE_TOTALS_SUBJECT[shown.group]}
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

  /*
   * 桌機的情境欄（原本第二層清單的下半部）：只在用得到的那一頁出現。
   * 總覽首頁＝即將發生（右）、帳戶與同步＝帳戶清單（左，點了切換）。
   * 流水頁本身已有分類佔比卡（點了也能篩選），不再重複一欄。
   */
  const ctxSide: 'left' | 'right' | null =
    shown.group === 'overview' && shown.sub === 'home'
      ? 'right'
      : shown.group === 'funds' && shown.sub === 'accounts'
        ? 'left'
        : null;
  const ctxPanel = ctxSide && asides.length > 0 && (
    <div className={`app-ctx is-${ctxSide}`}>
      {asides.map((a) => (
        <ContextAside key={a.title} title={a.title} items={a.items} empty={a.empty} />
      ))}
    </div>
  );
  const desktopShell = (
    <div className="wb">
      {skipLink}
      <div className="wb-shell">
        <Sidebar
          group={shown.group}
          onGroup={gotoGroup}
          onRecord={openRecord}
          // snapshot 還沒回來：「記一筆」的位置先留著（不能按），回來之後下面的項目不會被擠下去
          recordPending={!snap}
          busy={busy}
          onRefresh={manualRefresh}
          onSettings={openSettings}
          settingsActive={Boolean(settings)}
          alert={cloudAlert}
          sourceLabel={connLabel}
          connState={connState}
          connTitle={connTitle}
          updatedAt={updatedAt}
          failed={!snap && Boolean(error) && !connecting}
        />
        {settingsPage ? (
          <main id="main" tabIndex={-1} ref={mainRef} className="wb-main wb-main--settings" aria-label="設定內容">
            <PageHeader title="設定" subs={[]} sub={shown.sub} onSub={gotoSub} />
            {banners}
            {settingsPage}
          </main>
        ) : (
          <main id="main" tabIndex={-1} ref={mainRef} className="wb-main" aria-label={`${groupLabel(shown.group)}內容`}>
            <PageHeader
              title={groupLabel(shown.group)}
              meta={shell.meta}
              subs={subsFor(shown.group)}
              sub={shown.sub}
              onSub={gotoSub}
              // 每一頁的動作（⋯、新增）在頁面自己的標題列；頁首只放全站共用的隱藏總資產
              actions={<TotalsToggle className="ph-icon" subject={MOBILE_TOTALS_SUBJECT[shown.group]} />}
            />
            {banners}
            {ctxPanel ? (
              <div className={`app-body has-ctx-${ctxSide}`}>
                {ctxSide === 'left' && ctxPanel}
                {page}
                {ctxSide === 'right' && ctxPanel}
              </div>
            ) : (
              page
            )}
          </main>
        )}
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
