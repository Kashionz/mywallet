import { useEffect, useState } from 'react';
import * as Dialog from 'radix-ui/dialog';
import { api } from '../api';
import type { BinanceSyncPlan, Connection, Snapshot } from '../types';
import { holdingQty, twdMoney } from '../format';
import Modal from './Modal';
import ConfirmDialog from './ConfirmDialog';
import { Field, TextInput } from './form';
import { useIsMobile } from '../hooks/useMediaQuery';
import InventorySyncSources, { type InventorySyncSource } from './InventorySyncSources';

interface Props {
  version?: number;
  connection?: Connection;
  onSourceChange?: (source: InventorySyncSource) => void;
  onClose: () => void;
  onApplied: (snapshot: Snapshot) => void;
}

const quantity = (value: number | null) => value == null ? '—' : holdingQty(value, { category: 'crypto', currency: 'USD' });

export default function BinanceSyncModal({ version, connection, onSourceChange, onClose, onApplied }: Props) {
  const narrow = useIsMobile();
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [plan, setPlan] = useState<BinanceSyncPlan | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [removing, setRemoving] = useState<Set<string>>(new Set());
  const [costs, setCosts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [confirm, setConfirm] = useState(false);

  const loadPlan = async (keepMessage = false) => {
    setBusy(true);
    setMessage('正在讀取幣安現貨餘額…');
    try {
      const next = await api.binancePlan();
      setPlan(next);
      setSelected(new Set(next.actionable));
      setRemoving(new Set());
      if (!keepMessage) setMessage(next.actionable.length || next.removable.length ? '請確認差異並填入新增幣種的買入成本。' : '幣安現貨與本地紀錄一致。');
    } catch (error) {
      setPlan(null);
      setMessage(error instanceof Error ? error.message : '查詢失敗，持倉未變更');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    let active = true;
    void api.binanceStatus().then((status) => {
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

  const saveCredentials = async () => {
    setBusy(true);
    try {
      await api.binanceCredentials(apiKey, secretKey);
      setApiKey('');
      setSecretKey('');
      setConfigured(true);
      await loadPlan();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '設定失敗');
    } finally {
      setBusy(false);
    }
  };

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
      const next = await api.binanceApply([...selected], newCosts, [...removing], version);
      onApplied(next);
      setMessage(`已同步 ${selected.size} 種，移除 ${removing.size} 種幣安批次。`);
      await loadPlan(true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '同步失敗，持倉未變更');
      throw error;
    } finally {
      setBusy(false);
    }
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
        <Dialog.Close asChild><button type="button" className="btn" disabled={busy}>取消</button></Dialog.Close>
        {configured && <button type="button" className="btn primary" disabled={busy || selected.size + removing.size === 0}
          onClick={() => { if (removing.size) setConfirm(true); else void run().catch(() => {}); }}>
          {busy ? '處理中…' : `套用 ${selected.size + removing.size} 種`}
        </button>}
      </>}
    >
      <div className="mf-stack">
        <InventorySyncSources source="binance" connection={connection} disabled={busy} onChange={onSourceChange} />
        <div className="notice info">API Key 請只開啟讀取權限，不啟用交易、提領或合約權限。金鑰只存於本機設定檔。</div>
        {configured === false && <>
          <Field label="API Key"><TextInput value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" spellCheck={false} /></Field>
          <Field label="Secret Key"><TextInput type="password" value={secretKey} onChange={(e) => setSecretKey(e.target.value)} autoComplete="off" /></Field>
          <button type="button" className="btn primary" disabled={busy || !apiKey.trim() || !secretKey.trim()} onClick={() => void saveCredentials()}>儲存並讀取現貨</button>
        </>}
        {configured && <div>
          <button type="button" className="btn" disabled={busy} onClick={() => void loadPlan()}>重新比對</button>
          <button type="button" className="btn" disabled={busy} onClick={() => { setConfigured(false); setPlan(null); }}>更換 API Key</button>
        </div>}
        {message && <div className="notice info" role="status">{message}</div>}
        {plan?.items.some((item) => item.action === 'untagged') &&
          <div className="notice err">有幣種含未標記來源的批次；請先編輯持股，指定該批次屬於幣安或其他來源。</div>}
        {plan && plan.items.length > 0 && <table className={narrow ? 'mf-table mf-table--narrow' : 'mf-table'}>
          <thead><tr><th>選擇</th><th>幣種</th>{!narrow && <th>狀態</th>}<th className="r">{narrow ? '本地 → 幣安' : '本地幣安'}</th>{!narrow && <th className="r">幣安現貨</th>}</tr></thead>
          <tbody>{plan.items.map((row) => {
            const editable = row.action === 'add' || row.action === 'update';
            const removable = row.action === 'local-only';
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
    {confirm && <ConfirmDialog title={`移除 ${removing.size} 種幣安批次`} confirmLabel="確定移除"
      body={(plan?.items ?? []).filter((row) => removing.has(row.symbol))
        .map((row) => `${row.symbol}：移除幣安 ${quantity(row.localShares)}${row.removesStock ? `，整筆持股會移除${row.stockDividends ? `，累計收益 ${twdMoney(row.stockDividends)} 會消失` : ''}` : '，其他來源保留'}`)
        .join('\n')}
      onCancel={() => setConfirm(false)} onConfirm={run} />}
  </>;
}
