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
import { ChangeSummary, DiffCells, DiffGroup, DiffTable, SyncNote, SyncStatus, SyncSteps } from './sync/SyncKit';

interface Props {
  remote?: boolean;
  version?: number;
  connection?: Connection;
  onSourceChange?: (source: InventorySyncSource) => void;
  onOpenSettings?: () => void;
  onClose: () => void;
  onApplied: (snapshot: Snapshot) => void;
}

const quantity = (value: number | null) => value == null ? '—' : holdingQty(value, { category: 'crypto', currency: 'USD' });

export default function BinanceSyncModal({ remote = false, version, connection, onSourceChange, onOpenSettings, onClose, onApplied }: Props) {
  const narrow = useIsMobile();
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [plan, setPlan] = useState<BinanceSyncPlan | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [removing, setRemoving] = useState<Set<string>>(new Set());
  const [costs, setCosts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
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
      if (!completedMessage) setMessage(next.actionable.length || next.removable.length ? '請勾選要同步的項目，並填入新增幣種的買入成本。' : '幣安現貨與本地紀錄一致。');
    } catch (error) {
      setPlan(null);
      const detail = error instanceof Error ? error.message : '查詢失敗';
      setMessage(completedMessage ? `${completedMessage} 重新讀取差異失敗：${detail}` : detail);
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
      if (active) setMessage(error instanceof Error ? error.message : '無法讀取幣安設定');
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

  const run = async () => {
    setBusy(true);
    try {
      const newCosts: Record<string, number> = {};
      for (const row of plan?.items ?? []) {
        if (row.action !== 'add' || !selected.has(row.symbol)) continue;
        const raw = costs[row.symbol]?.trim();
        const value = Number(raw);
        if (!raw || !Number.isFinite(value) || value < 0) throw new Error(`請填寫 ${row.symbol} 的買入成本（USD）`);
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
  const failed = !busy && configured !== null && !plan && Boolean(message);
  const partial = /失敗/.test(message) && applied;
  const step = applied ? 3 : configured === false || !plan ? 0 : busy ? 2 : 1;
  const selectedAdd = syncable.filter((row) => row.action === 'add' && selected.has(row.symbol)).length;

  const row = (r: Row) => {
    const editable = r.action === 'add' || r.action === 'update';
    const removable = !remote && r.action === 'local-only';
    const checked = removable ? removing.has(r.symbol) : selected.has(r.symbol);
    return (
      <tr key={r.symbol} className={removable && checked ? 'is-removing' : undefined}>
        <td className="sy-check">
          {(editable || removable) && (
            <input
              type="checkbox"
              className="sy-checkbox"
              aria-label={`${removable ? '移除' : '同步'} ${r.symbol}`}
              checked={checked}
              onChange={() => (removable ? toggle(r.symbol, removing, setRemoving) : toggle(r.symbol, selected, setSelected))}
            />
          )}
        </td>
        <td>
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
          {r.action === 'add' && selected.has(r.symbol) && (
            <label className="sy-inline-field">
              <span>買入成本 USD／單位</span>
              <TextInput
                type="number"
                min="0"
                step="any"
                value={costs[r.symbol] ?? ''}
                onChange={(e) => setCosts((current) => ({ ...current, [r.symbol]: e.target.value }))}
                aria-label={`${r.symbol} 買入成本`}
              />
            </label>
          )}
        </td>
        <DiffCells
          narrow={narrow}
          local={quantity(r.localShares)}
          remote={<span className={r.action === 'update' ? 'is-changed' : undefined}>{quantity(r.remoteShares)}</span>}
        />
      </tr>
    );
  };

  const table = (rows: Row[]) => (
    <DiffTable narrow={narrow} item="幣種" local="本地幣安" remote="幣安現貨">
      {rows.map(row)}
    </DiffTable>
  );

  return <>
    <Modal
      title="同步庫存"
      description="讀取現貨帳戶的可用量與鎖定量。"
      maxWidth={620}
      // 跟著內容伸縮，最多 720（跟券商同步同一個視窗，大小規則一樣）
      maxHeight={720}
      className="mf-modal sy-modal"
      onClose={onClose}
      footer={<>
        <span className="footer-note sy-foot">
          {plan && (
            <ChangeSummary parts={[
                ['新增', selectedAdd],
                ['更新', selected.size - selectedAdd],
                ['移除', removing.size],
              ]} />
          )}
        </span>
        <Dialog.Close asChild><button ref={cancelRef} type="button" className="btn" disabled={busy}>取消</button></Dialog.Close>
        {/* 讀取餘額時勾選會先清空（鈕本來就停用）；有勾選又 busy 才是套用中，才轉圈 */}
        {configured && <Button className="btn primary" disabled={busy || selected.size + removing.size === 0}
          status={applyResult ?? (busy && selected.size + removing.size > 0 ? 'busy' : 'idle')} busyLabel="處理中…"
          doneLabel="已套用" errorLabel="未套用" onClick={apply}>
          {`套用 ${selected.size + removing.size} 種`}
        </Button>}
      </>}
    >
      <div className="sy-stack">
        <InventorySyncSources source="binance" connection={connection} disabled={busy} onChange={onSourceChange} />
        <SyncSteps steps={['讀取幣安', '勾選差異', '套用']} current={step} error={configured === false || failed} busy={busy} />
        {remote && <SyncNote>使用 Windows 已設定的唯讀幣安金鑰查詢；金鑰設定與移除已無部位的批次請在 Windows 操作。</SyncNote>}
        {configured === false && (
          <div className="sy-setup">
            <SyncNote tone="warn">{remote ? 'Windows 尚未設定幣安 API Key，請到 Windows 的「設定 › 幣安」設定後再同步。' : '尚未設定幣安 API Key，請到「設定 › 幣安」設定後再同步。'}</SyncNote>
            {onOpenSettings && <button type="button" className="btn primary" onClick={onOpenSettings}>前往幣安設定</button>}
          </div>
        )}
        {message && (
          <SyncStatus
            kind="info"
            busy={busy}
            warn={failed || partial}
            next={!busy && !applied && plan && (syncable.length > 0 || (gone.length > 0 && !remote))
              ? '勾選要處理的項目；新增的幣種要填買入成本，移除會再確認一次。'
              : undefined}
            action={failed ? <button type="button" className="btn sm" onClick={() => void loadPlan()}>重新查詢</button> : undefined}
          >
            {message}
          </SyncStatus>
        )}
        {untagged.length > 0 &&
          <SyncNote tone="warn">有幣種含未標記來源的批次；請先編輯持股，指定該批次屬於幣安或其他來源。</SyncNote>}
        {syncable.length > 0 && (
          <DiffGroup title="可同步" count={syncable.length} note="勾選的幣種會用幣安現貨的數量取代這裡的幣安批次。">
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
          <DiffGroup title="要先標記來源" count={untagged.length} tone="warn">
            {table(untagged)}
          </DiffGroup>
        )}
        {same.length > 0 && (
          <DiffGroup title="一致" count={same.length} folded>
            {table(same)}
          </DiffGroup>
        )}
      </div>
    </Modal>
    {confirm && <ConfirmDialog title={confirm.title} confirmLabel="確定移除" body={confirm.body}
      onCancel={() => setConfirm(null)} onConfirm={run}
      onAfterConfirm={() => { setConfirm(null); cancelRef.current?.focus(); }} />}
  </>;
}
