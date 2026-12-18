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
import TdccLoginPanel from './TdccLoginPanel';
import { DiffGroup, DiffRow, DiffTable, SameList, SyncNote, SyncStatus, SyncSteps } from './sync/SyncKit';
import { MobileDiffSkeleton, StaleWhile, comparedShares, useSoftShrink } from './sync/SyncKitMobile';

interface Props {
  remote?: boolean;
  onClose: () => void;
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
export default function TdccReconcileModal({ remote = false, onClose }: Props) {
  const [report, setReport] = useState<TdccReconcile | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err' | 'info'; text: string; needsLogin?: boolean } | null>(null);
  const mobile = useIsMobile();
  const root = useSoftShrink();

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
          ? { kind: 'info', text: `有 ${unmapped} 個集保券商代號還沒對應到券商${mobile ? '' : '，請先在下方確認'}` }
          : issues > 0
            ? { kind: 'info', text: `有 ${issues} 筆與這裡的紀錄不一致` }
            : { kind: 'ok', text: '集保庫存與這裡標記的批次一致' },
      );
    } catch (e) {
      const text = e instanceof Error ? e.message : '查詢失敗';
      // 後端用 428 回「集保沒登入／登入失效」；文字由 tdcc.NEEDS_LOGIN／SESSION_EXPIRED 決定
      const needsLogin = /集保尚未連線|登入已失效|重新登入/.test(text);
      setMsg({ kind: needsLogin ? 'info' : 'err', text, needsLogin });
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
  const issues = rows.filter((r) => r.status !== 'match');
  const matched = rows.filter((r) => r.status === 'match');
  const unmapped = report ? report.brokers.filter((b) => !b.broker).length : 0;
  // 唯讀的三步：查詢 → 確認券商對應 → 看差異（沒有套用）
  const step = !report ? 0 : unmapped > 0 || mapDirty ? 1 : 3;
  const failed = !busy && msg?.kind === 'err';

  const brokerName = (r: TdccReconcileRow) =>
    r.broker ? (report?.brokers.find((b) => b.brokerNo === r.brokerNo)?.brokerLabel || r.broker) : r.brokerNo;

  const row = (r: TdccReconcileRow) => {
    const st = STATUS[r.status];
    // 手機：對帳就是在比這兩個數，同一個單位、差多少直接寫出來
    const pair = comparedShares(r.localShares, r.tdccShares);
    return (
      <DiffRow
        key={`${r.brokerNo}:${r.symbol}`}
        tag={<span className="mx-tag is-warn">{st.label}</span>}
        local={mobile ? pair.local : shares(r.localShares)}
        remote={<span className={r.status === 'diff' ? 'is-changed' : undefined}>{mobile ? pair.remote : shares(r.tdccShares)}</span>}
        extra={mobile && r.status === 'diff' && pair.diff ? <span>{pair.diff}</span> : undefined}
      >
        <div className="sy-name" title={st.hint}>
          <span className="c">{r.symbol}</span>
          <span className="n">{r.name}</span>
          {!mobile && r.status !== 'match' && (
            <Badge tone={st.tone} title={st.hint}>
              {st.label}
            </Badge>
          )}
        </div>
        <div className="sy-sub">{brokerName(r)}</div>
        {r.recentTrade && r.status !== 'match' && <div className="sy-sub">近三天有交易，可能是 T+2 在途</div>}
        {r.status === 'untagged' && r.untaggedShares > 0 && <div className="sy-sub">未標記 {sheetLabel(r.untaggedShares)}</div>}
      </DiffRow>
    );
  };

  const table = (list: TdccReconcileRow[]) => (
    <DiffTable check={false} item="商品" local="這裡記的" remote="集保">
      {list.map(row)}
    </DiffTable>
  );

  return (
    <Modal
      title="集保庫存對帳"
      description={mobile
        ? '拿集保的股數跟這裡的批次比對，不會改任何持股。'
        : '集保 e 存摺列出的各券商股數，對照這裡標記該券商的批次。只比對，不會改任何持股。'}
      maxWidth={640}
      height={720}
      className={mobile ? 'mx-sync-sheet' : 'mf-modal sy-modal'}
      onClose={onClose}
      footer={
        <>
          {/* 手機寫在「不一致」那組的說明，跟差異放在一起讀 */}
          {!mobile && <span className="footer-note">集保沒有成本價，也不含 T+2 在途；要修改請到持股頁</span>}
          <Dialog.Close asChild>
            {/* 這張只看不寫：關掉不是主要動作，主色留給「儲存對應」 */}
            <button type="button" className={mobile ? 'btn mx-done' : 'btn primary'}>
              關閉
            </button>
          </Dialog.Close>
        </>
      }
    >
      <div ref={root} className={mobile ? 'mx-sync' : 'sy-stack'}>
        <SyncSteps steps={['查詢集保', '確認券商對應', '看差異']} current={step} error={failed} busy={busy} />
        {remote && <SyncNote>由 Windows 沿用集保有效登入查詢；若需重新登入或 OTP，請在 Windows 的「設定 › 集保 e 存摺」完成。</SyncNote>}
        {msg && (
          <SyncStatus
            kind={msg.kind}
            busy={busy && msg.kind === 'info'}
            next={
              busy
                ? undefined
                : msg.needsLogin && !remote
                  ? undefined
                  : mobile
                    ? undefined
                  : unmapped > 0
                    ? '在「券商對應」選好每個代號是哪家券商，再按「儲存對應並重新比對」。'
                    : issues.length > 0
                      ? '要修正請到持股頁編輯那一批；這裡不會改任何持股。'
                      : undefined
            }
            action={
              failed ? (
                <button type="button" className="btn sm" onClick={() => void load()}>
                  重新查詢
                </button>
              ) : undefined
            }
          >
            {msg.text}
          </SyncStatus>
        )}
        {!remote && msg?.needsLogin && (
          <section className={mobile ? 'mx-signin' : 'sy-login'} aria-label="登入集保">
            <TdccLoginPanel variant="inline" onConnected={() => void load()} />
          </section>
        )}

        {mobile && busy && !report && <StaleWhile busy><MobileDiffSkeleton /></StaleWhile>}

        {report && report.brokers.length > 0 && (
          <DiffGroup title="券商對應" count={report.brokers.length} note="集保用自己的券商代號；對照表存在本機，之後不用再選。">
            <dl className={mobile ? 'mx-map' : 'sy-map'} role="group" aria-label="券商對應">
              {report.brokers.map((b) => (
                <div key={b.brokerNo} className={b.broker ? undefined : 'is-unmapped'}>
                  <dt>
                    <span className="num">{b.brokerNo}</span>
                    {b.brokerName ? <span className="sy-map-name">{b.brokerName}</span> : null}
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
            </dl>
            {mapDirty && (
              <div className={mobile ? 'mx-form-actions' : 'sy-form-actions'}>
                {!mobile && <span className="grow" />}
                <button type="button" className="btn primary sm" onClick={() => void saveMap()} disabled={busy}>
                  儲存對應並重新比對
                </button>
              </div>
            )}
          </DiffGroup>
        )}

        {issues.length > 0 && (
          <DiffGroup title="不一致" count={issues.length} tone="warn" note={mobile ? '集保沒有成本價，也不含 T+2 在途。要修正請到持股頁編輯那一批。' : undefined}>
            {table(issues)}
          </DiffGroup>
        )}

        {matched.length > 0 && (
          <DiffGroup title="一致" count={matched.length} folded>
            {mobile ? (
              <SameList
                label="跟集保一致的持股"
                rows={matched.map((r) => ({
                  key: `${r.brokerNo}:${r.symbol}`,
                  name: (
                    <>
                      <div className="sy-name"><span className="c">{r.symbol}</span><span className="n">{r.name}</span></div>
                      <div className="sy-sub">{brokerName(r)}</div>
                    </>
                  ),
                  value: shares(r.tdccShares),
                }))}
              />
            ) : table(matched)}
          </DiffGroup>
        )}
      </div>
    </Modal>
  );
}
