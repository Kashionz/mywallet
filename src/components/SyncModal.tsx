import { useEffect, useState } from 'react';
import { api } from '../api';
import type { AccountProvider, Snapshot, SyncAction, SyncPlan } from '../types';
import { money, price, sheetLabel } from '../format';
import Modal from './Modal';

interface Props {
  onClose: () => void;
  onApplied: (snap: Snapshot) => void;
}

const ACTION: Record<SyncAction, { label: string; hint: string }> = {
  untagged: { label: '待標記', hint: '有批次還沒指定券商，先去編輯持股標上券商才能同步' },
  add: { label: '新增', hint: '這家券商有、這裡還沒記' },
  update: { label: '更新', hint: '這家券商的股數或成本與記錄不一致' },
  same: { label: '一致', hint: '不需處理' },
  'local-only': { label: '已無部位', hint: '這裡標了這家券商，但券商查不到，可能已賣出' },
};

export default function SyncModal({ onClose, onApplied }: Props) {
  const [provider, setProvider] = useState<AccountProvider>('sinopac');
  const [plan, setPlan] = useState<SyncPlan | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [importDividends, setImportDividends] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err' | 'info'; text: string } | null>(null);

  const load = async (p: AccountProvider) => {
    setBusy(true);
    setPlan(null);
    setMsg({ kind: 'info', text: '正在查詢券商庫存…' });
    try {
      const result = await api.syncPlan(p);
      setPlan(result);
      // 預設只勾安全的項目；會讓股數變少的要使用者自己決定
      setSelected(new Set(result.recommended ?? result.actionable));
      setMsg(
        result.ok
          ? result.actionable.length > 0
            ? { kind: 'info', text: `有 ${result.actionable.length} 檔可以同步` }
            : { kind: 'ok', text: '本地持倉與券商庫存一致，沒有需要同步的項目' }
          : { kind: 'err', text: result.error || '查詢失敗' },
      );
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '查詢失敗' });
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void load(provider);
  }, [provider]);

  const toggle = (symbol: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(symbol)) next.delete(symbol);
      else next.add(symbol);
      return next;
    });

  const apply = async () => {
    setBusy(true);
    try {
      const snap = await api.syncApply(provider, [...selected], importDividends);
      onApplied(snap);
      setMsg({ kind: 'ok', text: `已同步 ${selected.size} 檔` });
      await load(provider);
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '同步失敗' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="從券商同步庫存"
      description="先比對差異再套用，只會處理你勾選的項目。其他券商的部位與現金帳戶不受影響。"
      maxWidth={720}
      height={560}
      onClose={onClose}
      footer={
        <>
          <span className="footer-note">
            只會替換 {plan?.providerLabel ?? '該券商'} 的批次，其他券商與手動維護的部位不受影響
          </span>
          <span className="grow" />
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            className="btn primary"
            onClick={apply}
            disabled={busy || selected.size === 0}
          >
            {busy ? '處理中…' : `套用 ${selected.size} 檔`}
          </button>
        </>
      }
    >
      <div className="field">
        <label>來源券商</label>
        <div className="seg-toggle" style={{ width: '100%' }}>
          {(
            [
              { code: 'sinopac', label: '永豐' },
              { code: 'yuanta', label: '元大' },
              { code: 'fubon', label: '富邦' },
            ] as { code: AccountProvider; label: string }[]
          ).map((p) => (
            <button
              key={p.code}
              className={provider === p.code ? 'on' : ''}
              style={{ flex: 1 }}
              disabled={busy}
              aria-pressed={provider === p.code}
              onClick={() => setProvider(p.code)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}

      {plan?.needsTagging && plan.needsTagging.length > 0 && (
        <div className="notice err">
          <strong>有批次還沒指定券商，這些項目暫時無法同步。</strong>
          <br />
          請先到「編輯持股」把每一筆批次標上券商（{plan.needsTagging.join('、')}）。
          在標記完成前直接套用會被當成新增，造成重複計算。
        </div>
      )}

      {plan?.balance?.ok && typeof plan.balance.amount === 'number' && (
        <div className="kv">
          <span>該券商交割帳戶餘額</span>
          <span>
            {money(plan.balance.amount)} {plan.balance.currency}
          </span>
        </div>
      )}

      {plan && plan.items.length > 0 && (
        <table className="table" style={{ marginTop: 14 }}>
          <thead>
            <tr>
              <th style={{ width: 30 }} />
              <th>商品</th>
              <th>狀態</th>
              <th>這裡記的</th>
              <th>券商回報</th>
            </tr>
          </thead>
          <tbody>
            {plan.items.map((it) => {
              const actionable = it.action === 'add' || it.action === 'update';
              return (
                <tr key={it.symbol}>
                  <td>
                    {actionable && (
                      <input
                        type="checkbox"
                        checked={selected.has(it.symbol)}
                        onChange={() => toggle(it.symbol)}
                        aria-label={`同步 ${it.name}`}
                        style={{ width: 15, height: 15 }}
                      />
                    )}
                  </td>
                  <td>
                    <div className="sym">
                      <span className="n">{it.name}</span>
                      <span className="c">{it.symbol}</span>
                    </div>
                  </td>
                  <td>
                    <span
                      className={`tag${it.action === 'untagged' ? ' warn' : ''}`}
                      style={{ marginLeft: 0 }}
                      title={ACTION[it.action].hint}
                    >
                      {ACTION[it.action].label}
                    </span>
                    {it.otherShares > 0 && (
                      <div style={{ fontSize: 10, color: 'var(--ink-3)', marginTop: 2 }}>
                        別家 {it.otherShares.toLocaleString('zh-TW')} 股
                      </div>
                    )}
                  </td>
                  <td>
                    {it.local ? (
                      <>
                        {sheetLabel(it.local.shares)}
                        <div style={{ fontSize: 10.5, color: 'var(--ink-3)' }}>
                          {price(it.local.avgCost)}
                        </div>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    {it.broker ? (
                      <>
                        {sheetLabel(it.broker.shares)}
                        <div style={{ fontSize: 10.5, color: 'var(--ink-3)' }}>
                          {price(it.broker.avgCost)}
                        </div>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {plan?.items.some((i) => typeof i.dividends === 'number') && (
        <label className="check" style={{ marginTop: 14 }}>
          <input
            type="checkbox"
            checked={importDividends}
            onChange={(e) => setImportDividends(e.target.checked)}
          />
          一併匯入券商的除息金額（會覆蓋手動填的股利）
        </label>
      )}
    </Modal>
  );
}
