import { useEffect, useMemo, useState } from 'react';
import * as Dialog from 'radix-ui/dialog';
import { api } from '../api';
import { ccyAmount, timeAgo } from '../format';
import { useIsMobile } from '../hooks/useMediaQuery';
import type { CashLinkInfo, CashSource, CashSyncItem, CashSyncPlan, Snapshot } from '../types';
import Modal from './Modal';
import Badge from './wb/Badge';
import { Chips, Field, Select } from './form';

interface Props {
  cashLinks?: Record<string, CashLinkInfo>;
  onClose: () => void;
  onApplied: (snap: Snapshot) => void;
  /** 集保還沒驗證時的「前往設定」 */
  onOpenTdccSettings?: () => void;
}

const SOURCES: { code: CashSource; label: string; hint: string }[] = [
  { code: 'sinopac', label: '永豐證券交割戶', hint: '用現有的永豐證券連線，只有台幣交割戶一個帳戶' },
  { code: 'tdcc', label: '集保 e 存摺', hint: '所有綁成證券交割戶的銀行帳戶，含外幣；要先在設定完成驗證' },
];

/**
 * `unbound` 那一列使用者的選擇：新增一列、綁到既有列、還沒選。
 * 「忽略」不在這裡 —— 它是立刻寫進後端的獨立動作，不跟套用一起送。
 */
type Choice = { kind: 'create' } | { kind: 'bind'; cashId: string } | null;

const BADGE: Record<CashSyncItem['action'], { label: string; tone: 'neutral' | 'warn' }> = {
  update: { label: '更新', tone: 'neutral' },
  same: { label: '一致', tone: 'neutral' },
  unbound: { label: '未對應', tone: 'warn' },
  ignored: { label: '已忽略', tone: 'neutral' },
  'link-missing': { label: '帳戶已刪', tone: 'warn' },
  'source-missing': { label: '來源查無', tone: 'warn' },
  'currency-mismatch': { label: '幣別不符', tone: 'warn' },
  'no-rate': { label: '缺匯率', tone: 'warn' },
};

/**
 * 從券商／銀行更新現金帳戶餘額。
 *
 * 跟 SyncModal（券商庫存）同一個形狀：先比對再套用，只處理勾選的。三件事跟券商
 * 同步不一樣，都寫在畫面上：
 * 1. 來源給的是**絕對餘額**，會蓋掉這列現在的數字；剛記了一筆交割 T+2 的交易時
 *    銀行那邊還沒反映，所以近期有流水的列不預設勾。
 * 2. **沒有刪除路徑。** 來源查不到的帳戶只能解除綁定，餘額不會被歸零。
 * 3. 第一次要先把來源帳戶對應到一列現金（綁既有列或新增一列）；對應關係記在
 *    本機，不會因為手動改餘額或改名稱而消失。
 */
export default function CashSyncModal({ cashLinks, onClose, onApplied, onOpenTdccSettings }: Props) {
  const [source, setSource] = useState<CashSource>('sinopac');
  const [plan, setPlan] = useState<CashSyncPlan | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err' | 'info'; text: string } | null>(null);
  const narrow = useIsMobile();

  const load = async (src: CashSource, keepMsg = false) => {
    setBusy(true);
    setPlan(null);
    if (!keepMsg) setMsg({ kind: 'info', text: '正在查詢餘額…' });
    try {
      const result = await api.cashSyncPlan(src);
      setPlan(result);
      setSelected(new Set(result.recommended ?? []));
      setChoices({});
      if (keepMsg && result.ok) return;
      if (!result.ok) {
        setMsg({ kind: 'err', text: result.error || '查詢失敗' });
        return;
      }
      const unbound = result.counts.unbound ?? 0;
      const updates = result.actionable.length;
      setMsg(
        unbound > 0
          ? { kind: 'info', text: `有 ${unbound} 個來源帳戶還沒對應到現金帳戶，請先選擇要綁到哪一列` }
          : updates > 0
            ? { kind: 'info', text: `有 ${updates} 個帳戶的餘額與這裡不同` }
            : { kind: 'ok', text: '現金餘額與來源一致，沒有需要更新的項目' },
      );
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '查詢失敗' });
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void load(source);
    // load 每次 render 都是新的閉包，放進依賴會無限重跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  const toggle = (key: string) => {
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSelected(next);
  };

  const choose = (key: string, choice: Choice) => {
    setChoices((cur) => ({ ...cur, [key]: choice }));
    const next = new Set(selected);
    if (choice) next.add(key);
    else next.delete(key);
    setSelected(next);
  };

  /** 送出的 keys：勾選的 update ＋ 已選好對應方式的 unbound */
  const payload = useMemo(() => {
    const keys: string[] = [];
    const binds: Record<string, string> = {};
    const creates: Record<string, { institution?: string }> = {};
    for (const it of plan?.items ?? []) {
      if (!selected.has(it.key)) continue;
      if (it.action === 'update') keys.push(it.key);
      else if (it.action === 'unbound') {
        const c = choices[it.key];
        if (!c) continue;
        keys.push(it.key);
        if (c.kind === 'bind') binds[it.key] = c.cashId;
        else creates[it.key] = { institution: it.label };
      }
    }
    return { keys, binds, creates };
  }, [plan, selected, choices]);

  const run = async () => {
    setBusy(true);
    try {
      const snap = await api.cashSyncApply(source, payload, undefined);
      onApplied(snap);
      const r = snap.cashSyncResult;
      const parts: string[] = [];
      if (r?.updated.length) parts.push(`更新 ${r.updated.length} 個帳戶`);
      if (r?.created.length) parts.push(`新增 ${r.created.length} 列現金`);
      setMsg({ kind: 'ok', text: parts.length ? `已${parts.join('、')}` : '沒有任何變更' });
      await load(source, true);
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '更新失敗' });
    } finally {
      setBusy(false);
    }
  };

  const unlink = async (cashId: string) => {
    setBusy(true);
    try {
      onApplied(await api.cashUnlink(cashId));
      setMsg({ kind: 'ok', text: '已解除綁定，餘額未變更' });
      await load(source, true);
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '解除失敗' });
      setBusy(false);
    }
  };

  const ignore = async (key: string, ignored: boolean) => {
    setBusy(true);
    try {
      await api.cashSyncIgnore(source, key, ignored);
      setMsg({ kind: 'ok', text: ignored ? '已忽略這個帳戶' : '已取消忽略' });
      await load(source, true);
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '設定失敗' });
      setBusy(false);
    }
  };

  const total = payload.keys.length;
  const syncedAt = useMemo(() => {
    const ts = Object.values(cashLinks ?? {})
      .filter((l) => l.source === source && l.lastSyncedAt)
      .map((l) => l.lastSyncedAt as number);
    return ts.length ? Math.max(...ts) : null;
  }, [cashLinks, source]);

  return (
    <Modal
      title="更新現金餘額"
      description="從券商或集保查目前的餘額，先比對再套用，只處理勾選的帳戶。"
      maxWidth={620}
      height={560}
      className="mf-modal"
      onClose={onClose}
      footer={
        <>
          <span className="footer-note">
            {syncedAt ? `上次同步 ${timeAgo(syncedAt)}` : '只會改綁定帳戶的餘額'}
          </span>
          <Dialog.Close asChild>
            <button type="button" className="btn" disabled={busy}>
              取消
            </button>
          </Dialog.Close>
          <button type="button" className="btn primary" onClick={() => void run()} disabled={busy || total === 0}>
            {busy ? '處理中…' : `套用 ${total} 個帳戶`}
          </button>
        </>
      }
    >
      <div className="mf-stack">
        <Field label="來源" kind="group" hint={SOURCES.find((s) => s.code === source)?.hint}>
          <Chips<CashSource>
            options={SOURCES.map((s) => ({ value: s.code, label: s.label }))}
            value={source}
            disabled={busy}
            onChange={(v) => {
              if (v) setSource(v);
            }}
          />
        </Field>

        {msg && (
          <div className={`notice ${msg.kind}`} role={msg.kind === 'err' ? 'alert' : 'status'}>
            {msg.text}
            {plan?.errorCode === 'TDCC_NEEDS_VERIFICATION' && onOpenTdccSettings && (
              <>
                {' '}
                <button type="button" className="m-link" onClick={onOpenTdccSettings}>
                  前往設定
                </button>
              </>
            )}
          </div>
        )}

        {plan && plan.items.length > 0 && (
          <table className={narrow ? 'mf-table mf-table--narrow' : 'mf-table'}>
            <thead>
              <tr>
                <th className="mf-table-check">
                  <span className="visually-hidden">勾選</span>
                </th>
                <th>來源帳戶</th>
                {!narrow && <th>狀態</th>}
                <th className="r">{narrow ? '這裡記的 → 來源回報' : '這裡記的'}</th>
                {!narrow && <th className="r">來源回報</th>}
              </tr>
            </thead>
            <tbody>
              {plan.items.map((it) => {
                const checkable = it.action === 'update' || (it.action === 'unbound' && Boolean(choices[it.key]));
                const checked = selected.has(it.key);
                const badge = BADGE[it.action];
                const status = (
                  <>
                    <Badge tone={it.recentLedger && it.action === 'update' ? 'warn' : badge.tone} title={it.hint}>
                      {it.recentLedger && it.action === 'update' ? '近期有記帳' : badge.label}
                    </Badge>
                    {it.hint && <div className="mf-table-sub">{it.hint}</div>}
                    {it.action === 'unbound' && (
                      <div className="mf-table-sub">
                        <Select
                          aria-label={`${it.label} 對應到`}
                          value={
                            choices[it.key]?.kind === 'create'
                              ? '__create'
                              : choices[it.key]?.kind === 'bind'
                                ? (choices[it.key] as { cashId: string }).cashId
                                : ''
                          }
                          disabled={busy}
                          onChange={(e) => {
                            const v = e.target.value;
                            choose(it.key, v === '' ? null : v === '__create' ? { kind: 'create' } : { kind: 'bind', cashId: v });
                          }}
                        >
                          <option value="">— 對應到哪一列 —</option>
                          <option value="__create">新增一列「{it.label}」</option>
                          {(plan.candidates[it.key] ?? []).map((c) => (
                            <option key={c.id} value={c.id}>
                              綁到 {c.institution}（{ccyAmount(c.amount, it.currency)}）
                            </option>
                          ))}
                        </Select>
                        <button type="button" className="m-link" disabled={busy} onClick={() => void ignore(it.key, true)}>
                          忽略這個帳戶
                        </button>
                      </div>
                    )}
                    {it.action === 'ignored' && (
                      <div className="mf-table-sub">
                        <button type="button" className="m-link" disabled={busy} onClick={() => void ignore(it.key, false)}>
                          取消忽略
                        </button>
                      </div>
                    )}
                    {(it.action === 'link-missing' || it.action === 'source-missing' || it.action === 'currency-mismatch') &&
                      it.cashId && (
                        <div className="mf-table-sub">
                          <button type="button" className="m-link" disabled={busy} onClick={() => void unlink(it.cashId!)}>
                            解除綁定
                          </button>
                        </div>
                      )}
                  </>
                );
                const local = it.localAmount != null ? ccyAmount(it.localAmount, it.currency) : '—';
                const remote = it.sourceAmount != null ? ccyAmount(it.sourceAmount, it.currency) : '—';
                const drift =
                  it.localDrift != null && Math.abs(it.localDrift) >= 0.005 ? (
                    <div className="mf-table-sub">上次同步後 {ccyAmount(it.localDrift, it.currency, { signed: true, code: false })}</div>
                  ) : null;
                return (
                  <tr key={it.key}>
                    <td className="mf-table-check">
                      {checkable && (
                        <input
                          type="checkbox"
                          className="mf-checkbox"
                          checked={checked}
                          onChange={() => toggle(it.key)}
                          aria-label={`更新 ${it.label}`}
                        />
                      )}
                    </td>
                    <td>
                      <div className="mf-sym">
                        <span className="n">{it.label}</span>
                        {it.institution && <span className="mf-table-sub">→ {it.institution}</span>}
                        {narrow && status}
                      </div>
                    </td>
                    {!narrow && <td>{status}</td>}
                    <td className="r num">
                      {narrow ? (
                        <span className="mf-cmp">
                          <span>{local}</span>
                          <span className="mf-cmp-to" aria-hidden="true">
                            →
                          </span>
                          <span>{remote}</span>
                        </span>
                      ) : (
                        local
                      )}
                      {drift}
                    </td>
                    {!narrow && <td className="r num">{remote}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        <p className="mf-row-hint">
          套用會用來源回報的餘額<strong>蓋掉</strong>這列現在的數字。剛記的交易若還在交割中（T+2），
          先不要勾。來源查不到的帳戶不會被歸零，只能解除綁定。
        </p>
      </div>
    </Modal>
  );
}
