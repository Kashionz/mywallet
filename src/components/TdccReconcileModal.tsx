import { useEffect, useMemo, useState } from 'react';
import * as Dialog from 'radix-ui/dialog';
import { api } from '../api';
import { remoteJob } from '../remoteSync';
import { sheetLabel } from '../format';
import { useIsMobile } from '../hooks/useMediaQuery';
import type { TdccReconcile, TdccReconcileRow, TdccReconcileStatus } from '../types';
import Modal from './Modal';
import Badge from './wb/Badge';
import { Select } from './form';

interface Props {
  remote?: boolean;
  onClose: () => void;
  onOpenTdccSettings?: () => void;
}

const STATUS: Record<TdccReconcileStatus, { label: string; tone: 'neutral' | 'warn'; hint: string }> = {
  match: { label: '一致', tone: 'neutral', hint: '集保的股數與這裡標記該券商的批次相同' },
  diff: { label: '股數不同', tone: 'warn', hint: '集保與這裡的股數不同：可能漏記、記錯，或是 T+2 在途、融資／借券部位' },
  'tdcc-only': { label: '這裡沒記', tone: 'warn', hint: '集保有這檔、這裡沒有標記這家券商的批次' },
  'local-only': { label: '集保查無', tone: 'warn', hint: '這裡標了這家券商，但集保庫存裡沒有：可能已賣出，或券商標錯' },
  untagged: { label: '有未標記批次', tone: 'warn', hint: '這檔有批次沒標券商，無法判斷歸屬；先到持股頁補上券商' },
  'unmapped-broker': { label: '券商未對應', tone: 'warn', hint: '先在上方選這個集保券商代號對應到哪家券商' },
};

/**
 * 集保庫存對帳（投資 › 持股的 ⋯）。**只看不改。**
 *
 * 集保 e 存摺一次列出所有券商的庫存股數，正好可以檢查沒有 API、只能手動維護的券商
 * （國泰、凱基…）有沒有漏記。但集保沒有成本價、反映的是 T+2 交割後的數量，融資
 * 與借券也不一定在裡面，所以這裡沒有「套用」按鈕 —— 要改就到持股頁改那一批。
 *
 * 集保用自己的券商代號（例如 9A92），第一次要由使用者確認它對應到哪家券商；
 * 對照表存在本機，之後不用再選。
 */
export default function TdccReconcileModal({ remote = false, onClose, onOpenTdccSettings }: Props) {
  const [report, setReport] = useState<TdccReconcile | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err' | 'info'; text: string; needsSetup?: boolean } | null>(null);
  const narrow = useIsMobile();

  const load = async () => {
    setBusy(true);
    setMsg({ kind: 'info', text: '正在查詢集保庫存…' });
    try {
      const r = remote ? await remoteJob<TdccReconcile>('tdcc.reconcile', {}, (text) => setMsg({ kind: 'info', text })) : await api.tdccReconcile();
      setReport(r);
      // 沒對應的券商先帶入後端用名稱猜的建議，還是要按「儲存對應」才會生效
      const next: Record<string, string> = {};
      for (const b of r.brokers) next[b.brokerNo] = b.broker || b.suggested || '';
      setDraft(next);
      const unmapped = r.brokers.filter((b) => !b.broker).length;
      const issues = r.rows.filter((x) => x.status !== 'match' && x.status !== 'unmapped-broker').length;
      setMsg(
        unmapped > 0
          ? { kind: 'info', text: `有 ${unmapped} 個集保券商代號還沒對應到券商，請先在上方確認` }
          : issues > 0
            ? { kind: 'info', text: `有 ${issues} 筆與這裡的紀錄不一致` }
            : { kind: 'ok', text: '集保庫存與這裡標記的批次一致' },
      );
    } catch (e) {
      const text = e instanceof Error ? e.message : '查詢失敗';
      setMsg({ kind: 'err', text, needsSetup: /集保尚未連線|重新連線/.test(text) });
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const mapDirty = useMemo(
    () => Boolean(report && report.brokers.some((b) => (draft[b.brokerNo] ?? '') !== (b.broker ?? ''))),
    [report, draft],
  );

  const saveMap = async () => {
    setBusy(true);
    try {
      if (remote) await remoteJob('tdcc.map', { map: draft }, (text) => setMsg({ kind: 'info', text }));
      else await api.tdccBrokerMap(draft);
      await load();
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '儲存失敗' });
      setBusy(false);
    }
  };

  const rows: TdccReconcileRow[] = report?.rows ?? [];
  const shares = (n: number | null) => (n == null ? '—' : sheetLabel(n));

  return (
    <Modal
      title="集保庫存對帳"
      description="集保 e 存摺列出的各券商股數，對照這裡標記該券商的批次。只比對，不會改任何持股。"
      maxWidth={640}
      height={600}
      className="mf-modal"
      onClose={onClose}
      footer={
        <>
          <span className="footer-note">集保沒有成本價，也不含 T+2 在途；要修改請到持股頁</span>
          <Dialog.Close asChild>
            <button type="button" className="btn primary">
              關閉
            </button>
          </Dialog.Close>
        </>
      }
    >
      <div className="mf-stack">
        {remote && <div className="notice info">由 Windows 沿用集保有效登入查詢；若需重新登入或 OTP，請在 Windows 的「設定 › 集保 e 存摺」完成。</div>}
        {msg && (
          <div className={`notice ${msg.kind}`} role={msg.kind === 'err' ? 'alert' : 'status'}>
            {msg.text}
            {msg.needsSetup && onOpenTdccSettings && (
              <>
                {' '}
                <button type="button" className="m-link" onClick={onOpenTdccSettings}>
                  前往設定
                </button>
              </>
            )}
          </div>
        )}

        {report && report.brokers.length > 0 && (
          <div className="mf-facts" role="group" aria-label="券商對應">
            {report.brokers.map((b) => (
              <div key={b.brokerNo}>
                <dt>
                  集保券商 <span className="num">{b.brokerNo}</span>
                  {b.brokerName ? ` ${b.brokerName}` : ''}
                </dt>
                <dd>
                  <Select
                    aria-label={`${b.brokerNo} 對應的券商`}
                    value={draft[b.brokerNo] ?? ''}
                    disabled={busy}
                    onChange={(e) => setDraft((cur) => ({ ...cur, [b.brokerNo]: e.target.value }))}
                  >
                    <option value="">— 尚未對應 —</option>
                    {report.brokerOptions.map((o) => (
                      <option key={o.code} value={o.code}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                </dd>
              </div>
            ))}
            {mapDirty && (
              <div>
                <dt />
                <dd>
                  <button type="button" className="btn" onClick={() => void saveMap()} disabled={busy}>
                    儲存對應並重新比對
                  </button>
                </dd>
              </div>
            )}
          </div>
        )}

        {rows.length > 0 && (
          <table className={narrow ? 'mf-table mf-table--narrow' : 'mf-table'}>
            <thead>
              <tr>
                <th>券商</th>
                <th>商品</th>
                {!narrow && <th>狀態</th>}
                <th className="r">{narrow ? '這裡記的 → 集保' : '這裡記的'}</th>
                {!narrow && <th className="r">集保</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const st = STATUS[r.status];
                const status = (
                  <>
                    <Badge tone={st.tone} title={st.hint}>
                      {st.label}
                    </Badge>
                    {r.recentTrade && r.status !== 'match' && <div className="mf-table-sub">近三天有交易，可能是 T+2 在途</div>}
                    {r.status === 'untagged' && r.untaggedShares > 0 && (
                      <div className="mf-table-sub">未標記 {sheetLabel(r.untaggedShares)}</div>
                    )}
                  </>
                );
                return (
                  <tr key={`${r.brokerNo}:${r.symbol}`}>
                    <td>
                      {r.broker ? (report?.brokers.find((b) => b.brokerNo === r.brokerNo)?.brokerLabel || r.broker) : r.brokerNo}
                    </td>
                    <td>
                      <div className="mf-sym">
                        <span className="c">{r.symbol}</span>
                        <span className="n">{r.name}</span>
                        {narrow && status}
                      </div>
                    </td>
                    {!narrow && <td>{status}</td>}
                    <td className="r num">
                      {narrow ? (
                        <span className="mf-cmp">
                          <span>{shares(r.localShares)}</span>
                          <span className="mf-cmp-to" aria-hidden="true">
                            →
                          </span>
                          <span>{shares(r.tdccShares)}</span>
                        </span>
                      ) : (
                        shares(r.localShares)
                      )}
                    </td>
                    {!narrow && <td className="r num">{shares(r.tdccShares)}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </Modal>
  );
}
