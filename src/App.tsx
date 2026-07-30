import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';
import type { CashRow, Snapshot, StockRow } from './types';
import { intervalLabel, money, timeAgo } from './format';
import { loadIncludeDividends, saveIncludeDividends } from './prefs';
import SummaryCards from './components/SummaryCards';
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
  const [mode, setMode] = useState<'class' | 'holding'>('class');
  const [withDividends, setWithDividends] = useState(loadIncludeDividends);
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
  const dotClass = live ? 'live' : anySdk ? 'warn' : 'off';
  const connLabel =
    live && conn && active
      ? `${conn.providers[active].label}行情`
      : anySdk
        ? '未連線'
        : '未安裝 SDK';

  const totals = snap?.totals;
  const slices = snap ? (mode === 'class' ? snap.allocation : snap.holdingAllocation) : [];

  const ask = (title: string, body: string, run: () => Promise<void>) =>
    setModal({ kind: 'confirm', title, body, run });

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" />
          <div>
            <h1>資產配置</h1>
            <p>
              {updatedAt ? `更新於 ${timeAgo(updatedAt)}` : '載入中…'}
              {snap && ` · 每 ${intervalLabel(snap.refreshSeconds)}自動更新`}
            </p>
          </div>
        </div>

        <span className="topbar-spacer" />

        <div className="topbar-total">
          <div className="label">總資產 TWD</div>
          <div className="value">{money(totals?.total ?? 0)}</div>
        </div>

        <div
          className="seg-toggle"
          role="radiogroup"
          aria-label="損益是否含已領股利"
          title="切換損益是否計入已領股利"
        >
          {[
            { on: false, label: '不含息' },
            { on: true, label: '含息' },
          ].map((opt) => (
            <button
              key={opt.label}
              role="radio"
              aria-checked={withDividends === opt.on}
              className={withDividends === opt.on ? 'on' : ''}
              onClick={() => {
                setWithDividends(opt.on);
                saveIncludeDividends(opt.on);
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <span className="pill" title={conn?.message ?? ''}>
          <span className={`dot ${dotClass}`} />
          {connLabel}
        </span>

        <button className="btn" onClick={manualRefresh} disabled={busy}>
          <span className={busy ? 'spin' : ''} style={{ display: 'inline-block' }}>
            ⟳
          </span>{' '}
          更新
        </button>
        <button className="btn icon" title="連線設定" onClick={() => setModal({ kind: 'settings' })}>
          ⚙
        </button>
      </header>

      <div className="scroll">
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
            <span className="grow">
              兩家券商都尚未連上（{conn?.message}）。目前以成本價估算市值，任一家登入後即會顯示即時報價。
            </span>
            <button className="btn" onClick={() => setModal({ kind: 'settings' })}>
              前往設定
            </button>
          </div>
        )}

        {totals && <SummaryCards t={totals} withDividends={withDividends} />}

        <HistoryChart version={Math.floor(updatedAt)} />

        <div className="grid-2">
          <section className="glass panel">
            <div className="panel-head">
              <h2>資產配置</h2>
              <span className="grow" />
              <div className="seg-toggle">
                <button className={mode === 'class' ? 'on' : ''} onClick={() => setMode('class')}>
                  類別
                </button>
                <button className={mode === 'holding' ? 'on' : ''} onClick={() => setMode('holding')}>
                  個別
                </button>
              </div>
            </div>
            <AllocationDonut slices={slices} total={totals?.total ?? 0} />
          </section>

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
              withDividends={withDividends}
              onEdit={(row) => setModal({ kind: 'stock', row })}
              onDelete={(row) =>
                ask('刪除持股', `確定要刪除「${row.name} ${row.symbol}」嗎？此動作無法復原。`, async () => {
                  apply(await api.deleteStock(row.id));
                })
              }
            />
          </section>
        </div>

        {snap && totals && (
          <RebalancePanel
            rebalance={snap.rebalance}
            totals={totals}
            feeDiscount={snap.fees.discount}
            onEdit={() => setModal({ kind: 'targets' })}
          />
        )}

        <section className="glass panel">
          <div className="panel-head">
            <h2>現金帳戶</h2>
            <span className="sub">
              合計 {money(totals?.cashTwd ?? 0)} · 匯率來源{' '}
              {snap?.fx.source === 'online' ? '即時' : '備援設定'}
              {snap?.fx.rates.JPY ? ` · JPY ${snap.fx.rates.JPY.toFixed(4)}` : ''}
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
        </section>
      </div>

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
        <SyncModal onClose={() => setModal(null)} onApplied={(next) => apply(next)} />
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
