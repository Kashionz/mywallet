import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';
import type { CashRow, Page, Snapshot, StockRow } from './types';
import { money } from './format';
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

type Pending =
  | { kind: 'stock'; row: StockRow | null }
  | { kind: 'cash'; row: CashRow | null }
  | { kind: 'settings' }
  | { kind: 'targets' }
  | { kind: 'sync' }
  | { kind: 'confirm'; title: string; body: string; run: () => Promise<void> }
  | null;

export default function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(0);
  const [mode, setMode] = useState<'class' | 'holding' | 'broker'>('class');
  const [page, setPage] = useState<Page>(loadPage);
  const [collapsed, setCollapsed] = useState(loadSidebarCollapsed);
  const [narrow, setNarrow] = useState(false);
  const [modal, setModal] = useState<Pending>(null);
  const timer = useRef<number | null>(null);

  const apply = (s: Snapshot) => {
    setSnap(s);
    setError(null);
    setUpdatedAt(Date.now() / 1000);
  };

  const pull = useCallback(async (force = false) => {
    try {
      apply(force ? await api.refresh() : await api.snapshot());
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '讀取資料時發生錯誤');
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

  const goto = (next: Page) => {
    setPage(next);
    savePage(next);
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
  const anySdk = Boolean(
    conn && (conn.providers.fubon.sdk_installed || conn.providers.sinopac.sdk_installed),
  );
  const connState: 'live' | 'warn' | 'off' = live ? 'live' : anySdk ? 'warn' : 'off';
  const connLabel =
    live && conn && active
      ? `${conn.providers[active].label}行情`
      : anySdk
        ? '未連線'
        : '未安裝 SDK';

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
        onSettings={() => setModal({ kind: 'settings' })}
        counts={{ stocks: snap?.stocks.length ?? 0, cash: snap?.cash.length ?? 0 }}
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

        {!error && snap && !live && (
          <div className="banner">
            <span className="grow">尚未連上行情，以成本價估算中。{conn?.message}</span>
            <button className="btn" onClick={() => setModal({ kind: 'settings' })}>
              前往設定
            </button>
          </div>
        )}

        {page === 'overview' && (
          <>
            {totals && <SummaryCards t={totals} rows={snap?.stocks ?? []} />}

            {/* 儀表板：一頁看完全局，細節各自留在對應的分頁 */}
            <div className="grid-2">
              <section className="glass panel">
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
              </section>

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
                  onEdit={() => setModal({ kind: 'targets' })}
                  compact
                />
              )}
            </div>
          </>
        )}

        {page === 'stocks' && (
          <section className="glass panel">
            <div className="panel-head">
              <h2>台股持股</h2>
              <span className="sub">
                {snap?.stocks.length ?? 0} 檔 · 市值 {money(totals?.stockMarketValue ?? 0)}
              </span>
              <span className="grow" />
              <button className="btn" onClick={() => setModal({ kind: 'sync' })}>
                ⇅ 券商同步
              </button>
              <button className="btn primary" onClick={() => setModal({ kind: 'stock', row: null })}>
                ＋ 新增持股
              </button>
            </div>
            <StockTable
              rows={snap?.stocks ?? []}
              total={totals?.total ?? 0}
              onEdit={(row) => setModal({ kind: 'stock', row })}
              onDelete={(row) =>
                ask('刪除持股', `確定要刪除「${row.name} ${row.symbol}」嗎？此動作無法復原。`, async () => {
                  apply(await api.deleteStock(row.id));
                })
              }
            />

            {/* 有幾檔取不到報價要講在前面 —— 這些檔的市值與損益都是估算的 */}
            {estimated.length > 0 && (
              <div className="notice info" style={{ marginTop: 12, marginBottom: 0 }}>
                {estimated.map((s) => s.symbol).join('、')} 取不到即時報價，市值以平均成本估算，
                未實現損益會顯示為 0。
              </div>
            )}
          </section>
        )}

        {page === 'stocks' && totals && (snap?.stocks.length ?? 0) > 0 && (
          <div className="grid-2 even">
            <BrokerBreakdown
              rows={snap?.stocks ?? []}
              onSync={() => setModal({ kind: 'sync' })}
            />
            <SellEstimate t={totals} rows={snap?.stocks ?? []} />
          </div>
        )}

        {page === 'cash' && (
          <section className="glass panel">
            <div className="panel-head">
              <h2>現金帳戶</h2>
              <span className="sub">
                合計 {money(totals?.cashTwd ?? 0)}
                {snap?.fx.source === 'fallback' && ' · 匯率為備援值'}
              </span>
              <span className="grow" />
              <button className="btn primary" onClick={() => setModal({ kind: 'cash', row: null })}>
                ＋ 新增帳戶
              </button>
            </div>
            <CashTable
              rows={snap?.cash ?? []}
              total={totals?.total ?? 0}
              onEdit={(row) => setModal({ kind: 'cash', row })}
              onDelete={(row) =>
                ask('刪除帳戶', `確定要刪除「${row.institution} ${row.currency}」嗎？`, async () => {
                  apply(await api.deleteCash(row.id));
                })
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
          </section>
        )}

        {page === 'targets' && snap && (
          <>
            <RebalancePanel
              rebalance={snap.rebalance}
              onEdit={() => setModal({ kind: 'targets' })}
            />

            <div className="grid-2 even">
              <RebalanceSim
                rebalance={snap.rebalance}
                stockValue={snap.totals.stockMarketValue}
                cashTwd={snap.totals.cashTwd}
              />
              <section className="glass panel panel-donut">
                <div className="panel-head">
                  <h2>目前配置</h2>
                  <span className="sub">實際比重</span>
                </div>
                <AllocationDonut slices={snap.allocation} total={snap.totals.total} />
              </section>
            </div>
          </>
        )}

        {page === 'history' && <HistoryChart version={Math.floor(updatedAt)} />}
      </main>

      {modal?.kind === 'stock' && (
        <StockModal
          row={modal.row}
          onClose={() => setModal(null)}
          onSave={async (payload) => {
            const next = modal.row
              ? await api.updateStock(modal.row.id, payload)
              : await api.createStock(payload);
            apply(next);
            setModal(null);
          }}
        />
      )}

      {modal?.kind === 'cash' && (
        <CashModal
          row={modal.row}
          rates={snap?.fx.rates ?? { TWD: 1 }}
          onClose={() => setModal(null)}
          onSave={async (payload) => {
            const next = modal.row
              ? await api.updateCash(modal.row.id, payload)
              : await api.createCash(payload);
            apply(next);
            setModal(null);
          }}
        />
      )}

      {modal?.kind === 'targets' && snap && (
        <TargetsModal
          rebalance={snap.rebalance}
          total={snap.totals.total}
          onClose={() => setModal(null)}
          onSave={async (targets) => {
            apply(await api.setTargets(targets));
            setModal(null);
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
        <SettingsModal onClose={() => setModal(null)} onChanged={() => void pull(true)} />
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
