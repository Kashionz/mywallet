import { useEffect, useRef, useState } from 'react';
import * as Dialog from 'radix-ui/dialog';
import { api } from '../api';
import { remoteApply, remoteJob } from '../remoteSync';
import type { BinanceSyncPlan, Connection, Snapshot } from '../types';
import { holdingQty, twdMoney } from '../format';
import Modal from './Modal';
import ConfirmDialog from './ConfirmDialog';
import { TextInput } from './form';
import { useIsMobile } from '../hooks/useMediaQuery';
import Button from './Button';
import { useResultFlash } from '../hooks/useResultFlash';
import InventorySyncSources, { type InventorySyncSource } from './InventorySyncSources';
import { ChangeSummary, DiffGroup, DiffRow, DiffTable, SameList, SyncNote, SyncStatus, SyncSteps } from './sync/SyncKit';
import { MobileDiffSkeleton, StaleWhile, useSoftShrink } from './sync/SyncKitMobile';

interface Props {
  remote?: boolean;
  version?: number;
  connection?: Connection;
  onSourceChange?: (source: InventorySyncSource) => void;
  onOpenSettings?: () => void;
  onClose: () => void;
  onApplied: (snapshot: Snapshot) => void;
}

/** 手機卡片上的字：這一列會發生什麼 */
const TAG: Record<BinanceSyncPlan['items'][number]['action'], string> = {
  add: '新增', update: '更新', same: '一致', untagged: '待標記', 'local-only': '已無部位',
};

const quantity = (value: number | null) => value == null ? '—' : holdingQty(value, { category: 'crypto', currency: 'USD' });

/** 手機的一句結果。怎麼勾、要填什麼寫在各組與各張卡上，這裡不重複 */
const outcome = (p: BinanceSyncPlan): string =>
  p.actionable.length ? `有 ${p.actionable.length} 種可以同步`
    : p.removable.length ? `有 ${p.removable.length} 種在幣安查不到`
    : p.items.some((r) => r.action === 'untagged') ? '有幣種要先標記來源'
    : '幣安現貨與本地紀錄一致';

export default function BinanceSyncModal({ remote = false, version, connection, onSourceChange, onOpenSettings, onClose, onApplied }: Props) {
  const mobile = useIsMobile();
  const root = useSoftShrink();
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [plan, setPlan] = useState<BinanceSyncPlan | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [removing, setRemoving] = useState<Set<string>>(new Set());
  const [costs, setCosts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [applying, setApplying] = useState(false);
  /** 連「有沒有設定」都讀不到（手機）：要講失敗、給重試，不能停在看起來還在跑的樣子 */
  const [statusFailed, setStatusFailed] = useState(false);
  /** 勾了新增卻沒填成本的那個幣種：錯誤標在它自己的欄位上 */
  const [missingCost, setMissingCost] = useState<string | null>(null);
  /** 剛套用完：步驟列停在「完成」，再勾一項就回到「勾選差異」 */
  const [applied, setApplied] = useState(false);
  const [confirm, setConfirm] = useState<{ title: string; body: string } | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  /** 套用鈕上閃一下結果（成本沒填、套用失敗的訊息在內容上面，鈕自己也搖一下） */
  const [applyResult, flashApply] = useResultFlash();

  const loadPlan = async (completedMessage?: string) => {
    setBusy(true);
    setSelected(new Set());
    setRemoving(new Set());
    setCosts({});
    setApplied(Boolean(completedMessage));
    setMessage(completedMessage ?? '正在讀取幣安現貨餘額…');
    try {
      const next = remote ? await remoteJob<BinanceSyncPlan>('binance.plan', {}, setMessage) : await api.binancePlan();
      setPlan(next);
      if (!completedMessage) setMessage(
        mobile
          ? outcome(next)
          : next.actionable.length || next.removable.length ? '請勾選要同步的項目，並填入新增幣種的買入成本。' : '幣安現貨與本地紀錄一致。',
      );
    } catch (error) {
      setPlan(null);
      const detail = error instanceof Error ? error.message : '查詢失敗';
      setMessage(completedMessage ? `${completedMessage} 重新讀取差異失敗：${detail}` : detail);
    } finally {
      setBusy(false);
    }
  };

  /** 讀設定失敗後的重試（手機） */
  const retryStatus = async () => {
    setStatusFailed(false);
    setBusy(true);
    setMessage('正在讀取幣安設定…');
    try {
      const status = remote ? await remoteJob<{ configured: boolean }>('binance.status', {}, setMessage) : await api.binanceStatus();
      setConfigured(status.configured);
      setMessage('');
      if (status.configured) await loadPlan();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '無法讀取幣安設定');
      setStatusFailed(true);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    let active = true;
    void (remote ? remoteJob<{ configured: boolean }>('binance.status', {}, setMessage) : api.binanceStatus()).then((status) => {
      if (!active) return;
      setConfigured(status.configured);
      if (status.configured) void loadPlan();
    }).catch((error) => {
      if (!active) return;
      setMessage(error instanceof Error ? error.message : '無法讀取幣安設定');
      setStatusFailed(true);
    });
    return () => { active = false; };
    // 只在視窗打開時查一次；帳戶拒絕時不自動重試。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggle = (symbol: string, current: Set<string>, setter: (next: Set<string>) => void) => {
    setApplied(false);
    const next = new Set(current);
    if (next.has(symbol)) next.delete(symbol);
    else next.add(symbol);
    setter(next);
  };

  /** 手機的鍵盤跟清單都長：第一個沒填的捲到中間、直接可以打字 */
  const askCost = (symbol: string) => {
    setMissingCost(symbol);
    requestAnimationFrame(() => {
      const el = root.current?.querySelector<HTMLInputElement>(`input[data-cost="${CSS.escape(symbol)}"]`);
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: 'center' });
    });
  };

  const run = async () => {
    setBusy(true);
    setApplying(true);
    setMissingCost(null);
    try {
      const newCosts: Record<string, number> = {};
      for (const row of plan?.items ?? []) {
        if (row.action !== 'add' || !selected.has(row.symbol)) continue;
        const raw = costs[row.symbol]?.trim();
        const value = Number(raw);
        if (!raw || !Number.isFinite(value) || value < 0) {
          if (mobile) askCost(row.symbol);
          throw new Error(`請填寫 ${row.symbol} 的買入成本（USD）`);
        }
        newCosts[row.symbol] = value;
      }
      const next = remote ? await remoteApply('binance.apply', { symbols: [...selected], costs: newCosts, version: plan?.version }, setMessage)
        : await api.binanceApply([...selected], newCosts, [...removing], version);
      onApplied(next);
      flashApply('done');
      const completedMessage = `已同步 ${selected.size} 種，移除 ${removing.size} 種幣安批次。`;
      setMessage(completedMessage);
      await loadPlan(completedMessage);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '同步失敗，持倉未變更');
      flashApply('error');
      throw error;
    } finally {
      setBusy(false);
      setApplying(false);
    }
  };

  const apply = () => {
    if (!removing.size) {
      void run().catch(() => {});
      return;
    }
    // 套用後重讀會清空選取；確認內容要保留到確認框退場完成。
    setConfirm({
      title: `移除 ${removing.size} 種幣安批次`,
      body: (plan?.items ?? []).filter((row) => removing.has(row.symbol))
        .map((row) => `${row.symbol}：移除幣安 ${quantity(row.localShares)}${row.removesStock ? `，整筆持股會移除${row.stockDividends ? `，累計收益 ${twdMoney(row.stockDividends)} 會消失` : ''}` : '，其他來源保留'}`)
        .join('\n'),
    });
  };

  type Row = BinanceSyncPlan['items'][number];
  const items = plan?.items ?? [];
  const syncable = items.filter((row) => row.action === 'add' || row.action === 'update');
  const gone = items.filter((row) => row.action === 'local-only');
  const untagged = items.filter((row) => row.action === 'untagged');
  const same = items.filter((row) => row.action === 'same');
  // 讀取失敗（帳戶拒絕、逾時）時 plan 是 null、configured 是 true
  const failed = !busy && (configured !== null || (mobile && statusFailed)) && !plan && Boolean(message);
  const partial = /失敗/.test(message) && applied;
  const step = applied ? 3 : configured === false || !plan ? 0 : busy ? 2 : 1;
  /** 套用完、沒有再勾別的：沒有東西可以取消了，操作列剩一顆「完成」 */
  const done = mobile && applied && !busy && selected.size + removing.size === 0;
  const loading = mobile && configured !== false && !plan && !failed && !applied;
  const text = message || (loading ? '正在讀取幣安現貨餘額…' : '');
  const selectedAdd = syncable.filter((row) => row.action === 'add' && selected.has(row.symbol)).length;

  const row = (r: Row) => {
    const editable = r.action === 'add' || r.action === 'update';
    const removable = !remote && r.action === 'local-only';
    const checked = removable ? removing.has(r.symbol) : selected.has(r.symbol);
    return (
      <DiffRow
        key={r.symbol}
        checked={checked}
        removing={removable}
        tag={
          <span className={`mx-tag${removable && checked ? ' is-danger' : editable ? ' is-act' : ' is-warn'}`}>
            {removable && checked ? '移除' : TAG[r.action]}
          </span>
        }
        check={
          editable || removable ? (
            <input
              type="checkbox"
              className="sy-checkbox"
              aria-label={`${removable ? '移除' : '同步'} ${r.symbol}`}
              checked={checked}
              onChange={() => (removable ? toggle(r.symbol, removing, setRemoving) : toggle(r.symbol, selected, setSelected))}
            />
          ) : null
        }
        local={quantity(r.localShares)}
        remote={<span className={r.action === 'update' ? 'is-changed' : undefined}>{quantity(r.remoteShares)}</span>}
        extra={
          mobile && r.action === 'update' && r.localShares != null && r.remoteShares != null ? (
            <span>差 {r.remoteShares > r.localShares ? '+' : '−'}{quantity(Math.abs(r.remoteShares - r.localShares))}</span>
          ) : undefined
        }
        actions={
          r.action === 'add' && selected.has(r.symbol) ? (
            <label className={mobile ? 'mx-diff-field' : 'sy-inline-field'}>
              <span>
                買入成本 USD／單位
                {missingCost === r.symbol && mobile && <small id={`cost-${r.symbol}`}>請填買入成本</small>}
              </span>
              <TextInput
                type="number"
                min="0"
                step="any"
                value={costs[r.symbol] ?? ''}
                onChange={(e) => {
                  setCosts((current) => ({ ...current, [r.symbol]: e.target.value }));
                  if (missingCost === r.symbol) {
                    setMissingCost(null);
                    if (plan) setMessage(outcome(plan));
                  }
                }}
                {...(mobile ? {
                  'data-cost': r.symbol, placeholder: '0', inputMode: 'decimal' as const, enterKeyHint: 'done' as const,
                  ...(missingCost === r.symbol ? { 'aria-invalid': true, 'aria-describedby': `cost-${r.symbol}` } : {}),
                } : {})}
                aria-label={`${r.symbol} 買入成本`}
              />
            </label>
          ) : undefined
        }
      >
        <div className="sy-name">
          <span className="c">{r.symbol}</span>
        </div>
        {r.action === 'add' && <div className="sy-sub">這裡還沒記，會新增一批</div>}
        {r.otherShares > 0 && <div className="sy-sub">其他來源 {quantity(r.otherShares)}，不會動到</div>}
        {r.untaggedShares > 0 && <div className="sy-sub">未標記來源 {quantity(r.untaggedShares)}</div>}
        {r.action === 'local-only' && (
          <div className={removable && checked ? 'sy-sub is-danger' : 'sy-sub'}>
            {remote
              ? '要移除請到 Windows 操作'
              : r.removesStock
                ? `勾選＝整筆持股移除${r.stockDividends ? `，累計收益 ${twdMoney(r.stockDividends)} 會消失` : ''}`
                : '勾選＝只刪幣安批次，其他來源保留'}
          </div>
        )}
      </DiffRow>
    );
  };

  const table = (rows: Row[]) => (
    <DiffTable item="幣種" local="本地幣安" remote="幣安現貨">
      {rows.map(row)}
    </DiffTable>
  );

  const groups = (
    <>
      {syncable.length > 0 && (
        <DiffGroup title="可同步" count={syncable.length} note={mobile ? '用現貨帳戶的數量（含鎖定量）取代這裡的幣安批次。' : '勾選的幣種會用幣安現貨的數量取代這裡的幣安批次。'}>
          {table(syncable)}
        </DiffGroup>
      )}
      {gone.length > 0 && (
        <DiffGroup
          title="幣安已無部位"
          count={gone.length}
          tone="warn"
          note="已無部位的幣種預設不移除；勾選後會再請你確認。其他平台與未標記的批次不受影響。"
        >
          {table(gone)}
        </DiffGroup>
      )}
      {untagged.length > 0 && (
        <DiffGroup title="要先標記來源" count={untagged.length} tone="warn" note={mobile ? '有批次沒標來源；先到編輯持股指定它屬於幣安或其他平台。' : undefined}>
          {table(untagged)}
        </DiffGroup>
      )}
      {same.length > 0 && (
        <DiffGroup title="一致" count={same.length} folded>
          {mobile ? (
            <SameList
              label="跟幣安一致的幣種"
              rows={same.map((r) => ({ key: r.symbol, name: <div className="sy-name"><span className="c">{r.symbol}</span></div>, value: quantity(r.localShares) }))}
            />
          ) : table(same)}
        </DiffGroup>
      )}
    </>
  );

  return <>
    <Modal
      title="同步庫存"
      // 手機跟券商庫存是同一張彈出、只換來源，標題區不能跟著跳高；這句改寫在下面那組的說明
      description={mobile ? undefined : '讀取現貨帳戶的可用量與鎖定量。'}
      maxWidth={620}
      // 跟著內容伸縮，最多 720（跟券商同步同一個視窗，大小規則一樣）
      maxHeight={720}
      className={mobile ? 'mx-sync-sheet' : 'mf-modal sy-modal'}
      onClose={onClose}
      footer={done ? (
        <Dialog.Close asChild><button ref={cancelRef} type="button" className="btn primary">完成</button></Dialog.Close>
      ) : mobile && (failed || configured === false) ? undefined : <>
        <span className={mobile ? 'footer-note' : 'footer-note sy-foot'}>
          {plan && (
            <ChangeSummary parts={[
                ['新增', selectedAdd],
                ['更新', selected.size - selectedAdd],
                ['移除', removing.size],
              ]} />
          )}
        </span>
        <Dialog.Close asChild><button ref={cancelRef} type="button" className="btn" disabled={mobile ? applying : busy}>取消</button></Dialog.Close>
        {/* 讀取餘額時勾選會先清空（鈕本來就停用）；有勾選又 busy 才是套用中，才轉圈 */}
        {configured && <Button className="btn primary" disabled={busy || selected.size + removing.size === 0}
          status={applyResult ?? ((mobile ? applying : busy && selected.size + removing.size > 0) ? 'busy' : 'idle')} busyLabel="處理中…"
          doneLabel="已套用" errorLabel="未套用" onClick={apply}>
          {`套用 ${selected.size + removing.size} 種`}
        </Button>}
      </>}
    >
      <div ref={root} className={mobile ? 'mx-sync' : 'sy-stack'}>
        <InventorySyncSources source="binance" connection={connection} disabled={busy} applying={applying} onChange={onSourceChange} />
        <SyncSteps steps={['讀取幣安', '勾選差異', '套用']} current={step} error={configured === false || failed} busy={busy || loading} />
        {remote && <SyncNote>使用 Windows 已設定的唯讀幣安金鑰查詢；金鑰設定與移除已無部位的批次請在 Windows 操作。</SyncNote>}
        {configured === false && (
          <div className={mobile ? 'mx-setup' : 'sy-setup'}>
            <SyncNote tone="warn">{remote ? 'Windows 尚未設定幣安 API Key，請到 Windows 的「設定 › 幣安」設定後再同步。' : '尚未設定幣安 API Key，請到「設定 › 幣安」設定後再同步。'}</SyncNote>
            {onOpenSettings && <button type="button" className="btn primary" onClick={onOpenSettings}>前往幣安設定</button>}
          </div>
        )}
        {text && (
          <SyncStatus
            kind={mobile && missingCost ? 'err' : mobile && applied && !partial ? 'ok' : 'info'}
            busy={mobile ? !applied && (busy || loading) : busy}
            warn={failed || partial}
            next={!mobile && !busy && !applied && plan && (syncable.length > 0 || (gone.length > 0 && !remote))
              ? '勾選要處理的項目；新增的幣種要填買入成本，移除會再確認一次。'
              : undefined}
            action={failed ? <button type="button" className="btn sm" onClick={() => void (configured === null ? retryStatus() : loadPlan())}>重新查詢</button> : undefined}
          >
            {text}
          </SyncStatus>
        )}
        {untagged.length > 0 && !mobile &&
          <SyncNote tone="warn">有幣種含未標記來源的批次；請先編輯持股，指定該批次屬於幣安或其他來源。</SyncNote>}
        {mobile ? <StaleWhile busy={busy}>{loading ? <MobileDiffSkeleton /> : groups}</StaleWhile> : groups}
      </div>
    </Modal>
    {confirm && <ConfirmDialog title={confirm.title} confirmLabel="確定移除" body={confirm.body}
      onCancel={() => setConfirm(null)} onConfirm={run}
      onAfterConfirm={() => { setConfirm(null); cancelRef.current?.focus(); }} />}
  </>;
}
