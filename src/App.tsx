import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, AuthError, ConflictError } from './api';
import type { Page, Snapshot } from './types';
import { isoStamp } from './format';
import LoginScreen from './components/LoginScreen';
import { loadPage, loadSidebarCollapsed, savePage, saveSidebarCollapsed } from './prefs';
import Sidebar from './components/Sidebar';
import BottomTabBar from './components/shell/BottomTabBar';
import MobileTopBar from './components/shell/MobileTopBar';
import HistoryChart from './components/HistoryChart';
import ModalHost from './components/ModalHost';
import PageTransition from './components/PageTransition';
import { useIsMobile } from './hooks/useMediaQuery';
import { useLedger } from './hooks/useLedger';
import { clearAuthToken, getAuthToken, parseAuthCallbackUrl, setAuthToken, takeOAuthState } from './authToken';
import { isCloudShell } from './cloudShell';
import OverviewPage from './pages/OverviewPage';
import type { PageProps, Pending } from './pages/types';

const CashPage = lazy(() => import('./pages/CashPage'));
const ExpensesPage = lazy(() => import('./pages/ExpensesPage'));
const IncomesPage = lazy(() => import('./pages/IncomesPage'));
const LiabilitiesPage = lazy(() => import('./pages/LiabilitiesPage'));
const StocksPage = lazy(() => import('./pages/StocksPage'));
const TargetsPage = lazy(() => import('./pages/TargetsPage'));
const TradesPage = lazy(() => import('./pages/TradesPage'));

/**
 * 外殼：snapshot 的取得與輪詢、側邊欄、橫幅、分頁切換、modal 掛載。
 *
 * **每一頁自己的畫面與狀態住在 `pages/` 底下**，各流水帳的載入共用
 * `hooks/useLedger`。這裡只留「所有分頁都需要」的東西 —— 判斷標準是：
 * 加一個新分頁時要不要動到它。
 */
export default function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 只有雲端會走到這裡；桌面版直連本機後端，沒有身分這回事
  const [needLogin, setNeedLogin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(0);
  const [page, setPage] = useState<Page>(loadPage);
  const [collapsed, setCollapsed] = useState(loadSidebarCollapsed);
  const [narrow, setNarrow] = useState(false);
  const isMobile = useIsMobile();
  const [modal, setModal] = useState<Pending>(null);
  const timer = useRef<number | null>(null);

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

  // 流水帳不跟 snapshot 一起回來 —— 只有看那一頁時才抓。
  // 用 hasSnap 而不是 snap 本身，避免輪詢換 snapshot 時重複請求。
  const hasSnap = Boolean(snap);
  const trades = useLedger(
    '交易紀錄',
    (signal) => api.trades(0, '', signal),
    page === 'trades' && hasSnap,
  );
  const expenses = useLedger(
    '支出流水',
    (signal) => api.expenses(0, {}, signal),
    (page === 'income' || page === 'expenses') && hasSnap,
  );
  const incomes = useLedger(
    '固定收入',
    (signal) => api.incomes(0, '', signal),
    page === 'income' && hasSnap,
  );
  const recurringExpenses = useLedger(
    '固定支出',
    (signal) => api.recurringExpenses(0, '', signal),
    page === 'income' && hasSnap,
  );
  const fx = useLedger(
    '換匯紀錄',
    (signal) => api.fxTransfers(0, signal),
    page === 'cash' && hasSnap,
  );
  const repayments = useLedger(
    '還款紀錄',
    (signal) => api.liabilities(0, signal),
    page === 'liabilities' && hasSnap,
  );
  const dividends = useLedger(
    '股息紀錄',
    (signal) => api.dividends(0, '', signal),
    page === 'stocks' && hasSnap,
  );
  const rewards = useLedger(
    '待領股息',
    (signal) => api.dividendRewards(signal),
    page === 'stocks' && hasSnap,
  );

  // 圓環的三種檢視。**留在這裡而不是 OverviewPage** —— 放進去的話切到別頁再
  // 回來就會跳回「類別」，而使用者剛剛才選了「券商」。它沒有存進 localStorage
  // （那是刻意的，重開 App 回到預設就好），但同一次使用中要記得住。
  const [donutMode, setDonutMode] = useState<'class' | 'holding' | 'broker'>('class');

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

  // 視窗太窄就強制收合，記住的展開狀態留著，拉寬後自己回來
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1040px)');
    const sync = () => setNarrow(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const goto = (next: Page) => {
    setPage(next);
    savePage(next);
  };

  /**
   * 樂觀鎖衝突：提示後重拉 snapshot 與目前分頁的流水帳，不自動重送。
   * 回傳 true 表示已處理，呼叫端不要再當一般錯誤往上丟。
   */
  const handleConflict = async (e: unknown): Promise<boolean> => {
    if (!(e instanceof ConflictError)) return false;
    window.alert(e.message || '資料已被其他地方更新，畫面已重新整理，請再試一次');
    await pull();
    if (page === 'trades') await trades.reload();
    if (page === 'cash') await fx.reload();
    if (page === 'liabilities') await repayments.reload();
    if (page === 'stocks') {
      await Promise.all([dividends.reload(), rewards.reload()]);
    }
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

  // 全部用選擇性存取。雲端在 agent 還沒推過任何東西之前，connection 是一份
  // 預設值（providers 是空物件）—— 直接 conn.providers.fubon.sdk_installed
  // 會丟 TypeError，而 React 沒有 error boundary，整頁會變空白。
  const anySdk = Boolean(
    conn?.providers?.fubon?.sdk_installed || conn?.providers?.sinopac?.sdk_installed,
  );

  // 側邊欄的連線指示。雲端要講的是「本機那台在不在」，不是「這裡有沒有裝
  // SDK」—— 遠端顯示「未安裝 SDK」是完全看不懂的訊息。
  let connState: 'live' | 'warn' | 'off' = live ? 'live' : anySdk ? 'warn' : 'off';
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

  const ask = (title: string, body: string, run: () => Promise<void>) =>
    setModal({ kind: 'confirm', title, body, run });

  // 每一頁都要的那一包。加新分頁時只要接這個介面就好。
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

  const counts = {
    stocks: snap?.stocks.length ?? 0,
    cash: snap?.cash.length ?? 0,
    liabilities: snap?.liabilities?.length ?? 0,
  };
  const openSettings = () => setModal({ kind: 'settings' });

  return (
    <div className={isMobile ? 'app app--mobile' : 'app'}>
      {!isMobile && (
        <Sidebar
          page={page}
          onPage={goto}
          collapsed={narrow || collapsed}
          canToggle={!narrow}
          onToggleCollapse={() => {
            const next = !collapsed;
            setCollapsed(next);
            saveSidebarCollapsed(next);
          }}
          total={snap?.totals?.total ?? 0}
          updatedAt={updatedAt}
          connLabel={connLabel}
          connState={connState}
          connTitle={conn?.message ?? ''}
          busy={busy}
          onRefresh={manualRefresh}
          // 外觀（主題／漲跌色）人人都要；券商連線等分頁在 Settings 裡依 canBroker 隱藏
          onSettings={openSettings}
          alert={cloudAlert}
          counts={counts}
          hidePages={[]}
        />
      )}

      <div className="app-main">
        {isMobile && (
          <MobileTopBar
            total={snap?.totals?.total ?? 0}
            busy={busy}
            onRefresh={manualRefresh}
            onSettings={openSettings}
            alert={cloudAlert}
          />
        )}

      <main className="scroll">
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
            <button className="btn" onClick={() => setModal({ kind: 'settings' })}>
              前往設定
            </button>
          </div>
        )}

        <PageTransition page={page}>
          <Suspense fallback={<div className="empty">載入分頁中…</div>}>
            {page === 'overview' && (
              <OverviewPage
                {...pageProps}
                historyRevision={historyRevision}
                mode={donutMode}
                onMode={setDonutMode}
              />
            )}
            {page === 'stocks' && (
              <StocksPage {...pageProps} dividends={dividends} rewards={rewards} />
            )}
            {page === 'cash' && <CashPage {...pageProps} fx={fx} />}
            {page === 'income' && <IncomesPage {...pageProps} incomes={incomes} expenses={expenses} recurringExpenses={recurringExpenses} />}
            {page === 'liabilities' && (
              <LiabilitiesPage
                {...pageProps}
                repayments={repayments}
                reloadSnapshot={pull}
                onError={setError}
              />
            )}
            {page === 'expenses' && <ExpensesPage {...pageProps} expenses={expenses} />}
            {page === 'targets' && <TargetsPage {...pageProps} />}
            {page === 'trades' && <TradesPage {...pageProps} trades={trades} />}
            {page === 'history' && <HistoryChart revision={historyRevision} />}
          </Suspense>
        </PageTransition>
      </main>
      </div>

      {isMobile && (
        <BottomTabBar page={page} onPage={goto} counts={counts} hidePages={[]} />
      )}

      <ModalHost
        modal={modal}
        snap={snap}
        canBroker={canBroker}
        close={() => setModal(null)}
        apply={apply}
        handleConflict={handleConflict}
        reloadSnapshot={pull}
        goto={goto}
        trades={trades}
        fx={fx}
        repayments={repayments}
        dividends={dividends}
        rewards={rewards}
        expenses={expenses}
        incomes={incomes}
        recurringExpenses={recurringExpenses}
      />
    </div>
  );
}
