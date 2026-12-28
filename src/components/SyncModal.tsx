import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { remoteSyncApply, remoteSyncPlan } from '../remoteSync';
import type {
  AccountProvider,
  Connection,
  Snapshot,
  SyncAction,
  SyncItem,
  SyncPlan,
  SyncResult,
} from '../types';
import { twdMoney, twdPrice, sheetLabel } from '../format';
import { useIsMobile } from '../hooks/useMediaQuery';
import * as Dialog from 'radix-ui/dialog';
import Modal from './Modal';
import ConfirmDialog from './ConfirmDialog';
import Button from './Button';
import { useResultFlash } from '../hooks/useResultFlash';
import InventorySyncSources, { ACCOUNT_PROVIDER_LABELS, type InventorySyncSource } from './InventorySyncSources';
import { ChangeSummary, DiffGroup, DiffRow, DiffTable, SameList, SyncNote, SyncStatus, SyncSteps } from './sync/SyncKit';
import { MobileDiffSkeleton, StaleWhile, comparedShares, useSoftShrink } from './sync/SyncKitMobile';

interface Props {
  /** 要同步哪一家券商的台股庫存；切換來源由 onSourceChange 重開視窗 */
  provider?: AccountProvider;
  connection?: Connection;
  /**
   * 遠端模式：這台機器沒有券商連線，改成下指令請本機執行（指令佇列）。
   *
   * 兩個差別，都不是裝飾性的：
   * 1. 每一步都要等本機領取（最久十分鐘），所以要一直講現在等到哪了。
   * 2. **不能移除持倉。** 移除是唯一會讓股數變少的路徑，只能在那台電腦上做
   *    —— 這裡連勾選框都不出現，雲端那一側也會 400 擋掉。
   */
  remote?: boolean;
  onSourceChange?: (source: InventorySyncSource) => void;
  /** 打開設定 › 券商連線。券商沒登入時，狀態列的按鈕就是「重新登入」而不是「重新查詢」 */
  onLogin?: () => void;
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

export default function SyncModal({
  provider = 'sinopac',
  connection,
  remote = false,
  onSourceChange,
  onLogin,
  onClose,
  onApplied,
}: Props) {
  const mobile = useIsMobile();
  const root = useSoftShrink();
  const [plan, setPlan] = useState<SyncPlan | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [toRemove, setToRemove] = useState<Set<string>>(new Set());
  const [importDividends, setImportDividends] = useState(false);
  /**
   * 移除確認框的內容，在按「套用」那一刻**定下來**。套用完會重新比對（`load` 先把
   * plan 清掉），確認框在那幾秒還開著（處理中…）—— 內容要是跟著 plan 算，就會變成
   * 「移除 0 檔的 部位」這種錯而且令人安心的字。
   */
  const [confirm, setConfirm] = useState<{ title: string; body: string } | null>(null);
  const [busy, setBusy] = useState(false);
  /** busy 裡「套用」那一段（查詢也會 busy）：只有這段時間不能取消、不能換來源 */
  const [applying, setApplying] = useState(false);
  /** 剛套用完（步驟列停在「完成」）；再勾一項或重新查詢就回到「勾選差異」 */
  const [applied, setApplied] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const reqIdRef = useRef(0);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err' | 'info'; text: string; warn?: boolean; next?: string } | null>(null);
  /** 套用鈕上閃一下結果：結果訊息在內容最上面，表格長時捲出畫面，眼睛停在鈕上 */
  const [applyResult, flashApply] = useResultFlash();

  /**
   * 沒有東西可以更新或新增，不等於兩邊一致：券商查不到的、還沒標券商的不在 `actionable` 裡，
   * 打綠勾說「一致」會跟下面列出來的那一組互相矛盾。
   */
  const idle = (p: SyncPlan): NonNullable<typeof msg> => {
    const count = (a: SyncAction) => p.items.filter((i) => i.action === a).length;
    const [lost, loose] = [count('local-only'), count('untagged')];
    if (mobile && lost > 0) return { kind: 'info', warn: p.brokerEmpty, text: `有 ${lost} 檔在券商查不到` };
    if (mobile && loose > 0) return { kind: 'info', warn: true, text: `有 ${loose} 檔要先標記券商` };
    return { kind: 'ok', text: '本地持倉與券商庫存一致，沒有需要同步的項目' };
  };

  /**
   * 套用完重新比對卻失敗：已經寫進去的結果要留在句子裡，不能只剩一行錯誤，看起來像
   * 沒套用成功。差異是舊的，整份清掉，免得拿它再套一次。
   */
  const reloadFailed = (done: string, why: string) => {
    setPlan(null);
    setSelected(new Set());
    setToRemove(new Set());
    setMsg({ kind: 'info', warn: true, text: `${done}。重新讀取差異失敗：${why}` });
  };

  /**
   * `keepMsg` 是給「套用完再重新比對」用的：套用結果（移除了幾檔、略過了什麼）
   * 才是使用者要看的，不能被重新比對的例行訊息蓋掉。手機同時留著舊清單（調淡）等新的。
   */
  const load = async (p: AccountProvider, keepMsg: string | false = false) => {
    const reqId = ++reqIdRef.current;
    setBusy(true);
    if (!mobile || !keepMsg) setPlan(null);
    if (!keepMsg) {
      setApplied(false);
      setMsg({ kind: 'info', text: '正在查詢券商庫存…' });
    }
    try {
      const result = remote
        ? await remoteSyncPlan(p, (text) => {
            if (reqIdRef.current === reqId) setMsg({ kind: 'info', text });
          })
        : await api.syncPlan(p);
      if (reqIdRef.current !== reqId) return;
      if (keepMsg && !result.ok) return reloadFailed(keepMsg, result.error || '查詢失敗');
      setPlan(result);
      // 同步與移除都由使用者明確勾選，重新讀取後也不自動選取。
      setSelected(new Set());
      setToRemove(new Set());
      if (keepMsg && result.ok) return;
      setMsg(
        result.ok
          ? result.actionable.length > 0
            ? { kind: 'info', text: `有 ${result.actionable.length} 檔可以同步` }
            : idle(result)
          : { kind: 'err', text: result.error || '查詢失敗' },
      );
    } catch (e) {
      if (reqIdRef.current !== reqId) return;
      const why = e instanceof Error ? e.message : '查詢失敗';
      if (keepMsg) return reloadFailed(keepMsg, why);
      setMsg({ kind: 'err', text: why });
    } finally {
      if (reqIdRef.current === reqId) setBusy(false);
    }
  };

  useEffect(() => {
    void load(provider);
    // load 每次 render 都是新的閉包，放進依賴會無限重跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);

  const toggle = (set: Set<string>, put: (s: Set<string>) => void) => (symbol: string) => {
    const next = new Set(set);
    if (next.has(symbol)) next.delete(symbol);
    else next.add(symbol);
    put(next);
  };

  // 查詢失敗時講一句重點＋要做什麼。權限沒開／SDK 沒裝的時候，錯誤才不會只藏在 tooltip 裡。
  // 後端的原因本身已經帶「請…」就不再接一次
  const loggedOut = Boolean(connection?.providers?.[provider]?.sdk_installed && !connection.providers[provider]?.logged_in);
  // 沒登入、而且能開設定：按鈕直接是「重新登入」，這句就只講原因
  const loginAction = loggedOut && !remote && onLogin ? onLogin : undefined;
  const providerNote = useMemo(() => {
    const st = connection?.providers?.[provider];
    if (!st) return '';
    if (!st.sdk_installed) return `${st.label}：SDK 未安裝，無法同步。`;
    if (!st.logged_in) {
      const why = st.message || '未登入';
      // 只是「尚未登入」：標題已經講了，按鈕就是重新登入，不用再一行
      if (loginAction && /^尚?未登入$/.test(why)) return '';
      if (why.includes('請') || loginAction) return `${st.label}：${why}。`;
      return `${st.label}：${why}，請到設定重新登入。`;
    }
    return '';
  }, [connection, provider, loginAction]);

  // 選單上選的那一家的名字（plan 回來之前、重新比對的空檔也要講得出來）
  const providerLabel = ACCOUNT_PROVIDER_LABELS[provider];

  const removalRows = useMemo(
    () => (plan?.items ?? []).filter((i) => i.action === 'local-only' && toRemove.has(i.symbol)),
    [plan, toRemove],
  );

  /**
   * 套用。**不自己關確認框** —— 從確認框進來時，同步關掉它會讓那個 AlertDialog
   * 整個被卸掉：退場動畫不播，`onCloseAutoFocus` 也不跑。
   * 關閉交給呼叫端在 await 之後做（失敗則整個往上丟，確認框自己會把錯誤講出來、留著）。
   */
  const run = async () => {
    setBusy(true);
    setApplying(true);
    try {
      let r: SyncResult | undefined;
      if (remote) {
        // 遠端沒有移除路徑，所以連 toRemove 都不傳。
        // 套用完重新抓 snapshot —— 市值是雲端用本機推上來的報價重算的，
        // 不從 job 結果裡搬（同一份資料兩個來源遲早會不一致）。
        r = await remoteSyncApply(provider, [...selected], importDividends, (text) =>
          setMsg({ kind: 'info', text }),
        );
        onApplied(await api.snapshot());
      } else {
        const snap = await api.syncApply(provider, [...selected], importDividends, [...toRemove]);
        onApplied(snap);
        r = snap.syncResult;
      }
      const parts: string[] = [];
      if (r?.count) parts.push(`同步 ${r.count} 檔`);
      if (r?.removedCount) parts.push(`移除 ${r.removedCount} 檔的部位`);
      if (r?.skipped?.length) parts.push(`略過 ${r.skipped.join('、')}（有未標記批次）`);
      const skipped = Boolean(r?.skipped?.length);
      // 有略過的不算完整成功：不打勾，讓上面那行結果訊息自己講略過了什麼
      if (!skipped) flashApply('done');
      setApplied(true);
      const done = parts.length ? `已${parts.join('、')}` : '沒有任何變更';
      setMsg(
        skipped && mobile
          ? // 有寫進去的、有略過的：不是失敗，紅色留給什麼都沒寫入的時候
            { kind: 'info', warn: true, text: done, next: '先到編輯持股標上券商，再同步一次。' }
          : { kind: skipped ? 'err' : 'ok', text: done },
      );
      // 保留上面這則結果訊息，不要被重新比對的例行訊息蓋掉
      await load(provider, done);
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '同步失敗' });
      flashApply('error');
      throw e;
    } finally {
      setBusy(false);
      setApplying(false);
    }
  };

  // 有東西要刪就先攔下來確認，其他情況直接跑
  // 直接套用（沒有要移除的）時錯誤已經寫進 msg 了，往上丟只是為了讓確認框看得到
  const apply = () => {
    if (toRemove.size === 0) {
      void run().catch(() => {});
      return;
    }
    setConfirm({
      title: `移除 ${removalRows.length} 檔${mobile ? '' : '的 '}${plan?.providerLabel ?? providerLabel}部位`,
      body: [
        ...removalRows.map((r) => {
          const base = `${r.name}（${r.symbol}）${sheetLabel(r.local?.shares ?? 0)}`;
          if (!r.removesStock) return `${base} —— 只刪這家的批次，別家保留`;
          const div = r.stockDividends ? `，累計股利 ${twdMoney(r.stockDividends)} 也會消失` : '';
          return `${base} —— 整檔移除${div}`;
        }),
        '',
        selected.size > 0 ? `另有 ${selected.size} 檔會照常新增／更新。` : '',
        '存檔前會自動備份，可從 data/backups 復原。',
      ]
        .filter(Boolean)
        .join('\n'),
    });
  };

  const total = selected.size + toRemove.size;
  const label = plan?.providerLabel ?? providerLabel;

  const items = plan?.items ?? [];
  const syncable = items.filter((i) => i.action === 'add' || i.action === 'update');
  const gone = items.filter((i) => i.action === 'local-only');
  const untagged = items.filter((i) => i.action === 'untagged');
  const same = items.filter((i) => i.action === 'same');

  // 步驟：查詢 → 勾選 → 套用；套用成功後停在「完成」，直到再勾一項
  const step = applied ? 3 : !plan?.ok ? 0 : busy ? 2 : 1;
  const stepError = !busy && !applied && (plan ? !plan.ok : msg?.kind === 'err');
  /** 套用成功、差異沒讀回來 */
  const stale = !busy && applied && !plan;
  /** 套用完、沒有再勾別的：沒有東西可以取消了，操作列剩一顆「完成」 */
  const done = mobile && applied && !busy && total === 0;
  // 手機不寫「勾選後按套用」：卡上就有勾選框，規則各組自己講
  const nextStep = mobile && !stepError ? msg?.next :
    busy || applied || !plan?.ok
      ? stepError
        ? providerNote || (loginAction ? undefined : '確認券商連線正常後再重新查詢。')
        : undefined
      : syncable.length > 0 || (gone.length > 0 && !remote)
        ? `勾選要處理的項目後按「套用」${gone.length > 0 && !remote ? '；券商已無部位的不會預設勾選，勾了會再確認一次' : ''}。`
        : undefined;

  const selectedAdd = syncable.filter((i) => i.action === 'add' && selected.has(i.symbol)).length;
  const selectedUpdate = syncable.filter((i) => i.action === 'update' && selected.has(i.symbol)).length;

  const row = (it: SyncItem) => {
    const actionable = it.action === 'add' || it.action === 'update';
    // 遠端沒有移除路徑 —— 不給勾選框，也不假裝勾了會有事發生
    const removable = it.action === 'local-only' && !remote;
    const checked = removable ? toRemove.has(it.symbol) : selected.has(it.symbol);
    const onChange = removable ? toggle(toRemove, setToRemove) : toggle(selected, setSelected);
    // 更新的那一列：哪一個數字變了就把券商那一側標出來
    const sharesChanged = it.action === 'update' && it.local?.shares !== it.broker?.shares;
    const costChanged = it.action === 'update' && it.local?.avgCost !== it.broker?.avgCost;
    const removed = removable && checked;
    // 手機：兩邊同一個單位，差多少另外寫一行（不要只靠變色）
    const pair = comparedShares(it.local?.shares, it.broker?.shares);
    const changes = [
      sharesChanged && pair.diff,
      costChanged && it.local && it.broker && `均價差 ${it.broker.avgCost > it.local.avgCost ? '+' : '−'}${twdPrice(Math.abs(it.broker.avgCost - it.local.avgCost))}`,
    ].filter(Boolean);
    // 手機的均價前面沒有欄名，自己帶
    const avg = (n: number) => (mobile ? `均價 ${twdPrice(n)}` : twdPrice(n));
    return (
      <DiffRow
        key={it.symbol}
        checked={checked}
        removing={removable}
        tag={<span className={`mx-tag${removed ? ' is-danger' : actionable ? ' is-act' : ' is-warn'}`}>{removed ? '移除' : ACTION[it.action].label}</span>}
        check={
          actionable || removable ? (
            <input
              type="checkbox"
              className="sy-checkbox"
              checked={checked}
              onChange={() => {
                setApplied(false);
                onChange(it.symbol);
              }}
              aria-label={`${removable ? '移除' : '同步'} ${it.name}`}
            />
          ) : null
        }
        local={mobile ? pair.local : it.local ? sheetLabel(it.local.shares) : '—'}
        remote={it.broker ? <span className={sharesChanged ? 'is-changed' : undefined}>{mobile ? pair.remote : sheetLabel(it.broker.shares)}</span> : '—'}
        extra={mobile && changes.length > 0 ? changes.map((t) => <span key={String(t)}>{t}</span>) : undefined}
        localSub={it.local ? avg(it.local.avgCost) : undefined}
        remoteSub={it.broker ? <span className={costChanged ? 'is-changed' : undefined}>{avg(it.broker.avgCost)}</span> : undefined}
      >
        <div className="sy-name" title={ACTION[it.action].hint}>
          <span className="c">{it.symbol}</span>
          <span className="n">{it.name}</span>
        </div>
        {it.action === 'add' && <div className="sy-sub">這裡還沒記，會新增一批</div>}
        {it.otherShares > 0 && (
          <div className="sy-sub">
            別家 <span className="num">{it.otherShares.toLocaleString('zh-TW')}</span> 股，不會動到
          </div>
        )}
        {it.action === 'local-only' && (
          <div className={removable && checked ? 'sy-sub is-danger' : 'sy-sub'}>
            {remote
              ? '要移除請到那台電腦操作'
              : it.removesStock
                ? `勾選＝整檔移除${it.stockDividends ? `，累計股利 ${twdMoney(it.stockDividends)} 也會消失` : ''}`
                : '勾選＝只刪這家的批次，別家保留'}
          </div>
        )}
        {it.action === 'untagged' && it.untaggedShares > 0 && (
          <div className="sy-sub">
            未標記 <span className="num">{sheetLabel(it.untaggedShares)}</span>
          </div>
        )}
      </DiffRow>
    );
  };

  const table = (rows: SyncItem[]) => (
    <DiffTable item="商品" local="這裡記的" remote="券商回報">
      {rows.map(row)}
    </DiffTable>
  );

  const groups = (
    <>
      {plan?.needsTagging && plan.needsTagging.length > 0 && !(mobile && untagged.length > 0) && (
        <SyncNote tone="warn">
          {plan.needsTagging.join('、')} 有批次未指定券商，請先在編輯持股裡標上券商，否則會重複計算。
        </SyncNote>
      )}

      {syncable.length > 0 && (
        <DiffGroup title="可同步" count={syncable.length}>
          {table(syncable)}
        </DiffGroup>
      )}

      {gone.length > 0 && (
        <DiffGroup
          title="券商已無部位"
          count={gone.length}
          tone="warn"
          note={
            remote
              ? '這裡標了這家券商，但券商查不到，可能已賣出。'
              : '這裡標了這家券商，但券商查不到，可能已賣出。預設不移除；勾選後套用前會再請你確認，存檔前自動備份。'
          }
        >
          {table(gone)}
        </DiffGroup>
      )}

      {untagged.length > 0 && (
        <DiffGroup title="要先標記券商" count={untagged.length} tone="warn" note={mobile ? '有批次還沒指定券商，先去編輯持股標上券商才能同步，否則會重複計算。' : ACTION.untagged.hint}>
          {table(untagged)}
        </DiffGroup>
      )}

      {plan?.unmapped && plan.unmapped.length > 0 && (
        <SyncNote>
          不會同步：
          {plan.unmapped.map((u) => `${u.symbol}（${u.reason}）`).join('、')}
        </SyncNote>
      )}

      {same.length > 0 && (
        <DiffGroup title="一致" count={same.length} folded>
          <SameList
            label="跟券商一致的持股"
            rows={same.map((it) => {
              const v = it.broker ?? it.local;
              return {
                key: it.symbol,
                name: (
                  <div className="sy-name">
                    <span className="c">{it.symbol}</span>
                    <span className="n">{it.name}</span>
                  </div>
                ),
                value: v ? sheetLabel(v.shares) : '—',
                sub: v ? `均價 ${twdPrice(v.avgCost)}` : undefined,
              };
            })}
          />
        </DiffGroup>
      )}

      {plan?.items.some((i) => typeof i.dividends === 'number') && (
        <label className={mobile ? 'mx-check-line' : 'sy-check-line'}>
          <input
            type="checkbox"
            className="sy-checkbox"
            checked={importDividends}
            onChange={(e) => setImportDividends(e.target.checked)}
          />
          <span>一併匯入券商的除息金額（會覆蓋手動填的股利）</span>
        </label>
      )}
    </>
  );

  return (
    <>
      <Modal
        title={remote ? '請本機同步券商庫存' : '同步庫存'}
        description={remote ? '指令送到那台電腦執行。' : undefined}
        maxWidth={620}
        // 跟著內容伸縮，最多 720：結果只有一兩列時底下不會空一大塊
        maxHeight={720}
        className={mobile ? 'mx-sync-sheet' : 'mf-modal sy-modal'}
        onClose={onClose}
        footer={
          // 手機：套用完只剩「完成」；查詢失敗時沒有東西可套用，整列拿掉（下一步在狀態那一列）
          done ? (
            <Dialog.Close asChild>
              <button ref={cancelRef} type="button" className="btn primary">完成</button>
            </Dialog.Close>
          ) : mobile && !busy && !plan?.ok ? undefined :
          <>
            <span className={mobile ? 'footer-note' : 'footer-note sy-foot'}>
              {plan?.ok && (
                <ChangeSummary parts={[
                    ['新增', selectedAdd],
                    ['更新', selectedUpdate],
                    ['移除', toRemove.size],
                  ]} />
              )}
            </span>
            <Dialog.Close asChild>
              <button ref={cancelRef} type="button" className="btn" disabled={mobile ? applying : busy}>
                取消
              </button>
            </Dialog.Close>
            {/* 查詢中 plan 是 null（鈕本來就停用）；有 plan 又 busy 才是套用中，才轉圈 */}
            <Button
              className="btn primary"
              onClick={apply}
              disabled={busy || total === 0}
              status={applyResult ?? ((mobile ? applying : busy && plan !== null) ? 'busy' : 'idle')}
              busyLabel="處理中…"
              doneLabel="已套用"
              errorLabel="未套用"
            >
              {`套用 ${total} 檔`}
            </Button>
          </>
        }
      >
        <div ref={root} className={mobile ? 'mx-sync' : 'sy-stack'}>
          <InventorySyncSources
            source={provider}
            connection={connection}
            disabled={busy}
            applying={applying}
            onChange={onSourceChange}
            // 遠端只在券商之間切；幣安有自己的視窗
            brokersOnly={remote}
          />

          <SyncSteps steps={remote ? ['送出指令', '勾選差異', '本機套用'] : ['查詢券商', '勾選差異', '套用']} current={step} error={stepError} busy={busy} />

          {/* 遠端模式的兩件事一次講完：為什麼會等、以及為什麼不能刪。
              擺在最上面而不是等使用者去找 —— 「勾不到移除」不解釋的話看起來像壞了。 */}
          {remote && (mobile ? (
            <SyncNote>
              這裡送出指令，那台電腦每 30 秒領一次，要等一下。<strong>遠端不能移除持倉</strong>，要移除請到那台電腦操作。
            </SyncNote>
          ) : (
            <SyncNote>
              券商憑證只在那台電腦上，所以這裡是<strong>下指令</strong>請它去查，
              本機每 30 秒領一次，要等一下。<strong>遠端不能移除持倉</strong>
              —— 移除是唯一會讓股數變少的路徑，只能在那台電腦上操作。
            </SyncNote>
          ))}

          {msg && (
            <SyncStatus
              kind={msg.kind}
              busy={busy && msg.kind === 'info' && !msg.warn}
              warn={msg.warn}
              next={nextStep}
              action={
                stepError || stale ? (
                  loginAction ? (
                    <button type="button" className="btn sm primary" onClick={loginAction}>
                      重新登入
                    </button>
                  ) : (
                    <button type="button" className="btn sm" onClick={() => void load(provider)}>
                      重新查詢
                    </button>
                  )
                ) : undefined
              }
            >
              {msg.text}
            </SyncStatus>
          )}

          {/* 券商整份回 0 筆、本地卻有這家的批次：多半是查詢異常（SDK、帳戶選錯），
              不是全部賣光。移除本來就不預設勾選，這裡再講一次為什麼要小心 */}
          {plan?.brokerEmpty && (
            <SyncNote tone="err" role="alert">
              {label}回傳 0 筆庫存，但這裡還記著這家的部位。請先到券商 App 確認，再決定要不要移除。
            </SyncNote>
          )}

          {mobile ? <StaleWhile busy={busy}>{busy && !plan && !applying ? <MobileDiffSkeleton /> : groups}</StaleWhile> : groups}
        </div>
      </Modal>

      {confirm && (
        <ConfirmDialog
          title={confirm.title}
          confirmLabel="確定移除"
          body={confirm.body}
          onCancel={() => setConfirm(null)}
          onConfirm={run}
          onAfterConfirm={() => {
            setConfirm(null);
            // 套用後已清空選取，套用鈕停用；焦點回到仍可操作的取消鈕。
            cancelRef.current?.focus();
          }}
        />
      )}
    </>
  );
}
