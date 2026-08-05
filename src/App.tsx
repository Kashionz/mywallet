import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, AuthError, ConflictError } from './api';
import type {
  CashRow,
  Dividend,
  DividendsResponse,
  FxTransfer,
  FxTransfersResponse,
  Liability,
  Page,
  Repayment,
  RepaymentsResponse,
  Snapshot,
  StockRow,
  Trade,
  TradesResponse,
} from './types';
import { isoStamp, money, signed, trendClass } from './format';
import LoginScreen from './components/LoginScreen';
import { loadPage, loadSidebarCollapsed, savePage, saveSidebarCollapsed } from './prefs';
import Sidebar from './components/Sidebar';
import SummaryCards from './components/SummaryCards';
import HoldingsBrief from './components/HoldingsBrief';
import BrokerBreakdown from './components/BrokerBreakdown';
import SellEstimate from './components/SellEstimate';
import RebalanceSim from './components/RebalanceSim';
import AllocationDonut from './components/AllocationDonut';
import StockTable from './components/StockTable';
import CashTable from './components/CashTable';
import StockModal from './components/StockModal';
import CashModal from './components/CashModal';
import SettingsModal from './components/SettingsModal';
import ConfirmDialog from './components/ConfirmDialog';
import RebalancePanel from './components/RebalancePanel';
import HistoryChart from './components/HistoryChart';
import TargetsModal from './components/TargetsModal';
import SyncModal from './components/SyncModal';
import TradesTable from './components/TradesTable';
import TradeModal from './components/TradeModal';
import FxModal from './components/FxModal';
import FxTable from './components/FxTable';
import DueNotice from './components/DueNotice';
import LiabilityTable from './components/LiabilityTable';
import LiabilityModal from './components/LiabilityModal';
import RepaymentTable from './components/RepaymentTable';
import RepaymentModal from './components/RepaymentModal';
import DividendModal from './components/DividendModal';
import DividendsTable from './components/DividendsTable';
import PageTransition from './components/PageTransition';
import MotionPanel from './components/MotionPanel';

type Pending =
  | { kind: 'stock'; row: StockRow | null }
  | { kind: 'cash'; row: CashRow | null }
  | { kind: 'settings' }
  | { kind: 'targets' }
  | { kind: 'sync' }
  | { kind: 'trade'; row?: Trade | null }
  | { kind: 'dividend'; stockId?: string }
  | { kind: 'fx'; row?: FxTransfer | null }
  | { kind: 'liability'; row?: Liability | null }
  | {
      kind: 'repayment';
      row?: Repayment | null;
      preset?: { liabilityId: string; amount: number } | null;
    }
  | { kind: 'confirm'; title: string; body: string; run: () => Promise<void> }
  | null;

export default function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 只有雲端會走到這裡；桌面版直連本機後端，沒有身分這回事
  const [needLogin, setNeedLogin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(0);
  const [mode, setMode] = useState<'class' | 'holding' | 'broker'>('class');
  const [page, setPage] = useState<Page>(loadPage);
  const [collapsed, setCollapsed] = useState(loadSidebarCollapsed);
  const [narrow, setNarrow] = useState(false);
  const [modal, setModal] = useState<Pending>(null);
  const timer = useRef<number | null>(null);

  // 交易紀錄不跟 snapshot 一起回來 —— 它是獨立的流水帳，只有看那一頁時才需要
  const [trades, setTrades] = useState<TradesResponse | null>(null);
  const [tradesErr, setTradesErr] = useState('');
  // 記錄之後的後果（那批賣光了、整檔被移除了）要講出來，不能安靜地發生
  const [tradeNotice, setTradeNotice] = useState('');
  const [fxList, setFxList] = useState<FxTransfersResponse | null>(null);
  const [fxErr, setFxErr] = useState('');
  const [fxNotice, setFxNotice] = useState('');
  const [repayList, setRepayList] = useState<RepaymentsResponse | null>(null);
  const [repayErr, setRepayErr] = useState('');
  const [repayNotice, setRepayNotice] = useState('');
  const [divList, setDivList] = useState<DividendsResponse | null>(null);
  const [divErr, setDivErr] = useState('');
  const [divNotice, setDivNotice] = useState('');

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
      const next =
        force && canBrokerRef.current ? await api.refresh() : await api.snapshot();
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
  const fresh = snap?.freshness;

  /**
   * 交易紀錄。雲端與本機都有端點；舊後端 404 時顯示一行說明就好，
   * 不要污染主錯誤橫幅。
   */
  const pullTrades = useCallback(async () => {
    try {
      setTrades(await api.trades());
      setTradesErr('');
    } catch (e) {
      setTrades(null);
      const msg = e instanceof ApiError ? e.message : '讀取交易紀錄失敗';
      // 舊後端還沒載入 trades 路由時會 404；提示重啟比顯示 Not Found 有用
      setTradesErr(
        /not found/i.test(msg)
          ? '交易紀錄 API 不存在。請用 npm run app:fresh 重啟本機後端（舊行程不會載入新路由）。'
          : msg,
      );
    }
  }, []);

  const pullFx = useCallback(async () => {
    try {
      setFxList(await api.fxTransfers());
      setFxErr('');
    } catch (e) {
      setFxList(null);
      const msg = e instanceof ApiError ? e.message : '讀取換匯紀錄失敗';
      setFxErr(
        /not found/i.test(msg)
          ? '換匯 API 不存在。請用 npm run app:fresh 重啟本機後端。'
          : msg,
      );
    }
  }, []);

  const pullRepay = useCallback(async () => {
    try {
      setRepayList(await api.liabilities());
      setRepayErr('');
    } catch (e) {
      setRepayList(null);
      const msg = e instanceof ApiError ? e.message : '讀取還款紀錄失敗';
      setRepayErr(
        /not found/i.test(msg)
          ? '負債 API 不存在。請用 npm run app:fresh 重啟本機後端。'
          : msg,
      );
    }
  }, []);

  const pullDiv = useCallback(async () => {
    try {
      setDivList(await api.dividends());
      setDivErr('');
    } catch (e) {
      setDivList(null);
      const msg = e instanceof ApiError ? e.message : '讀取股息紀錄失敗';
      setDivErr(
        /not found/i.test(msg)
          ? '股息 API 不存在。請用 npm run app:fresh 重啟本機後端。'
          : msg,
      );
    }
  }, []);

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

  // 只有在看那一頁、且 snapshot 已回時才抓。
  // 用 hasSnap 而不是 snap 本身，避免輪詢換 snapshot 時重複請求。
  const hasSnap = Boolean(snap);
  useEffect(() => {
    if (page === 'trades' && hasSnap) void pullTrades();
  }, [page, pullTrades, hasSnap]);
  useEffect(() => {
    if (page === 'cash' && hasSnap) void pullFx();
  }, [page, pullFx, hasSnap]);
  useEffect(() => {
    if (page === 'liabilities' && hasSnap) void pullRepay();
  }, [page, pullRepay, hasSnap]);
  useEffect(() => {
    if (page === 'stocks' && hasSnap) void pullDiv();
  }, [page, pullDiv, hasSnap]);

  const goto = (next: Page) => {
    setPage(next);
    savePage(next);
  };

  /**
   * 樂觀鎖衝突：提示後重拉 snapshot（與交易列表），不自動重送。
   * 回傳 true 表示已處理，呼叫端不要再當一般錯誤往上丟。
   */
  const handleConflict = async (e: unknown): Promise<boolean> => {
    if (!(e instanceof ConflictError)) return false;
    window.alert(
      e.message || '資料已被其他地方更新，畫面已重新整理，請再試一次',
    );
    await pull();
    if (page === 'trades') await pullTrades();
    return true;
  };

  const activeProvider = snap?.connection.activeProvider ?? null;

  useEffect(() => {
    // 尚未連上任何行情來源時（例如 App 剛啟動、券商還在登入）先用短間隔重試，
    // 否則間隔設成 30 分鐘就得枯等半小時才會發現已經連上了
    const secs = snap && !activeProvider ? 15 : (snap?.refreshSeconds ?? 15);

    if (timer.current) window.clearInterval(timer.current);
    timer.current = window.setInterval(() => void pull(), Math.max(5, secs) * 1000);
    return () => {
      if (timer.current) window.clearInterval(timer.current);
    };
  }, [snap, snap?.refreshSeconds, activeProvider, pull]);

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

  // 間隔拉長到 30 分鐘後，「更新於 X 前」不能只在抓到新資料時才重算，
  // 這裡每 30 秒空跑一次 render 讓相對時間保持正確
  const [, tick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const manualRefresh = async () => {
    setBusy(true);
    await pull(true);
    setBusy(false);
  };

  const conn = snap?.connection;
  const active = conn?.activeProvider ?? null;
  const live = Boolean(active);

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

  const totals = snap?.totals;
  const slices = snap
    ? mode === 'class'
      ? snap.allocation
      : mode === 'broker'
        ? snap.brokerAllocation
        : snap.holdingAllocation
    : [];

  // 現金頁的幣別小計。同一幣別可能散在好幾家銀行，這裡併回去看總部位。
  const currencyTotals = Object.values(
    (snap?.cash ?? []).reduce<Record<string, { currency: string; amount: number; rate: number }>>(
      (acc, c) => {
        const hit = acc[c.currency] ?? { currency: c.currency, amount: 0, rate: c.rate };
        hit.amount += c.amount;
        acc[c.currency] = hit;
        return acc;
      },
      {},
    ),
  ).sort((a, b) => (a.currency === 'TWD' ? -1 : b.currency === 'TWD' ? 1 : 0));

  // 沒有即時報價的持股：市值是用平均成本推的，損益必然是 0，要講清楚
  const estimated = (snap?.stocks ?? []).filter((s) => !s.hasLivePrice);

  const ask = (title: string, body: string, run: () => Promise<void>) =>
    setModal({ kind: 'confirm', title, body, run });

  if (needLogin) return <LoginScreen />;

  return (
    <div className="app">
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
        total={totals?.total ?? 0}
        updatedAt={updatedAt}
        connLabel={connLabel}
        connState={connState}
        connTitle={conn?.message ?? ''}
        busy={busy}
        onRefresh={manualRefresh}
        // 外觀（主題／漲跌色）人人都要；券商連線等分頁在 Settings 裡依 canBroker 隱藏
        onSettings={() => setModal({ kind: 'settings' })}
        alert={cloudAlert}
        counts={{
          stocks: snap?.stocks.length ?? 0,
          cash: snap?.cash.length ?? 0,
          liabilities: snap?.liabilities?.length ?? 0,
        }}
        hidePages={[]}
      />

      <main className="scroll">
        {error && (
          <div className="banner err">
            <span className="grow">{error}</span>
            <button className="btn" onClick={() => void pull()}>
              重試
            </button>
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
        {page === 'overview' && (
          <>
            {totals && <SummaryCards t={totals} rows={snap?.stocks ?? []} />}

            {/* 儀表板：一頁看完全局，細節各自留在對應的分頁 */}
            <div className="grid-2">
              <MotionPanel className="glass panel" index={0}>
                <div className="panel-head">
                  <h2>資產配置</h2>
                  <span className="grow" />
                  <div className="seg-toggle">
                    <button className={mode === 'class' ? 'on' : ''} onClick={() => setMode('class')}>
                      類別
                    </button>
                    <button
                      className={mode === 'holding' ? 'on' : ''}
                      onClick={() => setMode('holding')}
                    >
                      個別
                    </button>
                    <button
                      className={mode === 'broker' ? 'on' : ''}
                      onClick={() => setMode('broker')}
                    >
                      券商
                    </button>
                  </div>
                </div>
                <AllocationDonut slices={slices} total={totals?.total ?? 0} />
              </MotionPanel>

              <HistoryChart version={Math.floor(updatedAt)} compact />
            </div>

            <div className="grid-2 even">
              <HoldingsBrief
                rows={snap?.stocks ?? []}
                total={totals?.total ?? 0}
                onOpen={() => goto('stocks')}
              />

              {snap && (
                <RebalancePanel
                  rebalance={snap.rebalance}
                  onEdit={canEdit ? () => setModal({ kind: 'targets' }) : undefined}
                  compact
                />
              )}
            </div>
          </>
        )}

        {page === 'stocks' && (
          <MotionPanel className="glass panel" index={1}>
            <div className="panel-head">
              <h2>台股持股</h2>
              <span className="sub">
                {snap?.stocks.length ?? 0} 檔 · 市值 {money(totals?.stockMarketValue ?? 0)}
              </span>
              <span className="grow" />
              {canBroker && (
                <button className="btn" onClick={() => setModal({ kind: 'sync' })}>
                  ⇅ 券商同步
                </button>
              )}
              {/* 減碼的決定是在看著持股清單時下的，入口就擺在這裡 */}
              {canEdit && (
                <button className="btn" onClick={() => setModal({ kind: 'trade' })}>
                  ＋ 記一筆交易
                </button>
              )}
              {canEdit && (
                <button className="btn" onClick={() => setModal({ kind: 'dividend' })}>
                  ＋ 記一筆股息
                </button>
              )}
              {canEdit && (
                <button
                  className="btn primary"
                  onClick={() => setModal({ kind: 'stock', row: null })}
                >
                  ＋ 新增持股
                </button>
              )}
            </div>
            <StockTable
              rows={snap?.stocks ?? []}
              total={totals?.total ?? 0}
              onEdit={canEdit ? (row) => setModal({ kind: 'stock', row }) : undefined}
              onDelete={
                canEdit
                  ? (row) =>
                      ask(
                        '刪除持股',
                        `確定要刪除「${row.name} ${row.symbol}」嗎？此動作無法復原。`,
                        async () => {
                          try {
                            apply(await api.deleteStock(row.id, snap?.version));
                          } catch (e) {
                            if (await handleConflict(e)) return;
                            throw e;
                          }
                        },
                      )
                  : undefined
              }
            />

            {/* 有幾檔取不到報價要講在前面 —— 這些檔的市值與損益都是估算的 */}
            {estimated.length > 0 && (
              <div className="notice info" style={{ marginTop: 12, marginBottom: 0 }}>
                {estimated.map((s) => s.symbol).join('、')} 取不到即時報價，市值以平均成本估算，
                未實現損益會顯示為 0。
              </div>
            )}
          </MotionPanel>
        )}

        {page === 'stocks' && (
          <MotionPanel className="glass panel" style={{ marginTop: 16 }} index={2}>
            <div className="panel-head">
              <h2>已領股息</h2>
              <span className="sub">
                {divList
                  ? `${divList.summary.count} 筆 · 合計 ${money(divList.summary.totalAmount)}`
                  : '—'}
              </span>
              <span className="grow" />
              {canEdit && (
                <button className="btn" onClick={() => setModal({ kind: 'dividend' })}>
                  ＋ 記一筆
                </button>
              )}
            </div>
            {divNotice && (
              <div className="notice ok" style={{ marginBottom: 12 }}>
                {divNotice}
              </div>
            )}
            {divErr && <div className="notice err">{divErr}</div>}
            <DividendsTable
              rows={divList?.dividends ?? []}
              onDelete={
                canEdit
                  ? (row: Dividend) =>
                      ask(
                        '刪除股息紀錄',
                        `確定刪除 ${row.date}「${row.name} ${money(row.amount)}」？\n\n現金餘額與該檔累計已領股利都不會還原。`,
                        async () => {
                          await api.deleteDividend(row.id);
                          setDivNotice('已刪除紀錄（現金與累計已領股利未還原）。');
                          await pullDiv();
                        },
                      )
                  : undefined
              }
            />
          </MotionPanel>
        )}

        {page === 'stocks' && totals && (snap?.stocks.length ?? 0) > 0 && (
          <div className="grid-2 even">
            <BrokerBreakdown
              rows={snap?.stocks ?? []}
              onSync={canBroker ? () => setModal({ kind: 'sync' }) : undefined}
            />
            <SellEstimate t={totals} rows={snap?.stocks ?? []} />
          </div>
        )}

        {page === 'cash' && (
          <MotionPanel className="glass panel" index={2}>
            <div className="panel-head">
              <h2>現金帳戶</h2>
              <span className="sub">
                合計 {money(totals?.cashTwd ?? 0)}
                {snap?.fx.source === 'fallback' && ' · 匯率為備援值'}
              </span>
              <span className="grow" />
              {canEdit && (
                <button
                  className="btn primary"
                  onClick={() => setModal({ kind: 'cash', row: null })}
                >
                  ＋ 新增帳戶
                </button>
              )}
            </div>
            <CashTable
              rows={snap?.cash ?? []}
              total={totals?.total ?? 0}
              onEdit={canEdit ? (row) => setModal({ kind: 'cash', row }) : undefined}
              onDelete={
                canEdit
                  ? (row) =>
                      ask(
                        '刪除帳戶',
                        `確定要刪除「${row.institution} ${row.currency}」嗎？`,
                        async () => {
                          try {
                            apply(await api.deleteCash(row.id, snap?.version));
                          } catch (e) {
                            if (await handleConflict(e)) return;
                            throw e;
                          }
                        },
                      )
                  : undefined
              }
            />

            {totals && (snap?.cash.length ?? 0) > 0 && (
              <dl className="stat-strip">
                <div>
                  <dt>合計 TWD</dt>
                  <dd>{money(totals.cashTwd)}</dd>
                </div>
                {currencyTotals.map((c) => (
                  <div key={c.currency}>
                    <dt>
                      {c.currency}
                      {c.currency !== 'TWD' && ` · ${c.rate.toFixed(3)}`}
                    </dt>
                    <dd>{money(c.amount)}</dd>
                  </div>
                ))}
                <div>
                  <dt>佔總資產</dt>
                  <dd>
                    {totals.total > 0 ? ((totals.cashTwd / totals.total) * 100).toFixed(1) : '0.0'}%
                  </dd>
                </div>
              </dl>
            )}
          </MotionPanel>
        )}

        {page === 'cash' && (
          <MotionPanel className="glass panel" style={{ marginTop: 16 }} index={3}>
            <div className="panel-head">
              <h2>換匯／轉帳紀錄</h2>
              <span className="sub">
                {fxList ? `${fxList.summary.count} 筆` : '手動記錄'}
              </span>
              <span className="grow" />
              {canEdit && (
                <button className="btn primary" onClick={() => setModal({ kind: 'fx' })}>
                  ＋ 記一筆換匯
                </button>
              )}
            </div>
            {fxNotice && <div className="notice info">{fxNotice}</div>}
            {fxErr && <div className="notice err">{fxErr}</div>}
            <FxTable
              rows={fxList?.transfers ?? []}
              onEdit={canEdit ? (row) => setModal({ kind: 'fx', row }) : undefined}
              onDelete={
                canEdit
                  ? (row) =>
                      ask(
                        '刪除換匯紀錄',
                        `確定刪除 ${row.date}「${row.fromAmount} ${row.fromCurrency} → ${row.toAmount} ${row.toCurrency}」？\n\n現金餘額不會跟著還原。`,
                        async () => {
                          try {
                            await api.deleteFx(row.id);
                            setFxNotice('');
                            await pullFx();
                          } catch (e) {
                            if (await handleConflict(e)) return;
                            throw e;
                          }
                        },
                      )
                  : undefined
              }
            />
          </MotionPanel>
        )}

        {page === 'liabilities' && (
          <>
            <DueNotice
              rows={snap?.liabilities ?? []}
              onPay={
                canEdit
                  ? (l) =>
                      setModal({
                        kind: 'repayment',
                        preset: { liabilityId: l.id, amount: l.due.suggested ?? 0 },
                      })
                  : undefined
              }
              onDismiss={
                canEdit
                  ? async (l) => {
                      if (!l.due.dueDate) return;
                      try {
                        apply(
                          await api.updateLiability(
                            l.id,
                            {
                              kind: l.kind,
                              institution: l.institution,
                              currency: l.currency,
                              balance: l.balance,
                              rate: l.rate,
                              monthlyPayment: l.monthlyPayment,
                              dueDay: l.dueDay,
                              cashId: l.cashId,
                              dueAckDate: l.due.dueDate,
                              note: l.note,
                            },
                            snap?.version,
                          ),
                        );
                      } catch (e) {
                        if (await handleConflict(e)) return;
                        setError(e instanceof Error ? e.message : '忽略本期失敗');
                      }
                    }
                  : undefined
              }
            />

            <MotionPanel className="glass panel" index={4}>
              <div className="panel-head">
                <h2>負債</h2>
                <span className="sub">
                  合計 {money(totals?.liabilities ?? 0)}
                  {totals ? ` · 淨資產 ${money(totals.netWorth)}` : ''}
                </span>
                <span className="grow" />
                {canEdit && (
                  <button
                    className="btn primary"
                    onClick={() => setModal({ kind: 'liability', row: null })}
                  >
                    ＋ 新增負債
                  </button>
                )}
              </div>
              <LiabilityTable
                rows={snap?.liabilities ?? []}
                cash={snap?.cash ?? []}
                onEdit={canEdit ? (row) => setModal({ kind: 'liability', row }) : undefined}
                onDelete={
                  canEdit
                    ? (row) =>
                        ask(
                          '刪除負債',
                          `確定要刪除「${row.institution}」嗎？\n\n既有的還款紀錄會保留。`,
                          async () => {
                            try {
                              apply(await api.deleteLiability(row.id, snap?.version));
                            } catch (e) {
                              if (await handleConflict(e)) return;
                              throw e;
                            }
                          },
                        )
                    : undefined
                }
              />
            </MotionPanel>

            <MotionPanel className="glass panel" style={{ marginTop: 16 }} index={5}>
              <div className="panel-head">
                <h2>還款紀錄</h2>
                <span className="sub">
                  {repayList ? `${repayList.summary.count} 筆` : '手動記錄'}
                </span>
                <span className="grow" />
                {canEdit && (
                  <button
                    className="btn primary"
                    onClick={() => setModal({ kind: 'repayment', row: null })}
                  >
                    ＋ 記一筆還款
                  </button>
                )}
              </div>
              {repayNotice && <div className="notice info">{repayNotice}</div>}
              {repayErr && <div className="notice err">{repayErr}</div>}
              <RepaymentTable
                rows={repayList?.repayments ?? []}
                onEdit={canEdit ? (row) => setModal({ kind: 'repayment', row }) : undefined}
                onDelete={
                  canEdit
                    ? (row) =>
                        ask(
                          '刪除還款紀錄',
                          `確定刪除 ${row.date}「${row.liabilityName} ${money(row.amount)} ${row.currency}」？\n\n現金餘額與負債餘額都不會跟著還原。`,
                          async () => {
                            try {
                              await api.deleteRepayment(row.id);
                              setRepayNotice('');
                              await pullRepay();
                              await pull();
                            } catch (e) {
                              if (await handleConflict(e)) return;
                              throw e;
                            }
                          },
                        )
                    : undefined
                }
              />
            </MotionPanel>
          </>
        )}

        {page === 'targets' && snap && (
          <>
            <RebalancePanel
              rebalance={snap.rebalance}
              onEdit={canEdit ? () => setModal({ kind: 'targets' }) : undefined}
            />

            <div className="grid-2 even">
              <RebalanceSim
                rebalance={snap.rebalance}
                stockValue={snap.totals.stockMarketValue}
                cashTwd={snap.totals.cashTwd}
              />
              <MotionPanel className="glass panel panel-donut" index={6}>
                <div className="panel-head">
                  <h2>目前配置</h2>
                  <span className="sub">實際比重</span>
                </div>
                <AllocationDonut slices={snap.allocation} total={snap.totals.total} />
              </MotionPanel>
            </div>
          </>
        )}

        {page === 'trades' && (
          <MotionPanel className="glass panel" index={7}>
            <div className="panel-head">
              <h2>交易紀錄</h2>
              <span className="sub">
                {trades ? `${trades.summary.count} 筆 · 手動記錄` : '手動記錄'}
              </span>
              <span className="grow" />
              {canEdit && (
                <button className="btn primary" onClick={() => setModal({ kind: 'trade' })}>
                  ＋ 記一筆交易
                </button>
              )}
            </div>

            {tradeNotice && <div className="notice info">{tradeNotice}</div>}
            {tradesErr && <div className="notice err">{tradesErr}</div>}

            <TradesTable
              rows={trades?.trades ?? []}
              onEdit={canEdit ? (row: Trade) => setModal({ kind: 'trade', row }) : undefined}
              onDelete={
                canEdit
                  ? (row: Trade) =>
                      ask(
                        '刪除交易紀錄',
                        `確定要刪除 ${row.date}「${row.name} ${row.symbol}」這筆${
                          row.side === 'buy' ? '買進' : '賣出'
                        }嗎？\n\n持倉與現金都不會跟著還原 —— 記錯請用「編輯」或自行到持股／現金頁調整。`,
                        async () => {
                          try {
                            await api.deleteTrade(row.id);
                            setTradeNotice('');
                            await pullTrades();
                          } catch (e) {
                            if (await handleConflict(e)) return;
                            throw e;
                          }
                        },
                      )
                  : undefined
              }
            />

            {trades && trades.summary.count > 0 && (
              <dl className="stat-strip">
                <div>
                  <dt>已實現損益（累計）</dt>
                  <dd className={trendClass(trades.summary.realized)}>
                    {signed(trades.summary.realized)}
                  </dd>
                </div>
                <div>
                  <dt>{trades.summary.year} 年已實現</dt>
                  <dd className={trendClass(trades.summary.realizedYtd)}>
                    {signed(trades.summary.realizedYtd)}
                  </dd>
                </div>
                <div>
                  <dt>買進 ／ 賣出</dt>
                  <dd>
                    {trades.summary.buys} ／ {trades.summary.sells} 筆
                  </dd>
                </div>
                <div>
                  <dt>累計手續費</dt>
                  <dd>{money(trades.summary.feeTotal)}</dd>
                </div>
                <div>
                  <dt>累計證交稅</dt>
                  <dd>{money(trades.summary.taxTotal)}</dd>
                </div>
              </dl>
            )}

            {/* 這個數字很容易被誤讀成「總報酬」，所以講清楚它不含什麼 */}
            {trades && trades.summary.sells > 0 && (
              <div className="notice info" style={{ marginTop: 12, marginBottom: 0 }}>
                已實現損益只涵蓋這份清單裡的賣出，成本基礎取記錄當下那批的成本價，
                已扣賣出的手續費與證交稅，但不含當初買進的手續費，也不含股利。
              </div>
            )}
          </MotionPanel>
        )}

        {page === 'history' && <HistoryChart version={Math.floor(updatedAt)} />}
        </PageTransition>
      </main>

      {modal?.kind === 'stock' && (
        <StockModal
          row={modal.row}
          onClose={() => setModal(null)}
          onSave={async (payload) => {
            try {
              const ver = snap?.version;
              const next = modal.row
                ? await api.updateStock(modal.row.id, payload, ver)
                : await api.createStock(payload, ver);
              apply(next);
              setModal(null);
            } catch (e) {
              if (await handleConflict(e)) return;
              throw e;
            }
          }}
        />
      )}

      {modal?.kind === 'cash' && (
        <CashModal
          row={modal.row}
          rates={snap?.fx.rates ?? { TWD: 1 }}
          onClose={() => setModal(null)}
          onSave={async (payload) => {
            try {
              const ver = snap?.version;
              const next = modal.row
                ? await api.updateCash(modal.row.id, payload, ver)
                : await api.createCash(payload, ver);
              apply(next);
              setModal(null);
            } catch (e) {
              if (await handleConflict(e)) return;
              throw e;
            }
          }}
        />
      )}

      {modal?.kind === 'targets' && snap && (
        <TargetsModal
          rebalance={snap.rebalance}
          total={snap.totals.total}
          onClose={() => setModal(null)}
          onSave={async (targets) => {
            try {
              apply(await api.setTargets(targets, snap.version));
              setModal(null);
            } catch (e) {
              if (await handleConflict(e)) return;
              throw e;
            }
          }}
        />
      )}

      {modal?.kind === 'fx' && (
        <FxModal
          cash={snap?.cash ?? []}
          rates={snap?.fx.rates ?? { TWD: 1 }}
          editing={modal.row}
          onClose={() => setModal(null)}
          onSave={async (payload) => {
            try {
              const next = modal.row?.id
                ? await api.updateFx(modal.row.id, payload, snap?.version)
                : await api.createFx(payload, snap?.version);
              apply(next);
              setFxNotice(modal.row?.id ? '已更新換匯紀錄。' : '已記錄換匯／轉帳，現金餘額已更新。');
              await pullFx();
              setModal(null);
            } catch (e) {
              if (await handleConflict(e)) return;
              throw e;
            }
          }}
        />
      )}

      {modal?.kind === 'liability' && (
        <LiabilityModal
          row={modal.row ?? null}
          liabilities={snap?.liabilities ?? []}
          cash={snap?.cash ?? []}
          rates={snap?.fx.rates ?? { TWD: 1 }}
          onClose={() => setModal(null)}
          onSave={async (payload) => {
            try {
              const next = modal.row?.id
                ? await api.updateLiability(modal.row.id, payload, snap?.version)
                : await api.createLiability(payload, snap?.version);
              apply(next);
              setModal(null);
            } catch (e) {
              if (await handleConflict(e)) return;
              throw e;
            }
          }}
        />
      )}

      {modal?.kind === 'repayment' && (
        <RepaymentModal
          liabilities={snap?.liabilities ?? []}
          cash={snap?.cash ?? []}
          editing={modal.row}
          preset={modal.preset}
          onClose={() => setModal(null)}
          onSave={async (payload) => {
            try {
              const next = modal.row?.id
                ? await api.updateRepayment(modal.row.id, payload, snap?.version)
                : await api.createRepayment(payload, snap?.version);
              apply(next);
              setRepayNotice(
                modal.row?.id ? '已更新還款紀錄。' : '已記錄還款，現金與負債餘額已更新。',
              );
              await pullRepay();
              setModal(null);
            } catch (e) {
              if (await handleConflict(e)) return;
              throw e;
            }
          }}
        />
      )}

      {modal?.kind === 'dividend' && (
        <DividendModal
          stocks={snap?.stocks ?? []}
          cash={snap?.cash ?? []}
          presetStockId={modal.stockId}
          onClose={() => setModal(null)}
          onSave={async (payload) => {
            try {
              const next = await api.createDividend(payload, snap?.version);
              apply(next);
              setDivNotice('已記錄股息，現金與該檔已領股利已更新。');
              await pullDiv();
              setModal(null);
            } catch (e) {
              if (await handleConflict(e)) return;
              throw e;
            }
          }}
        />
      )}

      {modal?.kind === 'trade' && (
        <TradeModal
          stocks={snap?.stocks ?? []}
          cash={snap?.cash ?? []}
          editing={modal.row}
          onClose={() => setModal(null)}
          onSave={async (payload) => {
            try {
              const next = modal.row?.id
                ? await api.updateTrade(modal.row.id, payload, snap?.version)
                : await api.createTrade(payload, snap?.version);
              apply(next);

              // 賣光一批、甚至整檔被移除，都是「按了記錄」的連帶後果。
              // 使用者不會預期記一筆帳會讓某檔從清單上消失，所以要明說。
              const r = next.tradeResult;
              const parts: string[] = [];
              if (modal.row?.id) parts.push('已更新這筆交易紀錄。');
              if (r?.lotClosed) parts.push('這批已全部賣出，批次已移除。');
              if (r?.stockRemoved) {
                parts.push(
                  `${r.trade.symbol} 已無任何持有批次，該檔一併從持股移除` +
                    (r.lostDividends > 0
                      ? `，累計已領股利 ${money(r.lostDividends)} 元也跟著消失。`
                      : '。'),
                );
              }
              if (r?.cashDelta && r.cashDelta !== 0) {
                parts.push(
                  r.cashDelta > 0
                    ? `已將實收 ${money(r.cashDelta)} 撥入選定的現金帳戶。`
                    : `已從選定的現金帳戶扣除實付 ${money(-r.cashDelta)}。`,
                );
              }
              setTradeNotice(parts.join(''));

              await pullTrades();
              goto('trades');
              setModal(null);
            } catch (e) {
              if (await handleConflict(e)) return;
              throw e;
            }
          }}
        />
      )}

      {modal?.kind === 'sync' && (
        <SyncModal
          connection={snap?.connection}
          onClose={() => setModal(null)}
          onApplied={(next) => apply(next)}
        />
      )}

      {modal?.kind === 'settings' && (
        <SettingsModal
          onClose={() => setModal(null)}
          onChanged={() => void pull(true)}
          showBrokerSettings={canBroker}
        />
      )}

      {modal?.kind === 'confirm' && (
        <ConfirmDialog
          title={modal.title}
          body={modal.body}
          onCancel={() => setModal(null)}
          onConfirm={async () => {
            await modal.run();
            setModal(null);
          }}
        />
      )}
    </div>
  );
}
