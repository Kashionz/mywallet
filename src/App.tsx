import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, AuthError, ConflictError } from './api';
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
import { accountsMenu, holdingsMenu, syncItem } from './pages/pageActions';
import NoticeToast from './components/shell/NoticeToast';
import Rail, { type ConnState } from './components/shell/Rail';
import SubNav from './components/shell/SubNav';
import MobileHero from './components/shell/MobileHero';
import MobileTabBar from './components/shell/MobileTabBar';
import AnimatedNumber from './components/AnimatedNumber';
import HistoryChart from './components/HistoryChart';
import ModalHost from './components/ModalHost';
import PageTransition from './components/PageTransition';
import { useIsMobile } from './hooks/useMediaQuery';
import { useLedger, type Ledger } from './hooks/useLedger';
import { useHistory } from './hooks/useHistory';
import { clearAuthToken, getAuthToken, parseAuthCallbackUrl, setAuthToken, takeOAuthState } from './authToken';
import { isCloudShell } from './cloudShell';
import OverviewPage from './pages/OverviewPage';
import type { PageProps, Pending } from './pages/types';

const AiInsightsPanel = lazy(() => import('./components/AiInsightsPanel'));
const AccountsPage = lazy(() => import('./pages/funds/AccountsPage'));
const HoldingsPage = lazy(() => import('./pages/invest/HoldingsPage'));
const MobileAccounts = lazy(() => import('./pages/mobile/MobileAccounts'));
const MobileHoldings = lazy(() => import('./pages/mobile/MobileHoldings'));
const IncomesPage = lazy(() => import('./pages/IncomesPage'));
const LiabilitiesPage = lazy(() => import('./pages/LiabilitiesPage'));
const StocksPage = lazy(() => import('./pages/StocksPage'));
const TargetsPage = lazy(() => import('./pages/TargetsPage'));
const TradesPage = lazy(() => import('./pages/TradesPage'));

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

  const apply = (s: Snapshot) => {
    setSnap(s);
    setError(null);
    setUpdatedAt(Date.now() / 1000);
    canBrokerRef.current = s.capabilities?.brokerActions ?? true;
  };

  const pull = useCallback(async (force = false) => {
    try {
      // 雲端沒有 /api/refresh —— 它每次請求都重算，重抓 snapshot 就是最新的。
      // 「強制更新」在那邊的意思本來就只有「再問一次」。
      const next = force && canBrokerRef.current ? await api.refresh() : await api.snapshot();
      apply(next);
      setNeedLogin(false);
    } catch (e) {
      if (e instanceof AuthError) {
        setNeedLogin(true);
        return;
      }
      setError(e instanceof ApiError ? e.message : '讀取資料時發生錯誤');
    }
  }, []);

  // 能力由後端宣告，不是前端偵測環境。舊版本機後端不回傳 capabilities，
  // 視為「什麼都能做」。
  const canBroker = snap?.capabilities?.brokerActions ?? true;
  const canEdit = snap?.capabilities?.edit ?? true;
  // 遠端：這裡連不到券商，但可以下指令請本機去同步（指令佇列）。
  // 跟 canBroker 是兩件事 —— 舊後端沒有這個欄位，視為不支援。
  const canRemoteSync = snap?.capabilities?.remoteSync ?? false;
  const fresh = snap?.freshness;

  // 流水帳不跟 snapshot 一起回來 —— 目前畫面（子分頁 ∪ 群組 ∪ 開著的 modal）
  // 需要的才抓。用 hasSnap 而不是 snap 本身，避免輪詢換 snapshot 時重複請求。
  const hasSnap = Boolean(snap);
  const needs = ledgerNeeds(shown, modal?.kind ?? null);
  const on = (id: LedgerId) => hasSnap && needs.has(id);

  const trades = useLedger('交易紀錄', (signal) => api.trades(0, '', signal), on('trades'));
  const expenses = useLedger('支出流水', (signal) => api.expenses(0, {}, signal), on('expenses'));
  const incomes = useLedger('固定收入', (signal) => api.incomes(0, '', signal), on('incomes'));
  const recurringExpenses = useLedger(
    '固定支出',
    (signal) => api.recurringExpenses(0, '', signal),
    on('recurringExpenses'),
  );
  const fx = useLedger('換匯紀錄', (signal) => api.fxTransfers(0, signal), on('fx'));
  const repayments = useLedger('還款紀錄', (signal) => api.liabilities(0, signal), on('repayments'));
  const dividends = useLedger('股息紀錄', (signal) => api.dividends(0, '', signal), on('dividends'));
  const rewards = useLedger('待領股息', (signal) => api.dividendRewards(signal), on('rewards'));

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

  const ledgers: Record<LedgerId, Ledger<unknown>> = {
    trades,
    expenses,
    incomes,
    recurringExpenses,
    fx,
    repayments,
    dividends,
    rewards,
  };

  // 圓環的三種檢視。**留在這裡而不是 OverviewPage** —— 放進去的話切到別頁再
  // 回來就會跳回「類別」，而使用者剛剛才選了「券商」。它沒有存進 localStorage
  // （那是刻意的，重開 App 回到預設就好），但同一次使用中要記得住。
  const [donutMode, setDonutMode] = useState<'class' | 'holding' | 'broker'>('class');

  // 資金群組選中的帳戶（第二層側欄與「帳戶」子分頁共用）。存 id 不存索引 ——
  // 帳戶會被新增刪除。null = 第一個。
  const [cashId, setCashId] = useState<string | null>(null);

  // 持股表的排序。總覽／投資的持股表與手機共用一份，切子分頁不重置
  // （跟圓環檢視一樣不存 localStorage，重開 App 回預設的市值降序）。
  const [holdSort, setHoldSort] = useState<HoldSort>(DEFAULT_HOLD_SORT);
  const onHoldSort = (key: HoldSortKey) => setHoldSort((cur) => nextSort(cur, key));
  const brokerInfo = useBrokerInfo();

  // 原生殼 deep link：mywallet://auth/callback?token=…&state=…
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void (async () => {
      if (!(await isCloudShell())) return;
      // 冷啟若已有 token：可走 Face ID（無硬體則放行）
      if (getAuthToken()) {
        const { unlockWithBiometric } = await import('./nativeExtras');
        const ok = await unlockWithBiometric();
        if (!ok) {
          clearAuthToken();
          setNeedLogin(true);
          return;
        }
      }
      try {
        const { onOpenUrl } = await import('@tauri-apps/plugin-deep-link');
        unlisten = await onOpenUrl((urls) => {
          for (const url of urls) {
            const parsed = parseAuthCallbackUrl(url);
            if (!parsed) continue;
            const expected = takeOAuthState();
            if (expected != null && parsed.state !== expected) {
              setError('登入狀態不符，請再試一次');
              continue;
            }
            setAuthToken(parsed.token);
            setNeedLogin(false);
            void pull(true);
          }
        });
      } catch {
        // 非 iOS 建置或 plugin 未裝
      }
    })();
    return () => {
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
    await pull();
    await Promise.all([...needs].map((id) => ledgers[id].reload()));
    return true;
  };

  const activeProvider = snap?.connection.activeProvider ?? null;
  const refreshSeconds = snap?.refreshSeconds ?? 15;

  useEffect(() => {
    // 尚未連上任何行情來源時（例如 App 剛啟動、券商還在登入）先用短間隔重試，
    // 否則間隔設成 30 分鐘就得枯等半小時才會發現已經連上了
    const secs = hasSnap && !activeProvider ? 15 : refreshSeconds;

    if (timer.current) window.clearInterval(timer.current);
    timer.current = window.setInterval(() => void pull(), Math.max(5, secs) * 1000);
    return () => {
      if (timer.current) window.clearInterval(timer.current);
    };
  }, [activeProvider, hasSnap, refreshSeconds, pull]);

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

  const manualRefresh = async () => {
    setBusy(true);
    await pull(true);
    setBusy(false);
  };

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
  let connState: ConnState = live ? 'live' : anySdk ? 'warn' : 'off';
  let connLabel = live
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

  const ask = (title: string, body: string, run: () => Promise<void>) =>
    setModal({ kind: 'confirm', title, body, run });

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

  if (needLogin) return <LoginScreen />;

  const openSettings = () => setModal({ kind: 'settings' });
  // 記一筆的合併視窗（交易／消費）在階段 4；在那之前先開交易
  const openRecord = canEdit ? () => setModal({ kind: 'trade' }) : undefined;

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
      flow,
    },
    now,
    brokerInfo,
  );

  // 選中的帳戶被刪掉（或還沒選過）時退回第一個
  const selectedCashId =
    (cashId && snap?.cash.some((c) => c.id === cashId) ? cashId : snap?.cash[0]?.id) ?? null;
  const asides = shell.asides.map((section) => ({
    title: section.title,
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

  const banners = (
    <>
      {error && (
        <div className="banner err">
          <span className="grow">{error}</span>
          <button className="btn" onClick={() => void pull()}>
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
                這台電腦目前沒有開機，數字停在 {isoStamp(fresh.quotesAt)}。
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

      {/* 桌面版：直連本機，沒有新鮮度的問題，但要講「還沒連上行情」 */}
      {!error && !fresh && snap && !live && (
        <div className="banner">
          <span className="grow">尚未連上行情，以成本價估算中。{conn?.message}</span>
          <button className="btn" onClick={openSettings}>
            前往設定
          </button>
        </div>
      )}
    </>
  );

  const pending = (label: string) => (
    <div className="empty" role="status">
      {label}畫面重構中，下一個階段完成。
    </div>
  );

  const renderPage = (): ReactNode => {
    switch (viewKey(shown)) {
      case 'overview/all':
      case 'overview/today':
      case 'overview/structure':
        return (
          <OverviewPage
            {...pageProps}
            historyRevision={historyRevision}
            mode={donutMode}
            onMode={setDonutMode}
          />
        );
      case 'overview/trend':
        return <HistoryChart revision={historyRevision} />;
      case 'overview/holdings':
        return <StocksPage {...pageProps} dividends={dividends} rewards={rewards} section="holdings" />;
      case 'invest/holdings':
        return isMobile ? (
          <MobileHoldings {...pageProps} sort={holdSort} />
        ) : (
          <HoldingsPage {...pageProps} sort={holdSort} onSort={onHoldSort} />
        );
      case 'overview/drift':
      case 'invest/targets':
        return <TargetsPage {...pageProps} />;
      case 'overview/cashflow':
        return pending('現金流');
      case 'overview/ai':
        return snap ? <AiInsightsPanel snap={snap} /> : null;
      case 'invest/trades':
        return <TradesPage {...pageProps} trades={trades} />;
      case 'invest/dividends':
        return <StocksPage {...pageProps} dividends={dividends} rewards={rewards} section="dividends" />;
      case 'funds/accounts':
        return isMobile ? (
          <MobileAccounts
            {...pageProps}
            cashId={selectedCashId}
            onSelect={setCashId}
            trades={trades}
            dividends={dividends}
            repayments={repayments}
            fx={fx}
          />
        ) : (
          <AccountsPage
            {...pageProps}
            cashId={selectedCashId}
            trades={trades}
            dividends={dividends}
            repayments={repayments}
            fx={fx}
          />
        );
      case 'funds/liabilities':
        return (
          <LiabilitiesPage {...pageProps} repayments={repayments} reloadSnapshot={pull} onError={setError} />
        );
      case 'flow/ledger':
        return (
          <IncomesPage
            {...pageProps}
            incomes={incomes}
            expenses={expenses}
            recurringExpenses={recurringExpenses}
            section="ledger"
          />
        );
      case 'flow/recurring':
        return (
          <IncomesPage
            {...pageProps}
            incomes={incomes}
            expenses={expenses}
            recurringExpenses={recurringExpenses}
            section="recurring"
          />
        );
      case 'flow/categories':
        return pending('分類');
      default:
        return null;
    }
  };

  const page = (
    <PageTransition routeKey={viewKey(shown)}>
      <Suspense fallback={<div className="empty">載入分頁中…</div>}>{renderPage()}</Suspense>
    </PageTransition>
  );

  const modals = (
    <ModalHost
      modal={modal}
      snap={snap}
      canBroker={canBroker}
      canEdit={canEdit}
      open={setModal}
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

  const mobileHeroData = mobileHero(shown.group, snap, now, { trend90, flow });
  // 手機沒有 hero 右上的動作鈕列，設計稿沒畫的既有入口收在 ⋯
  const selectedAccount = snap?.cash.find((c) => c.id === selectedCashId) ?? null;
  const sync = syncItem(pageProps);
  const mobileMore =
    viewKey(shown) === 'invest/holdings'
      ? holdingsMenu(pageProps, sync ? [sync] : [])
      : viewKey(shown) === 'funds/accounts'
        ? accountsMenu(pageProps, selectedAccount)
        : [];
  const mobileShell = (
    <div className="m-app">
      <MobileHero
        eyebrow={mobileHeroData.eyebrow}
        big={
          mobileHeroData.big === null ? (
            '—'
          ) : (
            <AnimatedNumber value={mobileHeroData.big} signed={mobileHeroData.bigSigned} />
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
      />
      <main className="m-content">
        {banners}
        {page}
      </main>
      <MobileTabBar group={shown.group} onGroup={gotoGroup} onRecord={openRecord} />
    </div>
  );

  const desktopShell = (
    <div className="wb">
      <div className="wb-shell">
        <Rail
          group={shown.group}
          onGroup={gotoGroup}
          onRecord={openRecord}
          busy={busy}
          onRefresh={manualRefresh}
          onSettings={openSettings}
          connState={connState}
          connTitle={connTitle}
          alert={cloudAlert}
        />
        <SubNav
          title={shell.title}
          meta={shell.meta}
          total={
            shell.total === null ? '—' : <AnimatedNumber value={shell.total} signed={shell.totalSigned} />
          }
          subs={subsFor(shown.group, false).map((s) => ({ ...s, count: shell.counts[s.id] }))}
          sub={shown.sub}
          onSub={gotoSub}
          asides={asides}
          sourceLabel={connLabel}
          updatedAt={updatedAt}
        />
        <main className="wb-main" aria-label={`${shell.title}內容`}>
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
      <NoticeToast notice={notice} onDone={clearNotice} mobile={isMobile} />
    </>
  );
}
