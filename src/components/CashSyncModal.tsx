import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import * as Dialog from 'radix-ui/dialog';
import { ApiError, api } from '../api';
import { remoteApply, remoteJob } from '../remoteSync';
import { ccyAmount } from '../format';
import { useIsMobile } from '../hooks/useMediaQuery';
import type {
  CardSyncItem,
  CashLinkInfo,
  CashSource,
  CashSyncItem,
  CashSyncPlan,
  Snapshot,
} from '../types';
import Modal from './Modal';
import TdccLoginPanel from './TdccLoginPanel';
import Badge from './wb/Badge';
import { ChangeSummary, DiffGroup, DiffRow, DiffTable, SameList, SyncNote, SyncStatus, SyncSteps } from './sync/SyncKit';
import { MobileDiffSkeleton, SourceChips, StaleWhile, useSoftShrink } from './sync/SyncKitMobile';
import { Chips, Field, Select, TextInput } from './form';
import SelectInput from './form/SelectInput';
import Button from './Button';
import { useResultFlash } from '../hooks/useResultFlash';

interface Props {
  remote?: boolean;
  version?: number;
  /** 'liabilities'：負債頁的「同步負債」，只處理信用卡 */
  target?: 'cash' | 'liabilities';
  /** 信用卡綁到哪幾個來源：同步負債時預選已經綁過卡的那一家 */
  liabilityLinks?: Record<string, CashLinkInfo>;
  onClose: () => void;
  onApplied: (snap: Snapshot) => void;
}

const SOURCES: { code: CashSource; label: string; cards?: boolean }[] = [
  { code: 'sinopac', label: '永豐證券交割戶' },
  { code: 'fubon', label: '富邦證券交割戶' },
  { code: 'tdcc', label: '集保 e 存摺' },
  { code: 'esun', cards: true, label: '玉山銀行' },
  { code: 'cathay', cards: true, label: '國泰世華' },
];

/**
 * 送出前就能看出一定會登入失敗的憑證。國泰的網頁登入頁會把密碼裡英數字以外的字元吃掉、
 * 超過長度上限的截掉（實測：`Pw9xYz!@#…` 變成 `Pw9xYz…`）—— 送出去一定是錯的密碼，還會累計
 * 錯誤次數。所以在這裡擋下來講清楚，不要讓它送出。
 */
export function credentialProblem(source: CashSource, password: string, account: string): string | null {
  if (source !== 'cathay') return null;
  if (/[^A-Za-z0-9]/.test(password))
    return '國泰網頁版登入只收英文與數字，密碼裡的符號會被國泰的網頁自動去掉，送出去一定是錯的密碼。請確認這組密碼在國泰網頁版（不是 App）登得進去';
  if (password.length > 16) return '國泰網頁版的密碼最多 16 碼，多的會被截掉';
  if (account.length > 12) return '國泰的用戶代號最多 12 碼';
  return null;
}

/** 帳號欄在各家網銀的叫法 */
const ACCOUNT_LABEL: Partial<Record<CashSource, string>> = { esun: '網銀使用者名稱', cathay: '網銀用戶代號' };

/** 後端錯誤碼只看後綴，不看是哪家銀行（`ESUN_NEEDS_QUERY`…） */
const codeEnds = (code: string | null | undefined, ...suffixes: string[]) =>
  Boolean(code) && suffixes.some((s) => (code as string).endsWith(s));

/**
 * `unbound` 那一列使用者的選擇：新增一列、綁到既有列、還沒選。
 * 「忽略」不在這裡 —— 它是立刻寫進後端的獨立動作，不跟套用一起送。
 */
type Choice = { kind: 'create' } | { kind: 'bind'; id: string } | null;

const BADGE: Record<CashSyncItem['action'] | CardSyncItem['action'], { label: string; tone: 'neutral' | 'warn' }> = {
  update: { label: '更新', tone: 'neutral' },
  same: { label: '一致', tone: 'neutral' },
  unbound: { label: '待綁定', tone: 'warn' },
  ignored: { label: '已忽略', tone: 'neutral' },
  'link-missing': { label: '已刪除', tone: 'warn' },
  'source-missing': { label: '來源查無', tone: 'warn' },
  'currency-mismatch': { label: '幣別不符', tone: 'warn' },
  'no-rate': { label: '缺匯率', tone: 'warn' },
};

/**
 * 從券商／銀行更新現金帳戶餘額（與信用卡負債）。
 *
 * 跟 SyncModal（券商庫存）同一個形狀：先比對再套用，只處理勾選的。三件事跟券商
 * 同步不一樣，都寫在畫面上：
 * 1. 來源給的是**絕對餘額**，會蓋掉這列現在的數字；剛記了一筆交割 T+2 的交易時
 *    銀行那邊還沒反映，所以近期有流水的列不預設勾。
 * 2. **沒有刪除路徑。** 來源查不到的帳戶只能解除綁定，餘額不會被歸零。
 * 3. 第一次要先把來源帳戶對應到一列現金（綁既有列或新增一列）；對應關係記在
 *    本機，不會因為手動改餘額或改名稱而消失。
 *
 * 玉山這種每次都要密碼的來源：先在這裡輸入密碼查一次（後端登入一次、抓回活存與
 * 信用卡快照），比對與套用都用那份快照，不會登入第二次。密碼送出後就從畫面清掉。
 */
/**
 * 「永豐銀行交割戶 …4104（USD）」→ 名稱「永豐銀行交割戶」＋小字「…4104 · USD」。
 * 看不出格式就整串當名稱。
 */
export function splitAccountLabel(label: string): { name: string; tail: string } {
  const m = /^(.*?)\s*(…\S+?)?\s*(?:（([A-Z]{3})）)?$/.exec(label.trim());
  const name = m?.[1]?.trim();
  if (!m || !name) return { name: label, tail: '' };
  return { name, tail: [m[2], m[3]].filter(Boolean).join(' · ') };
}

export default function CashSyncModal({ remote = false, version, target = 'cash', liabilityLinks, onClose, onApplied }: Props) {
  const cardsOnly = target === 'liabilities';
  const sources = cardsOnly ? SOURCES.filter((s) => s.cards) : SOURCES;
  // 同步負債：預設停在已經綁過卡片的那一家銀行
  const [source, setSource] = useState<CashSource>(() =>
    cardsOnly
      ? (sources.find((s) => Object.values(liabilityLinks ?? {}).some((l) => l.source === s.code))?.code ?? sources[0]!.code)
      : 'sinopac',
  );
  const [plan, setPlan] = useState<CashSyncPlan | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [cardSelected, setCardSelected] = useState<Set<string>>(new Set());
  const [cardChoices, setCardChoices] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState(false);
  /** busy 裡「套用」那一段（忽略、解除綁定、重新查詢也會 busy）：只有套用鈕轉圈 */
  const [applying, setApplying] = useState(false);
  /** 套用鈕上閃一下結果（結果訊息在內容最上面，清單長時看不到） */
  const [applyResult, flashApply] = useResultFlash();
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err' | 'info'; text: string; warn?: boolean; undo?: string } | null>(null);
  /** 剛套用完：步驟列停在「完成」，再勾一項就回到「勾選差異」 */
  const [applied, setApplied] = useState(false);
  // 需要密碼的來源：憑證表單的狀態。密碼查詢成功後清掉；確認重送前保留
  const [needCreds, setNeedCreds] = useState(false);
  const [needIdentity, setNeedIdentity] = useState(false);
  const [confirmKind, setConfirmKind] = useState<string | null>(null);
  const [userId, setUserId] = useState('');
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  // 國泰的 OTP：選寄送方式（channel）→ 輸入驗證碼（code）。這兩步用同一個背景瀏覽器，不用再輸入密碼
  const [otpStage, setOtpStage] = useState<'channel' | 'code' | null>(null);
  const [otpChannel, setOtpChannel] = useState<'sms' | 'email' | null>(null);
  // 貼上整組「ABCD-123456」時的前四碼，只拿來跟國泰畫面上的（pagePrefix）核對，不送出
  const [otpPrefix, setOtpPrefix] = useState('');
  const [pagePrefix, setPagePrefix] = useState<string | null>(null);
  const [otp, setOtp] = useState('');
  const otpDigitsRef = useRef<HTMLInputElement>(null);
  const [trustDevice, setTrustDevice] = useState(false);
  const mobile = useIsMobile();
  const root = useSoftShrink();
  const formId = `cash-sync-${useId().replace(/:/g, '')}`;

  /**
   * 忽略、解除綁定之後也會重讀一次：已經勾好的、選好要綁到哪的留著，只拿掉這次
   * 讀回來已經不能處理的。默默清掉的話，使用者會漏套用而不自知。
   */
  const keepPicks = (
    items: readonly (CashSyncItem | CardSyncItem)[],
    candidates: Record<string, readonly { id: string }[]>,
    sel: ReadonlySet<string>,
    ch: Record<string, Choice>,
  ): [Set<string>, Record<string, Choice>] => {
    const kept: Record<string, Choice> = {};
    for (const it of items) {
      const c = ch[it.key];
      if (it.action !== 'unbound' || !c) continue;
      if (c.kind === 'create' || candidates[it.key]?.some((x) => x.id === c.id)) kept[it.key] = c;
    }
    const usable = items.filter((it) => sel.has(it.key) && (it.action === 'update' || (it.action === 'unbound' && kept[it.key])));
    return [new Set(usable.map((it) => it.key)), kept];
  };

  const applyPlan = (result: CashSyncPlan, keepMsg: boolean, picks = false) => {
    setPlan(result);
    if (picks && result.ok) {
      const [sel, ch] = keepPicks(cardsOnly ? [] : result.items, result.candidates ?? {}, selected, choices);
      const [cardSel, cardCh] = keepPicks(result.cards?.items ?? [], result.cards?.candidates ?? {}, cardSelected, cardChoices);
      setSelected(sel);
      setChoices(ch);
      setCardSelected(cardSel);
      setCardChoices(cardCh);
    } else {
      setSelected(new Set(cardsOnly ? [] : (result.recommended ?? [])));
      setChoices({});
      setCardSelected(new Set(result.cards?.recommended ?? []));
      setCardChoices({});
    }
    setConfirmKind(null);
    if (!result.ok) {
      const code = result.errorCode ?? '';
      const stage = codeEnds(code, 'OTP_CHANNEL') ? 'channel' : codeEnds(code, 'OTP_REQUIRED', 'OTP_INVALID') ? 'code' : null;
      setOtpStage(remote ? null : stage);
      if (stage === 'code') {
        setOtpChannel(result.errorExtra?.otpChannel ?? null);
        setPagePrefix(result.errorExtra?.otpPrefix ?? null);
      }
      if (stage) {
        setOtpPrefix('');
        setOtp('');
      }
      const creds = codeEnds(code, 'NEEDS_QUERY', 'NEEDS_IDENTITY', 'CONFIRM_REQUIRED');
      // 等驗證碼的時候不顯示密碼表單（瀏覽器還開著，不必再輸入）
      setNeedCreds(!remote && !stage && (creds || Boolean(result.needsCredentials)));
      setNeedIdentity(codeEnds(code, 'NEEDS_IDENTITY'));
      if (!remote && codeEnds(code, 'CONFIRM_REQUIRED')) setConfirmKind('confirm');
      // 要使用者輸入東西（第一次的身分、每次的密碼、驗證碼）是提示，不是錯誤：不用紅字
      const info = codeEnds(code, 'NEEDS_QUERY', 'NEEDS_IDENTITY', 'NEEDS_VERIFICATION', 'OTP_CHANNEL', 'OTP_REQUIRED');
      setMsg({ kind: info ? 'info' : 'err', text: result.error || '查詢失敗' });
      return;
    }
    setOtpStage(null);
    setOtpPrefix('');
    setPagePrefix(null);
    setOtp('');
    setNeedCreds(false);
    setNeedIdentity(false);
    setPassword('');
    if (keepMsg) return;
    const unbound = (cardsOnly ? 0 : (result.counts.unbound ?? 0)) + (result.cards?.counts.unbound ?? 0);
    const updates = (cardsOnly ? 0 : result.actionable.length) + (result.cards?.actionable.length ?? 0);
    setMsg(
      mobile && unbound + updates > 0
        ? { kind: 'info', text: `有 ${[unbound > 0 && `${unbound} 個帳戶待綁定`, updates > 0 && `${updates} 個金額不同`].filter(Boolean).join('、')}` }
      : unbound > 0
        ? { kind: 'info', text: `有 ${unbound} 個來源帳戶待綁定，請先選擇要綁到哪一列` }
        : updates > 0
          ? { kind: 'info', text: `有 ${updates} 個項目的金額與這裡不同` }
          : { kind: 'ok', text: cardsOnly ? '信用卡應繳與銀行一致，沒有需要更新的項目' : '餘額與來源一致，沒有需要更新的項目' },
    );
  };

  const reqIdRef = useRef(0);

  /**
   * 已經寫進去了、但差異沒讀回來：結果留在句子裡，舊的差異與勾選整份清掉 ——
   * 留著的話「套用」還按得下去，等於拿舊資料再寫一次。
   */
  const reloadFailed = (done: string, why: string) => {
    setPlan(null);
    setSelected(new Set());
    setChoices({});
    setCardSelected(new Set());
    setCardChoices({});
    setMsg({ kind: 'info', warn: true, text: `${done}。重新讀取差異失敗：${why}` });
  };

  /** `done`：剛寫完什麼（保留那句結果）；`picks`：連已經勾好的也留著 */
  const load = async (src: CashSource, done: string | false = false, picks = false) => {
    const keepMsg = done !== false;
    const reqId = ++reqIdRef.current;
    setBusy(true);
    // 套用／解除綁定後的重新整理（keepMsg）保留舊的表，不要整個視窗縮一下再撐開
    if (!keepMsg) setPlan(null);
    if (!keepMsg) setApplied(false);
    if (!keepMsg) setMsg({ kind: 'info', text: '正在查詢餘額…' });
    try {
      const result = remote
        ? await remoteJob<CashSyncPlan>('cash.plan', { source: src }, (text) => {
            if (reqIdRef.current === reqId) setMsg({ kind: 'info', text });
          })
        : await api.cashSyncPlan(src);
      if (reqIdRef.current !== reqId) return;
      if (done && !result.ok) {
        if (!result.errorCode) return reloadFailed(done, result.error || '查詢失敗');
        // 要重新登入：畫面換成登入區，但剛才寫進去的結果還是要講
        applyPlan(result, true);
        setApplied(false);
        setMsg({ kind: 'info', text: `${done}。${result.error || '請重新登入'}` });
        return;
      }
      applyPlan(result, keepMsg, picks);
    } catch (e) {
      if (reqIdRef.current !== reqId) return;
      const why = e instanceof Error ? e.message : '查詢失敗';
      if (done) return reloadFailed(done, why);
      setMsg({ kind: 'err', text: why });
    } finally {
      if (reqIdRef.current === reqId) setBusy(false);
    }
  };

  const query = async (e?: FormEvent, confirm = false) => {
    e?.preventDefault();
    if (!password) {
      setMsg({ kind: 'err', text: '請輸入網銀密碼' });
      return;
    }
    const problem = credentialProblem(source, password, account.trim());
    if (problem) {
      setMsg({ kind: 'err', text: problem });
      return;
    }
    if (needIdentity && (!userId.trim() || !account.trim())) {
      setMsg({ kind: 'err', text: '第一次使用請輸入身分證字號與網銀使用者代號' });
      return;
    }
    const reqId = ++reqIdRef.current;
    setBusy(true);
    setMsg({ kind: 'info', text: '正在登入查詢，可能需要十幾秒…' });
    try {
      const result = await api.cashSyncQuery(source, {
        password,
        userId: userId.trim() || undefined,
        account: account.trim() || undefined,
        confirm,
      });
      if (reqIdRef.current !== reqId) return;
      applyPlan(result, false);
    } catch (err) {
      if (reqIdRef.current !== reqId) return;
      setMsg({ kind: 'err', text: err instanceof Error ? err.message : '查詢失敗' });
    } finally {
      if (reqIdRef.current === reqId) setBusy(false);
    }
  };

  /** OTP 的後兩步：寄驗證碼、送出驗證碼。沒有密碼，後端接著用還開著的那個瀏覽器 */
  const otpStep = async (body: { otpChannel?: 'sms' | 'email'; otp?: string; trustDevice?: boolean }, e?: FormEvent) => {
    e?.preventDefault();
    if (body.otp !== undefined && !body.otp.trim()) {
      setMsg({ kind: 'err', text: '請輸入驗證碼' });
      return;
    }
    const reqId = ++reqIdRef.current;
    setBusy(true);
    setMsg({ kind: 'info', text: body.otp !== undefined ? '正在驗證並查詢，可能需要十幾秒…' : '正在寄送驗證碼…' });
    try {
      const result = await api.cashSyncQuery(source, body);
      if (reqIdRef.current !== reqId) return;
      applyPlan(result, false);
    } catch (err) {
      if (reqIdRef.current !== reqId) return;
      setMsg({ kind: 'err', text: err instanceof Error ? err.message : '驗證失敗' });
    } finally {
      if (reqIdRef.current === reqId) setBusy(false);
    }
  };

  const updateOtp = (raw: string) => {
    // 信裡的整組代碼（ABCD-123456）可以直接貼進來：只留數字，前四碼拿去核對
    const complete = /^([A-Z]{4})[\s-]?(\d{6})$/.exec(raw.trim().toUpperCase());
    if (complete) {
      setOtpPrefix(complete[1]);
      setOtp(complete[2]);
      return;
    }
    setOtpPrefix('');
    setOtp(raw.replace(/\D/g, '').slice(0, 6));
  };
  // 貼上的前四碼跟國泰畫面上的不同：多半是之前寄的舊驗證碼
  const prefixMismatch = Boolean(pagePrefix && otpPrefix && otpPrefix !== pagePrefix);

  useEffect(() => {
    setNeedCreds(false);
    setNeedIdentity(false);
    setConfirmKind(null);
    setPassword('');
    setOtpStage(null);
    setOtpPrefix('');
    setPagePrefix(null);
    setOtp('');
    setTrustDevice(false);
    void load(source);
    // load 每次 render 都是新的閉包，放進依賴會無限重跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  const toggleIn = (set: Set<string>, put: (s: Set<string>) => void) => (key: string) => {
    setApplied(false);
    const next = new Set(set);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    put(next);
  };

  const chooseIn =
    (set: Set<string>, put: (s: Set<string>) => void, setC: (f: (c: Record<string, Choice>) => Record<string, Choice>) => void) =>
    (key: string, choice: Choice) => {
      setApplied(false);
      setC((cur) => ({ ...cur, [key]: choice }));
      const next = new Set(set);
      if (choice) next.add(key);
      else next.delete(key);
      put(next);
    };

  /** 送出的意圖：勾選的 update ＋ 已選好對應方式的 unbound（現金與卡片各一組） */
  const payload = useMemo(() => {
    const collect = (items: { key: string; action: string; label: string }[], sel: Set<string>, ch: Record<string, Choice>) => {
      const keys: string[] = [];
      const binds: Record<string, string> = {};
      const creates: Record<string, { institution?: string }> = {};
      for (const it of items) {
        if (!sel.has(it.key)) continue;
        if (it.action === 'update') keys.push(it.key);
        else if (it.action === 'unbound') {
          const c = ch[it.key];
          if (!c) continue;
          keys.push(it.key);
          if (c.kind === 'bind') binds[it.key] = c.id;
          else creates[it.key] = { institution: it.label };
        }
      }
      return { keys, binds, creates };
    };
    const cash = collect(cardsOnly ? [] : (plan?.items ?? []), selected, choices);
    const cards = collect(plan?.cards?.items ?? [], cardSelected, cardChoices);
    return { ...cash, cardKeys: cards.keys, cardBinds: cards.binds, cardCreates: cards.creates };
  }, [plan, selected, choices, cardSelected, cardChoices, cardsOnly]);

  const run = async () => {
    setBusy(true);
    setApplying(true);
    try {
      const snap = remote
        ? await remoteApply('cash.apply', { source, keys: payload.keys, cardKeys: payload.cardKeys, version: plan?.version },
          (text) => setMsg({ kind: 'info', text }))
        : await api.cashSyncApply(source, payload, version);
      onApplied(snap);
      const r = snap.cashSyncResult;
      const c = snap.cardSyncResult;
      const parts: string[] = [];
      if (r?.updated.length) parts.push(`更新 ${r.updated.length} 個現金帳戶`);
      if (r?.created.length) parts.push(`新增 ${r.created.length} 個現金帳戶`);
      if (c?.updated.length) parts.push(`更新 ${c.updated.length} 筆信用卡負債`);
      if (c?.created.length) parts.push(`新增 ${c.created.length} 筆信用卡負債`);
      const done = parts.length ? `已${parts.join('、')}` : '沒有任何變更';
      setMsg({ kind: 'ok', text: done });
      flashApply('done');
      setApplied(true);
      await load(source, done);
    } catch (e) {
      // 428：查到結果之後來源的登入失效了（集保閒置被登出、網銀要重新輸入密碼）。
      // 不要只留一行紅字：重新查一次，畫面就回到該來源的登入狀態（集保登入區、網銀密碼欄）
      if (!remote && e instanceof ApiError && e.status === 428) {
        await load(source);
        return;
      }
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '更新失敗' });
      flashApply('error');
    } finally {
      setBusy(false);
      setApplying(false);
    }
  };

  const unlink = async (kind: 'cash' | 'card', id: string) => {
    setBusy(true);
    try {
      onApplied(kind === 'cash' ? await api.cashUnlink(id) : await api.cardUnlink(id));
      setMsg({ kind: 'ok', text: '已解除綁定，餘額未變更' });
      await load(source, '已解除綁定，餘額未變更', true);
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '解除失敗' });
    } finally {
      setBusy(false);
    }
  };

  const ignore = async (key: string, ignored: boolean) => {
    setBusy(true);
    try {
      await api.cashSyncIgnore(source, key, ignored);
      const done = ignored ? '已忽略這個帳戶' : '已取消忽略';
      setMsg({ kind: 'ok', text: done, undo: ignored ? key : undefined });
      await load(source, done, true);
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '設定失敗' });
    } finally {
      setBusy(false);
    }
  };

  const total = payload.keys.length + payload.cardKeys.length;
  // 銀行還沒登入（要輸入密碼或驗證碼）、集保登入失效：沒有東西可套用，底部套用列整列拿掉
  const loggingIn = needCreds || otpStage !== null || plan?.errorCode === 'TDCC_NEEDS_VERIFICATION';
  // 查詢還沒回來也算「沒有結果」：切換來源時先清空 plan、把 needCreds 重設掉，
  // 用 loggingIn 判斷的話會在回應到之前閃一下底部列
  const hasPlan = plan !== null && !loggingIn;
  /** 套用成功、差異沒讀回來 */
  const stale = !busy && !plan && Boolean(msg?.warn);
  /** 套用完、沒有再勾別的：沒有東西可以取消了，操作列剩一顆「完成」 */
  const finished = mobile && applied && !busy && total === 0;
  // 套用前須知：要等查到結果才講（登入前還沒有東西可套用）
  const notes = [
    !cardsOnly && hasPlan && (
      <li key="replace">
        套用會以查到的金額<strong>取代</strong>目前餘額；交割中的帳戶先別勾。
      </li>
    ),
    hasPlan && (cardsOnly || source === 'esun' || source === 'cathay' || (plan?.cards?.items.length ?? 0) > 0) && (
      <li key="card">信用卡只更新本期應繳，不會自動記一筆還款。</li>
    ),
    ...(plan?.ok ? (plan.notes ?? []).map((note) => <li key={note}>{note}</li>) : []),
  ].filter(Boolean);
  // 步驟：登入／查詢 →（國泰）驗證碼 → 勾選差異 → 套用
  const bank = source === 'esun' || source === 'cathay';
  const steps = [
    bank ? '登入網銀' : source === 'tdcc' ? '連線集保' : '查詢餘額',
    ...(source === 'cathay' && !remote ? ['驗證碼'] : []),
    '勾選差異',
    '套用',
  ];
  const review = steps.length - 2;
  const step = applied ? steps.length : otpStage ? 1 : !plan?.ok ? 0 : busy ? review + 1 : review;
  const stepError = !busy && !applied && !plan?.ok && msg?.kind === 'err';

  const cashItems = cardsOnly ? [] : (plan?.items ?? []);
  const unboundCount = cashItems.filter((i) => i.action === 'unbound').length + (plan?.cards?.items.filter((i) => i.action === 'unbound').length ?? 0);
  const nextStep = busy
    ? undefined
    : mobile && (needCreds || otpStage !== null)
      ? undefined
    : needCreds
      ? '輸入網銀密碼後按「登入並查詢」。'
      : otpStage === 'channel'
        ? '選驗證碼要寄到哪裡。'
        : otpStage === 'code'
          ? '輸入收到的驗證碼後按「送出驗證碼」。'
          : !remote && source === 'tdcc' && plan?.errorCode === 'TDCC_NEEDS_VERIFICATION'
            ? undefined
            : stepError
              ? '確認來源的登入狀態後再重新查詢。'
              : hasPlan && !applied && unboundCount > 0 && !remote
                ? undefined
                : mobile
                  ? undefined
                : hasPlan && !applied && total + unboundCount > 0
                  ? '勾選要更新的項目後按「套用」。'
                  : undefined;

  /**
   * 一列（現金或卡片）的表格列。兩種只差在「對應到哪一列」的候選來源與解除綁定打哪支 API，
   * 所以共用同一個 render。
   */
  const renderRow = (
    it: CashSyncItem | CardSyncItem,
    kind: 'cash' | 'card',
    sel: Set<string>,
    ch: Record<string, Choice>,
    toggle: (key: string) => void,
    choose: (key: string, c: Choice) => void,
    candidates: { id: string; institution: string; amount: number | null }[],
    showBadge: boolean,
  ) => {
    const recentLedger = kind === 'cash' && (it as CashSyncItem).recentLedger;
    const checkable = it.action === 'update' || (it.action === 'unbound' && Boolean(ch[it.key]));
    const checked = sel.has(it.key);
    const badge = BADGE[it.action];
    const boundId = kind === 'cash' ? (it as CashSyncItem).cashId : (it as CardSyncItem).liabilityId;
    const card = kind === 'card' ? (it as CardSyncItem) : null;
    const local = it.localAmount != null ? ccyAmount(it.localAmount, it.currency) : '—';
    const sourceAmount = it.sourceAmount != null ? ccyAmount(it.sourceAmount, it.currency) : '—';
    const drift =
      kind === 'cash' && (it as CashSyncItem).localDrift != null && Math.abs((it as CashSyncItem).localDrift as number) >= 0.005 ? (
        <div className={mobile ? undefined : 'sy-sub'}>上次同步後 {ccyAmount((it as CashSyncItem).localDrift, it.currency, { signed: true })}</div>
      ) : null;
    // 這一列自己的操作（三種狀態互斥）
    const rowActions = remote ? null : it.action === 'unbound' ? (
      <div className={mobile ? 'mx-bind' : 'sy-bind'}>
        <Select
          aria-label={`${it.label} 對應到`}
          value={ch[it.key]?.kind === 'create' ? '__create' : ch[it.key]?.kind === 'bind' ? (ch[it.key] as { id: string }).id : ''}
          disabled={busy}
          onChange={(e) => {
            const v = e.target.value;
            choose(it.key, v === '' ? null : v === '__create' ? { kind: 'create' } : { kind: 'bind', id: v });
          }}
        >
          <option value="">— 對應到哪一列 —</option>
          <option value="__create">{kind === 'cash' ? `建立新帳戶「${it.label}」` : `新增債務「${it.label}」`}</option>
          {candidates.map((c) => (
            <option key={c.id} value={c.id}>
              綁到 {c.institution}（{ccyAmount(c.amount, it.currency)}）
            </option>
          ))}
        </Select>
        <button type="button" className={mobile ? 'mx-link' : 'btn sm ghost'} disabled={busy} onClick={() => void ignore(it.key, true)}>
          忽略
        </button>
      </div>
    ) : it.action === 'ignored' ? (
      <div className={mobile ? undefined : 'sy-row-actions'}>
        <button type="button" className={mobile ? 'mx-link' : 'btn sm ghost'} disabled={busy} onClick={() => void ignore(it.key, false)}>
          取消忽略
        </button>
      </div>
    ) : boundId && (it.action === 'link-missing' || it.action === 'source-missing' || it.action === 'currency-mismatch') ? (
      <div className={mobile ? undefined : 'sy-row-actions'}>
        <button type="button" className={mobile ? 'mx-link' : 'btn sm ghost'} disabled={busy} onClick={() => void unlink(kind, boundId)}>
          解除綁定
        </button>
      </div>
    ) : null;
    return (
      <DiffRow
        key={`${kind}:${it.key}`}
        checked={checked && checkable}
        tag={<span className={`mx-tag${badge.tone === 'warn' ? ' is-warn' : ' is-act'}`}>{badge.label}</span>}
        check={
          checkable ? (
            <input type="checkbox" className="sy-checkbox" checked={checked} onChange={() => toggle(it.key)} aria-label={`更新 ${it.label}`} />
          ) : null
        }
        local={local}
        remote={<span className={it.action === 'update' ? 'is-changed' : undefined}>{sourceAmount}</span>}
        extra={mobile && it.action === 'update' && it.diff != null ? <><span>差 {ccyAmount(it.diff, it.currency, { signed: true })}</span>{drift}</> : drift}
        actions={rowActions}
      >
        <div className="sy-name">
          <span className="n">{it.label}</span>
          {!mobile && (showBadge || (recentLedger && it.action === 'update')) && (
            <Badge tone={recentLedger && it.action === 'update' ? 'warn' : badge.tone} title={it.hint}>
              {recentLedger && it.action === 'update' ? '近期有記帳' : badge.label}
            </Badge>
          )}
        </div>
        {it.institution && <div className="sy-sub">{mobile ? '綁到' : '→'} {it.institution}</div>}
        {it.hint && <div className="sy-sub">{it.hint}</div>}
        {card?.billingPeriod && (
          <div className="sy-sub">
            {card.billingPeriod} 帳單
            {card.paymentDueDate ? `，${card.paymentDueDate} 到期` : ''}
            {card.minimumPayment != null ? `，最低 ${ccyAmount(card.minimumPayment, it.currency)}` : ''}
          </div>
        )}
      </DiffRow>
    );
  };

  /**
   * 待綁定的一列（不排成表格，也沒有勾選框）：左邊銀行名稱＋下面一行小字（末四碼、幣別），
   * 中間來源回報的金額，右邊一顆小膠囊選「綁到哪一列」與「忽略」。選了就會套用，
   * 改回「不綁定」就不套用 —— 跟勾選框是同一件事，不必再勾一次。
   */
  const bindRow = (it: CashSyncItem) => {
    const ch = choices[it.key];
    const { name, tail } = splitAccountLabel(it.label);
    const zero = it.sourceAmount === 0;
    return (
      <li key={it.key} className={`sy-bind-row${ch ? ' is-set' : ''}`}>
        <div className="sy-bind-name">
          <span className="n">{name}</span>
          {tail && <span className="t">{tail}</span>}
        </div>
        <span className={`sy-bind-amt${zero ? ' is-zero' : ''}`}>
          {it.sourceAmount != null ? ccyAmount(it.sourceAmount, it.currency) : '—'}
        </span>
        {!remote && (
          <>
            <SelectInput
              className={`sy-pick${ch ? ' is-set' : ''}`}
              wrapClassName="sy-pick-wrap"
              aria-label={`${it.label} 對應到`}
              value={ch?.kind === 'create' ? '__create' : ch?.kind === 'bind' ? ch.id : ''}
              disabled={busy}
              onChange={(e) => {
                const v = e.target.value;
                chooseIn(selected, setSelected, setChoices)(it.key, v === '' ? null : v === '__create' ? { kind: 'create' } : { kind: 'bind', id: v });
              }}
            >
              <option value="">{ch ? '不綁定' : '選擇綁定…'}</option>
              <option value="__create">建立新帳戶</option>
              {(plan?.candidates[it.key] ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  綁到 {c.institution}（{ccyAmount(c.amount, it.currency)}）
                </option>
              ))}
            </SelectInput>
            <button type="button" className="sy-bind-ignore" disabled={busy} onClick={() => void ignore(it.key, true)}>
              忽略
            </button>
          </>
        )}
      </li>
    );
  };

  /**
   * 金額不同的一列：勾選框｜名稱（下面一行末四碼與綁到的那一列）｜「這裡記的 → 來源回報」，
   * 下面一行小字是差額。上次同步後這裡又記過帳的話，名稱下面多一行講變動，解釋為什麼會不同。
   */
  const updateRow = (it: CashSyncItem) => {
    const { name, tail } = splitAccountLabel(it.label);
    const checked = selected.has(it.key);
    const drift = it.localDrift != null && Math.abs(it.localDrift) >= 0.005 ? it.localDrift : null;
    const sub = [tail, it.institution && it.institution !== name ? `→ ${it.institution}` : ''].filter(Boolean).join(' · ');
    return (
      <li key={it.key} className={`sy-upd-row${checked ? ' is-checked' : ''}`}>
        <input
          type="checkbox"
          className="sy-checkbox"
          checked={checked}
          onChange={() => toggleIn(selected, setSelected)(it.key)}
          aria-label={`更新 ${it.label}`}
        />
        <div className="sy-upd-name">
          <span className="n">
            {name}
            {it.recentLedger && (
              <Badge tone="warn" title={it.hint}>
                近期有記帳
              </Badge>
            )}
          </span>
          {sub && <span className="t">{sub}</span>}
          {drift != null && <span className="d">上次同步後 {ccyAmount(drift, it.currency, { signed: true })}</span>}
        </div>
        <div className="sy-upd-val">
          <span className="sy-upd-cmp">
            <span className="old">{it.localAmount != null ? ccyAmount(it.localAmount, it.currency) : '—'}</span>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M5 12h13m-5-5 5 5-5 5" />
            </svg>
            <span className="new">{it.sourceAmount != null ? ccyAmount(it.sourceAmount, it.currency) : '—'}</span>
          </span>
          {it.diff != null && <span className="sy-upd-diff">差 {ccyAmount(it.diff, it.currency, { signed: true })}</span>}
        </div>
      </li>
    );
  };

  /** 手機的待綁定：一張卡，金額在右、下面選「綁到哪一列」。選了就會套用，所以沒有勾選框 */
  const mobileBindRow = (it: CashSyncItem) => {
    const ch = choices[it.key];
    const { name, tail } = splitAccountLabel(it.label);
    return (
      <li key={it.key} className={`mx-diff${ch ? ' is-on' : ''}`}>
        <div className="mx-diff-top">
          <div className="who">
            <div className="sy-name"><span className="n">{name}</span></div>
            {tail && <div className="sy-sub">{tail}</div>}
          </div>
          <b className="amt">{it.sourceAmount != null ? ccyAmount(it.sourceAmount, it.currency) : '—'}</b>
        </div>
        {!remote && (
          <div className="mx-diff-acts">
            <div className="mx-bind">
              <Select
                aria-label={`${it.label} 對應到`}
                value={ch?.kind === 'create' ? '__create' : ch?.kind === 'bind' ? ch.id : ''}
                disabled={busy}
                onChange={(e) => {
                  const v = e.target.value;
                  chooseIn(selected, setSelected, setChoices)(it.key, v === '' ? null : v === '__create' ? { kind: 'create' } : { kind: 'bind', id: v });
                }}
              >
                <option value="">{ch ? '不綁定' : '選擇綁定…'}</option>
                <option value="__create">建立新帳戶</option>
                {(plan?.candidates[it.key] ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    綁到 {c.institution}（{ccyAmount(c.amount, it.currency)}）
                  </option>
                ))}
              </Select>
              <button type="button" className="mx-link" disabled={busy} onClick={() => void ignore(it.key, true)}>
                忽略
              </button>
            </div>
          </div>
        )}
      </li>
    );
  };

  /** 手機的「金額不同」：跟庫存同步同一種卡，最下面一行講差多少、為什麼會差 */
  const mobileUpdateRow = (it: CashSyncItem) => {
    const { name, tail } = splitAccountLabel(it.label);
    const checked = selected.has(it.key);
    const drift = it.localDrift != null && Math.abs(it.localDrift) >= 0.005 ? it.localDrift : null;
    const sub = [tail, it.institution && it.institution !== name ? `綁到 ${it.institution}` : ''].filter(Boolean).join(' · ');
    return (
      <DiffRow
        key={it.key}
        checked={checked}
        check={
          <input
            type="checkbox"
            className="sy-checkbox"
            checked={checked}
            onChange={() => toggleIn(selected, setSelected)(it.key)}
            aria-label={`更新 ${it.label}`}
          />
        }
        tag={<span className={`mx-tag ${it.recentLedger ? 'is-warn' : 'is-act'}`} title={it.hint}>{it.recentLedger ? '近期有記帳' : '更新'}</span>}
        local={it.localAmount != null ? ccyAmount(it.localAmount, it.currency) : '—'}
        remote={<span className="is-changed">{it.sourceAmount != null ? ccyAmount(it.sourceAmount, it.currency) : '—'}</span>}
        extra={
          it.diff != null || drift != null ? (
            <>
              {it.diff != null && <span>差 {ccyAmount(it.diff, it.currency, { signed: true })}</span>}
              {drift != null && <span>上次同步後 {ccyAmount(drift, it.currency, { signed: true })}</span>}
            </>
          ) : undefined
        }
      >
        <div className="sy-name"><span className="n">{name}</span></div>
        {sub && <div className="sy-sub">{sub}</div>}
      </DiffRow>
    );
  };

  /** 帳密欄的 Enter（手機鍵盤的「下一項」）：還有下一格就跳過去，最後一格才送出 */
  const nextField = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement)) return;
    const fields = Array.from(e.currentTarget.querySelectorAll<HTMLInputElement>('input'));
    const next = fields[fields.indexOf(e.target) + 1];
    if (!next) return;
    e.preventDefault();
    next.focus();
  };
  /** 手機：登入與驗證的主鈕放在操作列，鍵盤開著也按得到（`form` 指回內容裡的表單） */
  const signIn = !mobile ? undefined : needCreds ? (
    confirmKind ? (
      <Button className="btn primary" disabled={busy || !password} busy={busy} busyLabel="查詢中…" onClick={() => void query(undefined, true)}>
        確認並繼續
      </Button>
    ) : (
      <Button
        type="submit"
        form={formId}
        className="btn primary"
        disabled={busy || !password || Boolean(credentialProblem(source, password, account.trim()))}
        busy={busy}
        busyLabel="查詢中…"
      >
        登入並查詢
      </Button>
    )
  ) : otpStage === 'code' ? (
    <>
      <button type="button" className="btn" disabled={busy} onClick={() => void otpStep({ otpChannel: otpChannel === 'email' ? 'sms' : 'email' })}>
        {otpChannel === 'email' ? '改寄簡訊' : '改寄 Email'}
      </button>
      <Button type="submit" form={formId} className="btn primary" disabled={busy || otp.length !== 6 || prefixMismatch} busy={busy} busyLabel="驗證中…">
        送出驗證碼
      </Button>
    </>
  ) : undefined;

  const table = (head: string, rows: React.ReactNode) => (
    <DiffTable item={head} local="這裡記的" remote="來源回報">
      {rows}
    </DiffTable>
  );

  const cashRow = (it: CashSyncItem, showBadge: boolean) =>
    renderRow(it, 'cash', selected, choices, toggleIn(selected, setSelected), chooseIn(selected, setSelected, setChoices), plan?.candidates[it.key] ?? [], showBadge);
  const cashUpdate = cashItems.filter((i) => i.action === 'update');
  const cashUnbound = cashItems.filter((i) => i.action === 'unbound');
  const cashSame = cashItems.filter((i) => i.action === 'same');
  const cashOther = cashItems.filter((i) => i.action !== 'update' && i.action !== 'unbound' && i.action !== 'same');
  const cards = plan?.cards?.items ?? [];
  const selectedCreates = Object.keys(payload.creates).length + Object.keys(payload.cardCreates).length;
  const selectedBinds = Object.keys(payload.binds).length + Object.keys(payload.cardBinds).length;

  const groups = (
    <>
      {cashUnbound.length > 0 && (
        <DiffGroup title="待綁定" count={cashUnbound.length} tone="warn" note={remote ? '首次綁定請在 Windows 完成。' : mobile ? '第一次要先選它對應到這裡的哪一列；選了才會套用。' : undefined}>
          <ul className={mobile ? 'mx-diffs' : 'sy-bind-list'} aria-label="待綁定的來源帳戶">
            {cashUnbound.map((it) => (mobile ? mobileBindRow(it) : bindRow(it)))}
          </ul>
        </DiffGroup>
      )}

      {cashUpdate.length > 0 && (
        <DiffGroup title="金額不同" count={cashUpdate.length}>
          {mobile ? (
            table('金額不同的帳戶', cashUpdate.map((it) => mobileUpdateRow(it)))
          ) : (
            <ul className="sy-upd-list" aria-label="金額不同的帳戶">
              {cashUpdate.map((it) => updateRow(it))}
            </ul>
          )}
        </DiffGroup>
      )}

      {cashOther.length > 0 && (
        <DiffGroup title="需要注意" count={cashOther.length} tone="warn" note="這些不會被套用；餘額不會被歸零，查不到的帳戶只能解除綁定。">
          {table('來源帳戶', cashOther.map((it) => cashRow(it, true)))}
        </DiffGroup>
      )}

      {cashSame.length > 0 && (
        <DiffGroup title="一致" count={cashSame.length} folded>
          <SameList
            label="跟來源一致的帳戶"
            rows={cashSame.map((it) => ({
              key: it.key,
              name: (
                <>
                  <div className="sy-name">
                    <span className="n">{it.label}</span>
                  </div>
                  {/* 綁到的那一列跟來源同名就不再寫一次 */}
                  {it.institution && it.institution !== it.label && <div className="sy-sub">→ {it.institution}</div>}
                </>
              ),
              value: it.sourceAmount != null ? ccyAmount(it.sourceAmount, it.currency) : '—',
            }))}
          />
        </DiffGroup>
      )}

      {/* 存款查到了、信用卡沒查到：部分失敗。存款照常可以套用，講清楚是哪一半失敗 */}
      {plan?.ok && plan.cardsError && (
        <DiffGroup title="信用卡 → 負債（本期應繳）" tone="warn">
          <SyncNote tone="warn" role="status">
            {plan.cardsError}
          </SyncNote>
          {!cardsOnly && <p className={mobile ? undefined : 'sy-group-note'}>存款的部分不受影響，照常可以套用。</p>}
        </DiffGroup>
      )}

      {cards.length > 0 && plan?.cards && (
        <DiffGroup title="信用卡 → 負債（本期應繳）" count={cards.length} note="勾選的卡片會把負債改成本期剩餘應繳。">
          {table(
            '信用卡',
            cards.map((it) =>
              renderRow(
                it,
                'card',
                cardSelected,
                cardChoices,
                toggleIn(cardSelected, setCardSelected),
                chooseIn(cardSelected, setCardSelected, setCardChoices),
                plan.cards!.candidates[it.key] ?? [],
                it.action !== 'update',
              ),
            ),
          )}
        </DiffGroup>
      )}

      {notes.length > 0 && (
        <ul className={mobile ? 'mx-notes' : 'sy-notes'} aria-label="套用前須知">
          {notes}
        </ul>
      )}
    </>
  );

  return (
    <Modal
      title={cardsOnly ? '同步負債' : '同步帳戶'}
      description={mobile ? undefined : cardsOnly ? '查詢信用卡帳單後勾選要套用的項目。' : '查詢後勾選要套用的項目。'}
      maxWidth={640}
      // 跟著內容伸縮，最多 720：結果只有一兩列時底下不會空一大塊，帳戶多時在裡面捲動
      maxHeight={720}
      className={mobile ? 'mx-sync-sheet' : 'mf-modal sy-modal'}
      onClose={onClose}
      footer={
        // 還沒登入、還在查時整列拿掉，關閉用標題的 ×
        finished ? (
          <Dialog.Close asChild>
            <button type="button" className="btn primary">完成</button>
          </Dialog.Close>
        ) : !hasPlan ? signIn : (
          <>
            <span className={mobile ? 'footer-note' : 'footer-note sy-foot'}>
              <ChangeSummary parts={[
                  ['更新', total - selectedCreates - selectedBinds],
                  ['綁定', selectedBinds],
                  ['新增', selectedCreates],
                ]} />
            </span>
            <Dialog.Close asChild>
              <button type="button" className="btn" disabled={mobile ? applying : busy}>
                取消
              </button>
            </Dialog.Close>
            <Button
              className="btn primary"
              onClick={() => void run()}
              disabled={busy || total === 0}
              status={applyResult ?? (applying ? 'busy' : 'idle')}
              busyLabel="處理中…"
              doneLabel="已套用"
              errorLabel="未套用"
            >
              {`套用 ${total} 個項目`}
            </Button>
          </>
        )
      }
    >
      <div ref={root} className={mobile ? 'mx-sync' : 'sy-stack'}>
        {remote && <SyncNote>由 Windows 同步端查詢與套用。銀行密碼與驗證碼、首次綁定與新增帳戶請在 Windows 完成；玉山與國泰使用 Windows 最近查詢、尚未過期的資料，集保沿用有效登入。Windows 需保持 MyWallet 開啟。</SyncNote>}
        {mobile ? (
          <SourceChips<CashSource>
            label="來源"
            options={sources.map((s) => ({ value: s.code, label: s.label }))}
            value={source}
            // 單純查詢時可以換；登入、驗證、寫入途中不行
            blocked={busy && (plan !== null || needCreds || otpStage !== null)}
            onChange={setSource}
          />
        ) : <Field
          label="來源"
          kind="group"
        >
          <Chips<CashSource>
            options={sources.map((s) => ({ value: s.code, label: s.label }))}
            value={source}
            disabled={busy}
            onChange={(v) => {
              if (v) setSource(v);
            }}
          />
        </Field>}

        <SyncSteps steps={steps} current={step} error={stepError} busy={busy} />

        {msg && (
          <SyncStatus
            kind={msg.kind}
            busy={busy && msg.kind === 'info' && !msg.warn}
            warn={msg.warn}
            next={nextStep}
            action={
              mobile && msg.undo ? (
                <button type="button" className="btn sm" disabled={busy} onClick={() => void ignore(msg.undo!, false)}>
                  復原
                </button>
              ) : confirmKind && !mobile ? (
                <button type="button" className="btn sm primary" disabled={busy || !password} onClick={() => void query(undefined, true)}>
                  確認並繼續
                </button>
              ) : (stepError && !needCreds) || stale ? (
                <button type="button" className="btn sm" onClick={() => void load(source)}>
                  重新查詢
                </button>
              ) : undefined
            }
          >
            {msg.text}
          </SyncStatus>
        )}

        {/* 集保登入失效：就地輸入密碼（＋驗證碼）重新登入，成功後後端已抓好餘額，直接重查 */}
        {!remote && source === 'tdcc' && plan?.errorCode === 'TDCC_NEEDS_VERIFICATION' && (
          <section className={mobile ? 'mx-signin' : 'sy-login'} aria-label="登入集保">
            <TdccLoginPanel variant="inline" onConnected={() => void load('tdcc')} />
          </section>
        )}

        {needCreds && (
          <form id={formId} className={mobile ? 'mx-signin' : 'sy-login'} onSubmit={(e) => void query(e)} onKeyDown={mobile ? nextField : undefined} noValidate aria-label="銀行登入">
            <h4 className={mobile ? undefined : 'sy-login-title'}>登入{sources.find((s) => s.code === source)?.label}網銀</h4>
            {needIdentity && (
              <div className="rec-grid-2">
                <Field label="身分證字號">
                  <TextInput value={userId} onChange={(e) => setUserId(e.target.value.toUpperCase())} autoComplete="off" spellCheck={false} data-1p-ignore {...(mobile ? { autoFocus: true, enterKeyHint: 'next' as const } : {})} />
                </Field>
                <Field label={ACCOUNT_LABEL[source] ?? '網銀使用者代號'}>
                  <TextInput value={account} onChange={(e) => setAccount(e.target.value)} autoComplete="off" spellCheck={false} data-1p-ignore enterKeyHint={mobile ? 'next' : undefined} />
                </Field>
              </div>
            )}
            <Field
              label="網銀密碼"
              error={credentialProblem(source, password, account.trim()) ?? undefined}
              aside={
                // 第一次存下的身分證字號／代號打錯的話，之後每次都會送錯的：給一個改的地方
                !needIdentity && (
                  <button type="button" className="fm-link" disabled={busy} onClick={() => setNeedIdentity(true)}>
                    更換身分證字號／{ACCOUNT_LABEL[source]?.replace('網銀', '') ?? '使用者代號'}
                  </button>
                )
              }
            >
              <TextInput type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" data-1p-ignore autoFocus={!mobile || !needIdentity} enterKeyHint={mobile ? 'go' : undefined} />
            </Field>
            {!mobile && <div className="sy-form-actions">
              <span className="grow" />
              <Button
                type="submit"
                className="btn primary"
                disabled={busy || !password || Boolean(credentialProblem(source, password, account.trim()))}
                busy={busy}
                busyLabel="查詢中…"
              >
                登入並查詢
              </Button>
            </div>}
          </form>
        )}

        {otpStage === 'channel' && (
          <section className={mobile ? 'mx-signin' : 'sy-login'}>
            <h4 className={mobile ? undefined : 'sy-login-title'}>驗證碼要寄到哪裡</h4>
            <div className={mobile ? 'mx-form-actions' : 'sy-otp-channels'} role="group" aria-label="驗證碼寄送方式">
              <button type="button" className="btn" disabled={busy} onClick={() => void otpStep({ otpChannel: 'sms' })}>
                寄到手機簡訊
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => void otpStep({ otpChannel: 'email' })}>
                寄到 Email
              </button>
            </div>
          </section>
        )}

        {otpStage === 'code' && (
          <form id={formId} className={mobile ? 'mx-signin' : 'sy-login'} onSubmit={(e) => void otpStep({ otp, trustDevice }, e)} noValidate aria-label="輸入驗證碼">
            <Field
              label="驗證碼"
              kind="group"
              hint={`${pagePrefix ? `核對信裡的驗證碼開頭是 ${pagePrefix}，輸入後面 6 位數字。` : '輸入驗證碼的 6 位數字（前面的英文不用輸入）。'}${otpChannel === 'email' ? '驗證碼已寄到你在國泰登記的 Email。' : otpChannel === 'sms' ? '驗證碼已寄到你在國泰登記的手機。' : ''}`}
              error={prefixMismatch ? `這組驗證碼開頭是 ${otpPrefix}，國泰畫面上是 ${pagePrefix}：可能是之前寄的舊驗證碼，請用最新那封` : undefined}
            >
              <div className="csm-code" role="group">
                {pagePrefix && (
                  <>
                    {/* 國泰畫面上的前四碼（唯讀）：背景瀏覽器的畫面看不到，讀出來給你核對 */}
                    <TextInput className="csm-code-prefix" aria-label="國泰畫面上的前四碼" value={pagePrefix} readOnly tabIndex={-1} mono />
                    <span className="csm-code-separator" aria-hidden="true">–</span>
                  </>
                )}
                <div className="csm-code-digits">
                  <TextInput
                    ref={otpDigitsRef}
                    className="csm-code-input"
                    aria-label="驗證碼後六碼數字"
                    value={otp}
                    onChange={(e) => updateOtp(e.target.value)}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    spellCheck={false}
                    autoFocus
                    enterKeyHint={mobile ? 'go' : undefined}
                  />
                  <div className="csm-code-slots" aria-hidden="true">
                    {Array.from({ length: 6 }, (_, index) => (
                      <span key={index} className="csm-code-slot" data-testid="cathay-otp-digit" data-next={index === otp.length && otp.length < 6}>
                        {otp[index] ?? ''}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </Field>
            <label className={mobile ? 'mx-check-line' : 'sy-check-line csm-trust'}>
              <input type="checkbox" className="sy-checkbox" checked={trustDevice} onChange={(e) => setTrustDevice(e.target.checked)} />
              <span>
                把這台電腦加入國泰的信任裝置
                <small>之後查詢不必再輸入驗證碼</small>
              </span>
            </label>
            {!mobile && <div className="sy-form-actions">
              <button
                type="button"
                className="btn sm ghost"
                disabled={busy}
                onClick={() => void otpStep({ otpChannel: otpChannel === 'email' ? 'sms' : 'email' })}
              >
                {otpChannel === 'email' ? '改寄到手機簡訊' : '改寄到 Email'}
              </button>
              <span className="grow" />
              <Button type="submit" className="btn primary" disabled={busy || otp.length !== 6 || prefixMismatch} busy={busy} busyLabel="驗證中…">
                送出驗證碼
              </Button>
            </div>}
          </form>
        )}

        {mobile ? <StaleWhile busy={busy && plan !== null && !needCreds && !otpStage}>{busy && !plan && !needCreds && !otpStage ? <MobileDiffSkeleton /> : groups}</StaleWhile> : groups}
      </div>
    </Modal>
  );
}
