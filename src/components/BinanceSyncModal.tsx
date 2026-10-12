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
import InventorySyncSources, { type InventorySyncSource } from './InventorySyncSources';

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
  const [confirm, setConfirm] = useState<{ title: string; body: string } | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const loadPlan = async (completedMessage?: string) => {
    setBusy(true);
    setSelected(new Set());
    setRemoving(new Set());
    setCosts({});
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
      const completedMessage = `已同步 ${selected.size} 種，移除 ${removing.size} 種幣安批次。`;
      setMessage(completedMessage);
      await loadPlan(completedMessage);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '同步失敗，持倉未變更');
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

  return <>
    <Modal
      title="同步庫存"
      description="讀取現貨帳戶的可用量與鎖定量；先比對再套用，只替換幣安批次。"
      maxWidth={620}
      height={620}
      onClose={onClose}
      footer={<>
        <span className="footer-note">買入成本不會由幣安餘額提供</span>
        <Dialog.Close asChild><button ref={cancelRef} type="button" className="btn" disabled={busy}>取消</button></Dialog.Close>
        {configured && <button type="button" className="btn primary" disabled={busy || selected.size + removing.size === 0}
          onClick={apply}>
          {busy ? '處理中…' : `套用 ${selected.size + removing.size} 種`}
        </button>}
      </>}
    >
      <div className="mf-stack">
        {remote && <div className="notice info">使用 Windows 已設定的唯讀幣安金鑰查詢；金鑰設定與移除已無部位的批次請在 Windows 操作。</div>}
        <InventorySyncSources source="binance" connection={connection} disabled={busy} onChange={onSourceChange} />
        {configured === false && <>
          <div className="notice info">{remote ? 'Windows 尚未設定幣安 API Key，請到 Windows 的「設定 › 幣安」設定後再同步。' : '尚未設定幣安 API Key，請到「設定 › 幣安」設定後再同步。'}</div>
          {onOpenSettings && <button type="button" className="btn primary" onClick={onOpenSettings}>前往幣安設定</button>}
        </>}
        {message && <div className="notice info" role="status">{message}</div>}
        {plan?.items.some((item) => item.action === 'untagged') &&
          <div className="notice err">有幣種含未標記來源的批次；請先編輯持股，指定該批次屬於幣安或其他來源。</div>}
        {plan && plan.items.length > 0 && <table className={narrow ? 'mf-table mf-table--narrow' : 'mf-table'}>
          <thead><tr><th>選擇</th><th>幣種</th>{!narrow && <th>狀態</th>}<th className="r">{narrow ? '本地 → 幣安' : '本地幣安'}</th>{!narrow && <th className="r">幣安現貨</th>}</tr></thead>
          <tbody>{plan.items.map((row) => {
            const editable = row.action === 'add' || row.action === 'update';
            const removable = !remote && row.action === 'local-only';
            return <tr key={row.symbol}>
              <td>{(editable || removable) && <input type="checkbox" className="mf-checkbox"
                aria-label={`${removable ? '移除' : '同步'} ${row.symbol}`}
                checked={removable ? removing.has(row.symbol) : selected.has(row.symbol)}
                onChange={() => removable ? toggle(row.symbol, removing, setRemoving) : toggle(row.symbol, selected, setSelected)} />}</td>
              <td><strong>{row.symbol}</strong>
                {narrow && <div className="mf-table-sub">{row.action === 'add' ? '新增' : row.action === 'update' ? '更新數量' : row.action === 'same' ? '一致' : row.action === 'untagged' ? '待標記' : '已無部位'}</div>}
                {row.otherShares > 0 && <div className="mf-table-sub">其他來源 {quantity(row.otherShares)}</div>}
                {row.untaggedShares > 0 && <div className="mf-table-sub">未標記來源 {quantity(row.untaggedShares)}</div>}
                {editable && row.action === 'add' && selected.has(row.symbol) && <label className="mf-table-sub">
                  買入成本 USD／單位
                  <TextInput type="number" min="0" step="any" value={costs[row.symbol] ?? ''}
                    onChange={(e) => setCosts((current) => ({ ...current, [row.symbol]: e.target.value }))}
                    aria-label={`${row.symbol} 買入成本`} />
                </label>}
              </td>
              {!narrow && <td>{row.action === 'add' ? '新增' : row.action === 'update' ? '更新數量' : row.action === 'same' ? '一致' : row.action === 'untagged' ? '待標記' : '已無部位'}</td>}
              <td className="r num">{quantity(row.localShares)}{narrow && ` → ${quantity(row.remoteShares)}`}</td>
              {!narrow && <td className="r num">{quantity(row.remoteShares)}</td>}
            </tr>;
          })}</tbody>
        </table>}
        {plan?.removable.length ? <div className="notice info">已無部位的幣種預設不移除；勾選後會再請你確認。其他平台與未標記的批次不受影響。</div> : null}
      </div>
    </Modal>
    {confirm && <ConfirmDialog title={confirm.title} confirmLabel="確定移除" body={confirm.body}
      onCancel={() => setConfirm(null)} onConfirm={run}
      onAfterConfirm={() => { setConfirm(null); cancelRef.current?.focus(); }} />}
  </>;
}
