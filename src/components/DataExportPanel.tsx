import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, isAbortError } from '../api';
import {
  DEFAULT_EXPORT_OPTIONS,
  buildDataExport,
  exportCsvFiles,
  exportFileName,
  serializeDataExport,
  type ExportFormat,
  type ExportLedgers,
  type ExportOptions,
  type ExportPrivacy,
  type ExportSections,
} from '../dataExport';
import type { Snapshot } from '../types';
import { createZip, toBase64 } from '../zip';
import { FormSegmented, cx } from './form';
import CopyButton from './CopyButton';
import { useIsMobile } from '../hooks/useMediaQuery';
import { Icon } from './mx/icons';
import { PickPill, Section, TextButton } from './mx/Kit';
import { useHoldingAmountsHidden, useTotalsHidden } from '../privacy';

interface Props { snapshot: Snapshot | null; }

/** 要另外讀的流水帳。持股、現金、負債在 snapshot 裡，不用讀 */
type Source = 'cashflow' | 'trades' | 'repayments' | 'fxTransfers';
type LoadState = 'loading' | 'ok' | 'error';

const SECTION_OPTIONS: { key: keyof ExportSections; label: string; hint: string; unit: string; source?: Source }[] = [
  { key: 'holdings', unit: '檔', label: '持股', hint: '部位、成本、報酬' },
  { key: 'cash', unit: '個', label: '持有現金', hint: '幣別、餘額、占比' },
  { key: 'liabilities', unit: '筆', label: '負債', hint: '餘額、利率、月付' },
  { key: 'trades', unit: '筆', label: '交易紀錄', hint: '買賣、成交價、手續費', source: 'trades' },
  { key: 'repayments', unit: '筆', label: '還款紀錄', hint: '金額、本金、利息', source: 'repayments' },
  { key: 'fxTransfers', unit: '筆', label: '換匯／轉帳', hint: '帳戶、金額、匯率', source: 'fxTransfers' },
  { key: 'cashflow', unit: '筆', label: '收支流水', hint: '收支與固定收支', source: 'cashflow' },
];

const PRIVACY_OPTIONS: { key: keyof ExportPrivacy; label: string; short: string; hint: string }[] = [
  { key: 'hideInstitutions', short: '機構匿名', label: '匿名金融機構與券商', hint: '以「金融機構 1、2…」取代，仍保留同一機構的關聯。' },
  { key: 'hideSecurities', short: '持股代稱', label: '隱藏持股名稱與代碼', hint: '以「持股 1、2…」取代，交易紀錄用同一組代稱。' },
  { key: 'hideAmounts', short: '不含金額', label: '隱藏精確金額與數量', hint: '移除餘額、股數、價格與交易金額，僅保留比例、報酬率與匯率。' },
  { key: 'monthOnly', short: '只到月份', label: '日期僅保留月份', hint: '所有日期改為 YYYY-MM，也會移除每月繳款日。' },
  { key: 'hideDescriptions', short: '不含備註', label: '隱藏來源、品項與備註', hint: '保留收支分類，但不匯出自由輸入的文字。' },
];

const SOURCE_LABEL: Record<Source, string> = {
  cashflow: '收支流水',
  trades: '交易紀錄',
  repayments: '還款紀錄',
  fxTransfers: '換匯／轉帳',
};

const EMPTY_LEDGERS: Required<ExportLedgers> = {
  incomes: [],
  recurringIncomeRules: [],
  expenses: [],
  recurringExpenseRules: [],
  recurringExpenseOccurrences: [],
  trades: [],
  repayments: [],
  fxTransfers: [],
};

const ALL_LOADING: Record<Source, LoadState> = {
  cashflow: 'loading',
  trades: 'loading',
  repayments: 'loading',
  fxTransfers: 'loading',
};

/** 每一類的小圖示（同一系列：24 格、線寬 1.8） */
const SECTION_ICON: Record<keyof ExportSections, ReactNode> = {
  holdings: <path d="M4 19V9M10 19V5M16 19v-7M22 19H2" />,
  cash: (
    <>
      <rect x="3" y="6" width="18" height="12" rx="3" />
      <circle cx="12" cy="12" r="2.4" />
    </>
  ),
  liabilities: <path d="M4 7h16M4 12h10M4 17h7M17 14l3 3-3 3" />,
  trades: <path d="M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3" />,
  repayments: <path d="M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4M12 8v4l3 2" />,
  fxTransfers: <path d="M4 8h13l-3-3M20 16H7l3 3" />,
  cashflow: <path d="M3 17l5-5 4 3 8-8M15 7h5v5" />,
};

/** 每個 CSV 檔的中文名稱：檔名是英文，旁邊講清楚它是什麼（7 類資料會變成 11 個檔，多的幾個也講得出來） */
const FILE_LABEL: Record<string, string> = {
  'summary.csv': '總覽',
  'holdings.csv': '持股',
  'holding_lots.csv': '持股的每一批',
  'cash.csv': '持有現金',
  'liabilities.csv': '負債',
  'trades.csv': '交易紀錄',
  'repayments.csv': '還款紀錄',
  'fx_transfers.csv': '換匯／轉帳',
  'cashflow.csv': '收支流水',
  'recurring_incomes.csv': '固定收入規則',
  'recurring_expenses.csv': '固定支出規則',
};

/** 隱私處理上次的選擇，記在這台電腦（下次打開照舊，不用再開一次） */
const PRIVACY_KEY = 'mywallet.exportPrivacy';

function loadOptions(): ExportOptions {
  try {
    const saved = JSON.parse(localStorage.getItem(PRIVACY_KEY) ?? 'null') as Partial<ExportPrivacy> | null;
    if (saved && typeof saved === 'object') {
      const privacy = { ...DEFAULT_EXPORT_OPTIONS.privacy };
      for (const key of Object.keys(privacy) as (keyof ExportPrivacy)[]) {
        if (typeof saved[key] === 'boolean') privacy[key] = saved[key];
      }
      return { ...DEFAULT_EXPORT_OPTIONS, privacy };
    }
  } catch {
    /* 讀不到就用預設 */
  }
  return DEFAULT_EXPORT_OPTIONS;
}

function savePrivacy(privacy: ExportPrivacy): void {
  try {
    localStorage.setItem(PRIVACY_KEY, JSON.stringify(privacy));
  } catch {
    /* 存不了：這次照樣有效 */
  }
}

/** 每個 CSV 檔要讀哪一本帳（還在讀的檔名旁邊寫「讀取中…」） */
const FILE_SOURCE: Record<string, Source> = {
  'trades.csv': 'trades',
  'repayments.csv': 'repayments',
  'fx_transfers.csv': 'fxTransfers',
  'cashflow.csv': 'cashflow',
  'recurring_incomes.csv': 'cashflow',
  'recurring_expenses.csv': 'cashflow',
};

/** 小小的 CSV 解析（只給預覽用）：處理引號、逗號、引號裡的換行；去掉 BOM */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** 預覽最多幾列（欄位全部列出，表格可以橫向捲，不截斷） */
const PEEK_ROWS = 3;

/** 手機的預覽先列幾個欄位：持股有 14 個，全列出來比上面的選項還長 */
const PEEK_FIELDS = 6;

/** 金額與數量的欄位（CSV 欄名、JSON 鍵名）。現價與成交價是公開的行情，不遮 */
const AMOUNT_COLUMNS = new Set([
  '股數', '平均成本', '成本', '市值', '已領股利', '未實現損益', '含息總損益', '金額', '台幣價值', '餘額', '月付金',
  '手續費', '交易稅', '實收付', '賣出成本', '已實現損益', '利息', '本金', '轉出金額', '轉入金額', '預估金額',
]);
const AMOUNT_KEYS =
  /"(shares|averageCost|costValue|marketValue|dividendsReceived|unrealizedProfitLoss|totalProfitLoss|amount|twdValue|balance|monthlyPayment|fee|tax|net|costBasis|realized|interest|principal|fromAmount|toAmount|expectedAmount)": -?[\d.]+/g;
const maskJson = (text: string) => text.replace(AMOUNT_KEYS, '"$1": ••••••');

/** 瀏覽器版（沒有本機後端）：交給瀏覽器下載 */
function browserDownload(bytes: Uint8Array<ArrayBuffer>, fileName: string, type: string) {
  const blob = new Blob([bytes], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

type Result =
  | { kind: 'saved'; path: string; directory: string }
  | { kind: 'ok'; text: string }
  | { kind: 'err'; text: string; detail?: string };

export default function DataExportPanel({ snapshot }: Props) {
  const isMobile = useIsMobile();
  const idBase = `xp-${useId().replace(/:/g, '')}`;
  const switchRefs = useRef<Partial<Record<keyof ExportPrivacy, HTMLInputElement | null>>>({});
  const [options, setOptions] = useState<ExportOptions>(loadOptions);
  const [format, setFormat] = useState<ExportFormat>('csv');
  const [ledgers, setLedgers] = useState<Required<ExportLedgers>>(EMPTY_LEDGERS);
  const [load, setLoad] = useState<Record<Source, LoadState>>(ALL_LOADING);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  // 五本帳各讀各的：一本讀不到，只有勾了它才擋，其他照樣能匯出
  const reading = useRef<AbortController | null>(null);
  const read = (only?: readonly Source[]) => {
    const signal = reading.current!.signal;
    const track = <T,>(source: Source, ask: () => Promise<T>, apply: (value: T) => Partial<ExportLedgers>) => {
      if (only && !only.includes(source)) return;
      if (only) setLoad((cur) => ({ ...cur, [source]: 'loading' }));
      ask()
        .then((value) => {
          setLedgers((cur) => ({ ...cur, ...apply(value) }));
          setLoad((cur) => ({ ...cur, [source]: 'ok' }));
        })
        .catch((cause) => {
          if (!isAbortError(cause)) setLoad((cur) => ({ ...cur, [source]: 'error' }));
        });
    };
    track(
      'cashflow',
      () => Promise.all([api.expenses(0, {}, signal), api.incomes(0, '', signal), api.recurringExpenses(0, '', signal)]),
      ([expense, income, recurring]) => ({
        incomes: income.occurrences,
        recurringIncomeRules: income.rules,
        expenses: expense.expenses,
        recurringExpenseRules: recurring.rules,
        recurringExpenseOccurrences: recurring.occurrences,
      }),
    );
    track('trades', () => api.trades(0, '', signal), (r) => ({ trades: r.trades }));
    track('repayments', () => api.liabilities(0, signal), (r) => ({ repayments: r.repayments }));
    track('fxTransfers', () => api.fxTransfers(0, signal), (r) => ({ fxTransfers: r.transfers }));
  };
  useEffect(() => {
    reading.current = new AbortController();
    read();
    return () => reading.current?.abort();
    // 掛載時全部讀一次；之後只有按「重試」才重讀失敗的那幾本
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selected = SECTION_OPTIONS.filter((item) => options.sections[item.key]);
  const neededSources = selected.flatMap((item) => (item.source ? [item.source] : []));
  const loadingSources = neededSources.filter((s) => load[s] === 'loading');
  const failedSources = neededSources.filter((s) => load[s] === 'error');
  // 本機後端才能存到「下載」資料夾；雲端 snapshot 宣告 brokerActions:false
  const canSaveLocally = snapshot?.capabilities?.brokerActions !== false;

  const exportValue = useMemo(
    () =>
      snapshot && Object.values(options.sections).some(Boolean) ? buildDataExport(snapshot, ledgers, options) : null,
    [ledgers, options, snapshot],
  );
  const ready = Boolean(exportValue) && loadingSources.length === 0 && failedSources.length === 0 && !busy;

  const counts: Record<Source, number> = {
    cashflow:
      ledgers.incomes.length + ledgers.expenses.length + ledgers.recurringExpenseOccurrences.length,
    trades: ledgers.trades.length,
    repayments: ledgers.repayments.length,
    fxTransfers: ledgers.fxTransfers.length,
  };

  const setSection = (key: keyof ExportSections, checked: boolean) => {
    setOptions((current) => ({ ...current, sections: { ...current.sections, [key]: checked } }));
    setResult(null);
  };
  /** 全選／全不選：已經全選就全部取消，否則全部勾起來 */
  const allSelected = SECTION_OPTIONS.every((item) => options.sections[item.key]);
  const toggleAll = () => {
    const next = !allSelected;
    setOptions((current) => ({
      ...current,
      sections: Object.fromEntries(SECTION_OPTIONS.map((item) => [item.key, next])) as unknown as ExportSections,
    }));
    setResult(null);
  };
  const setPrivacy = (key: keyof ExportPrivacy, checked: boolean) => {
    setOptions((current) => {
      const privacy = { ...current.privacy, [key]: checked };
      savePrivacy(privacy);
      return { ...current, privacy };
    });
    setResult(null);
  };
  /** 檔案卡上的隱私膠囊：點一下跳到左邊對應的開關 */
  const focusSwitch = (key: keyof ExportPrivacy) => {
    const el = switchRefs.current[key];
    el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    el?.focus({ preventScroll: true });
  };

  const build = (): { fileName: string; bytes: Uint8Array<ArrayBuffer>; type: string } => {
    const now = new Date();
    if (format === 'json') {
      return {
        fileName: exportFileName(now, 'json'),
        bytes: new TextEncoder().encode(serializeDataExport(exportValue!)),
        type: 'application/json;charset=utf-8',
      };
    }
    return { fileName: exportFileName(now, 'zip'), bytes: createZip(exportCsvFiles(exportValue!), now), type: 'application/zip' };
  };

  const save = async () => {
    if (!ready) return;
    setBusy(true);
    setResult(null);
    try {
      const file = build();
      if (canSaveLocally) {
        const out = await api.saveExport(file.fileName, toBase64(file.bytes));
        setResult({ kind: 'saved', path: out.path, directory: out.directory });
      } else {
        browserDownload(file.bytes, file.fileName, file.type);
        setResult({ kind: 'ok', text: `已交給瀏覽器下載：${file.fileName}` });
      }
    } catch (e) {
      // 後端或系統的原始訊息不直接丟給使用者：講發生什麼、可以怎麼做，原文收在「詳細」裡
      setResult({
        kind: 'err',
        text: canSaveLocally
          ? '存不進「下載」資料夾（可能是空間不足或沒有權限）。可以稍後再試，或改用 JSON 的「複製 JSON」。'
          : '瀏覽器沒有開始下載。請稍後再試，或改用 JSON 的「複製 JSON」。',
        detail: e instanceof Error ? e.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  };


  const reveal = async (path: string) => {
    try {
      const { revealItemInDir } = await import('@tauri-apps/plugin-opener');
      await revealItemInDir(path);
    } catch {
      setResult({ kind: 'err', text: `無法開啟檔案總管，檔案在：${path}` });
    }
  };

  // ---------- 右邊的檔案預覽：就是匯出鈕會寫出去的內容（同一份 exportValue） ----------
  const now = useMemo(() => new Date(), []);
  const fileName = exportFileName(now, format === 'json' ? 'json' : 'zip');
  const files = useMemo(
    () =>
      exportValue
        ? exportCsvFiles(exportValue).map((f) => {
            const rows = parseCsv(f.content);
            return { name: f.name, rows, count: Math.max(0, rows.length - 1) };
          })
        : [],
    [exportValue],
  );
  const [peekName, setPeekName] = useState<string | null>(null);
  const peek = files.find((f) => f.name === peekName) ?? files.find((f) => f.name !== 'summary.csv') ?? files[0];
  // JSON 預覽：檔頭（版本、隱私旗標）不好看，直接秀第一類資料的前兩筆（跳過空的紀錄）
  const jsonPeek = useMemo(() => {
    if (format !== 'json' || !exportValue) return '';
    const data = (exportValue.data ?? {}) as Record<string, unknown[]>;
    const filled = (rows: unknown[]) =>
      rows.filter((r) => r && typeof r === 'object' && Object.keys(r as object).length > 0);
    const key = Object.keys(data).find((k) => Array.isArray(data[k]) && filled(data[k]!).length > 0);
    if (!key) return serializeDataExport(exportValue).split('\n').slice(0, 16).join('\n');
    const body = JSON.stringify(filled(data[key]!).slice(0, 2), null, 2);
    return `"${key}": ${body.split('\n').slice(0, 22).join('\n')}`;
  }, [exportValue, format]);
  const privacyOn = PRIVACY_OPTIONS.filter((item) => options.privacy[item.key]);
  /** 這個檔案的資料讀到了沒。讀不到的檔案也是 0 列，不能講成「沒有資料」 */
  const fileState = (name: string): LoadState => {
    const source = FILE_SOURCE[name];
    return source ? load[source] : 'ok';
  };
  const fileLoading = (name: string) => fileState(name) === 'loading';

  /** 每一類有幾筆：snapshot 裡的直接數；流水帳讀完才知道（null = 還在讀，'err' = 讀不到） */
  const sectionCount = (item: (typeof SECTION_OPTIONS)[number]): number | null | 'err' => {
    if (!item.source) {
      if (!snapshot) return null;
      if (item.key === 'holdings') return snapshot.stocks.length;
      if (item.key === 'cash') return snapshot.cash.length;
      return snapshot.liabilities.length;
    }
    if (load[item.source] === 'error') return 'err';
    return load[item.source] === 'ok' ? counts[item.source] : null;
  };

  const peekHead = peek ? peek.rows[0] ?? [] : [];
  const peekBody = peek ? peek.rows.slice(1, 1 + PEEK_ROWS) : [];
  const fileSummary = !files.length
    ? '請至少選擇一類資料'
    : loadingSources.length
      ? `正在讀取${loadingSources.map((s) => SOURCE_LABEL[s]).join('、')}…`
      : format === 'csv'
        ? `${selected.length} 類資料 · ${files.length} 個 CSV 檔，打包成一個 ZIP`
        : `${selected.length} 類資料 · 一個 JSON 檔`;

  const lede = canSaveLocally
    ? '檔案存到這台電腦的「下載」資料夾，不會上傳。內部 ID、登入與連線資訊永遠不會包含。'
    : '檔案只在這台裝置上產生，不會因匯出而上傳。內部 ID、登入與連線資訊永遠不會包含。';

  // 手機用 aria-disabled：匯出中把剛按的鈕真的停用，焦點會掉到 body。點擊由 save() 的 ready 擋
  const off = isMobile ? { 'aria-disabled': !ready || undefined } : { disabled: !ready };
  const exportButton = (
    <button type="button" className={isMobile ? 'mx-set-btn is-primary' : 'btn primary'} {...off} onClick={() => void save()}>
      {busy ? '匯出中…' : format === 'csv' ? '匯出 CSV' : '匯出 JSON'}
    </button>
  );
  const copyButton =
    format === 'json' ? (
      // 成功由鈕自己講（字變成「✓ 已複製」），下面的訊息只留失敗時的替代做法
      <CopyButton
        className={isMobile ? 'mx-set-btn' : 'btn'}
        {...(isMobile && ready ? null : { disabled: !ready })}
        text={() => serializeDataExport(exportValue!)}
        onCopied={() => setResult(null)}
        onCopyError={() => setResult({ kind: 'err', text: '複製失敗，請改用匯出檔案。' })}
      >
        複製 JSON
      </CopyButton>
    ) : null;

  const fileList = (
    <ul className="xp-files" aria-label="壓縮檔裡的檔案">
      {files.map((f) => (
        <li key={f.name}>
          <button
            type="button"
            className={cx('xp-fileitem', f === peek && 'is-on')}
            aria-pressed={f === peek}
            onClick={() => setPeekName(f.name)}
          >
            <span className="n">
              {FILE_LABEL[f.name] ?? f.name}
              <small>{f.name}</small>
            </span>
            <span className="c">{fileLoading(f.name) ? '讀取中…' : `${f.count} 列`}</span>
          </button>
        </li>
      ))}
    </ul>
  );

  const messages = (
    <>
      {failedSources.length > 0 && (
        <div className="notice err" role="alert">
          無法讀取{failedSources.map((s) => SOURCE_LABEL[s]).join('、')}，請稍後再試，或取消勾選後匯出其他資料。
        </div>
      )}
      {result?.kind === 'saved' && (
        <div className="notice ok data-export-saved" role="status">
          <span>
            已存到 <span className="data-export-path">{result.path}</span>
          </span>
          <button type="button" className="m-link" onClick={() => void reveal(result.path)}>
            在檔案總管中顯示
          </button>
        </div>
      )}
      {result && result.kind !== 'saved' && (
        <div className={`notice ${result.kind}`} role={result.kind === 'err' ? 'alert' : 'status'}>
          <span className="xp-notice-body">
            {result.text}
            {result.kind === 'err' && result.detail && (
              <details className="xp-detail">
                <summary>詳細</summary>
                <code>{result.detail}</code>
              </details>
            )}
          </span>
        </div>
      )}
    </>
  );

  // 全站把金額遮起來的時候，預覽也不能露出來。只遮畫面，匯出的檔案照隱私開關
  const amountsHidden = [useTotalsHidden(), useHoldingAmountsHidden()].some(Boolean);
  const [showAmounts, setShowAmounts] = useState(false);
  const [allFields, setAllFields] = useState(false);

  if (isMobile) {
    const maskable = amountsHidden && !options.privacy.hideAmounts;
    const masked = maskable && !showAmounts;
    const names = (sources: readonly Source[]) => sources.map((s) => SOURCE_LABEL[s]).join('、');
    const summary = selected.length === 0 ? '請至少選擇一類資料' : !snapshot ? '資產資料還沒讀到，還不能匯出' : fileSummary;
    const fields = allFields || peekHead.length <= PEEK_FIELDS + 1 ? peekHead.length : PEEK_FIELDS;
    const peekState = peek ? fileState(peek.name) : 'ok';
    const peekLabel = peek ? (FILE_LABEL[peek.name] ?? peek.name) : '';
    const cell = (row: string[], ci: number) => {
      const value = row[ci];
      if (!value) return '—';
      // 總覽是一列一項：看這一列的名稱是不是金額
      const money = AMOUNT_COLUMNS.has(peekHead[ci] ?? '') || (ci > 0 && /（台幣）$/.test(row[0] ?? ''));
      return masked && money ? '••••••' : value;
    };
    return (
      <div className="mx-xp">
        <p className="mx-set-desc">
          <span>{canSaveLocally ? '檔案存到「下載」資料夾，不會上傳。' : '檔案只在這台裝置上產生，不會上傳。'}</span>
          <span>不包含內部 ID、登入與連線資訊。</span>
        </p>

        <Section
          title="選擇資料"
          meta={`${selected.length} / ${SECTION_OPTIONS.length}`}
          action={<TextButton onClick={toggleAll}>{allSelected ? '全不選' : '全選'}</TextButton>}
        >
          <div className="mx-panel mx-set-rows">
            {SECTION_OPTIONS.map((item) => {
              const n = sectionCount(item);
              const countText = n === 'err' ? '讀不到' : n === null ? '讀取中' : `${n} ${item.unit}`;
              const hintId = `${idBase}-${item.key}-hint`;
              return (
                <label className={cx('mx-xp-row', n === 'err' && 'is-err')} key={item.key}>
                  <input
                    type="checkbox"
                    checked={options.sections[item.key]}
                    aria-label={`${item.label}（${countText}）`}
                    aria-describedby={hintId}
                    onChange={(event) => setSection(item.key, event.target.checked)}
                  />
                  <span className="mx-set-tx">
                    <span className="n" aria-hidden="true">{item.label}</span>
                    <span className="s" id={hintId}>{item.hint}</span>
                  </span>
                  <span className="c" aria-hidden="true">{countText}</span>
                </label>
              );
            })}
          </div>
        </Section>

        <Section title="隱私處理" meta={privacyOn.length ? `開了 ${privacyOn.length} 項` : '全部原樣'}>
          <div className="mx-panel mx-set-rows">
            {PRIVACY_OPTIONS.map((item) => (
              <label className="mx-xp-row is-switch" key={item.key}>
                <span className="mx-set-tx">
                  <span className="n">{item.label}</span>
                  <span className="s">{item.hint}</span>
                </span>
                <input
                  type="checkbox"
                  ref={(el) => {
                    switchRefs.current[item.key] = el;
                  }}
                  checked={options.privacy[item.key]}
                  onChange={(event) => setPrivacy(item.key, event.target.checked)}
                />
              </label>
            ))}
          </div>
        </Section>

        <Section title="檔案" label="匯出內容預覽">
          <FormSegmented<ExportFormat>
            aria-label="檔案格式"
            value={format}
            onChange={(v) => {
              setFormat(v);
              setResult(null);
            }}
            options={[
              { value: 'csv', label: 'CSV（Excel）' },
              { value: 'json', label: 'JSON' },
            ]}
          />
          <div className="mx-panel mx-xp-file">
            <div className="head">
              <b className="name">{fileName}</b>
              {privacyOn.length > 0 && (
                <button type="button" className="priv" title="跳到隱私處理的開關" onClick={() => focusSwitch(privacyOn[0]!.key)}>
                  {privacyOn.map((item) => item.short).join('、')}
                </button>
              )}
            </div>
            {maskable && files.length > 0 && (
              <p className="mask">
                <span>{showAmounts ? '匯出的檔案也包含這些金額。' : '預覽先遮住金額，匯出的檔案仍然包含。'}</span>
                <TextButton onClick={() => setShowAmounts((on) => !on)}>{showAmounts ? '遮住金額' : '顯示金額'}</TextButton>
              </p>
            )}
            {files.length === 0 || !peek ? (
              <p className="none">{selected.length === 0 ? '先在上面勾選資料，這裡會出現檔案的內容。' : '資產資料讀到之後，這裡會出現檔案的內容。'}</p>
            ) : format === 'json' ? (
              <pre>{masked ? maskJson(jsonPeek) : jsonPeek}</pre>
            ) : (
              <>
                <div className="pick">
                  <PickPill
                    label="預覽的檔案"
                    value={peek.name}
                    options={files.map((f) => ({
                      value: f.name,
                      label: `${FILE_LABEL[f.name] ?? f.name}　${{ loading: '讀取中…', error: '讀不到', ok: `${f.count} 列` }[fileState(f.name)]}`,
                    }))}
                    onChange={setPeekName}
                  />
                  {peekBody.length > 0 && <span className="cap">{peek.count > PEEK_ROWS ? `前 ${PEEK_ROWS} 列` : '全部'}</span>}
                </div>
                {peekState === 'error' ? (
                  <p className="none">{peekLabel}讀不到，這個檔案現在是空的。</p>
                ) : peekState === 'loading' ? (
                  <p className="none">讀取中…</p>
                ) : peekBody.length ? (
                  // 轉成「一列一個欄位、右邊是前幾筆的值」，不用橫向捲，值也不截斷
                  <div className="peek" role="table" aria-label={`${peek.name} 的前幾列`}>
                    {peekHead.slice(0, fields).map((h, ci) => (
                      <div role="row" key={ci}>
                        {/* 「%」跟著前一個詞，不要自己掉到下一行 */}
                        <span role="rowheader">{h.replace(' %', '\u00a0%')}</span>
                        {peekBody.map((r, ri) => {
                          const value = cell(r, ci);
                          // 數字可以折行、不能截掉；名稱與備註一行放不下就收尾
                          return <span role="cell" key={ri} className={/^[-\d.]+$/.test(value) ? undefined : 'is-text'}>{value}</span>;
                        })}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="none">這個檔案沒有資料，只有表頭。</p>
                )}
                {peekState === 'ok' && peekBody.length > 0 && peekHead.length > PEEK_FIELDS + 1 && (
                  <TextButton className="more" aria-expanded={allFields} onClick={() => setAllFields((on) => !on)}>
                    {allFields ? `只看前 ${PEEK_FIELDS} 個欄位` : `顯示全部 ${peekHead.length} 個欄位`}
                  </TextButton>
                )}
              </>
            )}
          </div>
        </Section>

        {/* 匯出鈕黏在畫面底部，不用捲到最下面才按得到；結果也放這裡，不然訊息會出現在看不到的地方 */}
        <div className="mx-set-acts mx-xp-bar">
          {failedSources.length > 0 ? (
            <div className="notice err" role="alert">
              <i className="mx-set-sign is-err" aria-hidden="true"><Icon name="alert" /></i>
              <span>{names(failedSources)}讀不到，還不能匯出。取消勾選就能先匯出其他資料。</span>
              <TextButton onClick={() => read(failedSources)}>重試</TextButton>
            </div>
          ) : result?.kind === 'saved' ? (
            // 一行就好：這條黏在底部，佔太高會擋住還想再改的選項。完整路徑給報讀器與長按看
            <div className="notice ok is-saved" role="status" title={result.path}>
              <i className="mx-set-sign is-ok" aria-hidden="true"><Icon name="check" /></i>
              <span>
                已存到 {result.directory.split(/[\\/]/).filter(Boolean).pop() ?? result.directory}
                <span className="visually-hidden">：{result.path}</span>
              </span>
              <TextButton aria-label="在檔案總管中顯示" onClick={() => void reveal(result.path)}>顯示</TextButton>
              <button
                type="button"
                className="x"
                aria-label="關閉訊息"
                onClick={(e) => {
                  e.currentTarget.closest('.mx-xp-bar')?.querySelector<HTMLElement>('.is-primary')?.focus();
                  setResult(null);
                }}
              >
                <Icon name="close" />
              </button>
            </div>
          ) : (
            <>
              {result && (
                <div className={`notice ${result.kind}`} role={result.kind === 'err' ? 'alert' : 'status'}>
                  <i className={`mx-set-sign is-${result.kind}`} aria-hidden="true"><Icon name={result.kind === 'err' ? 'alert' : 'check'} /></i>
                  <span>
                    {result.text}
                    {result.kind === 'err' && result.detail && (
                      <details>
                        <summary>詳細</summary>
                        <code>{result.detail}</code>
                      </details>
                    )}
                  </span>
                </div>
              )}
              <span className="sum" aria-live="polite">{summary}</span>
            </>
          )}
          {copyButton}
          {exportButton}
        </div>
      </div>
    );
  }

  return (
    <div className="xp">
      <div className="xp-main">
        <p className="xp-lede">{lede}</p>

        <fieldset className="xp-set">
          <legend className="xp-legend">
            選擇資料
            <span className="xp-legend-n">
              {selected.length} / {SECTION_OPTIONS.length}
            </span>
          </legend>
          <button type="button" className="xp-all" onClick={toggleAll}>
            {allSelected ? '全不選' : '全選'}
          </button>
          <div className="xp-tiles">
            {SECTION_OPTIONS.map((item) => {
              const on = options.sections[item.key];
              const n = sectionCount(item);
              const countText = n === 'err' ? '讀不到' : n === null ? '讀取中' : `${n} ${item.unit}`;
              const hintId = `${idBase}-${item.key}-hint`;
              return (
                <label className={cx('xp-tile', on && 'is-on', n === 'err' && 'is-err')} key={item.key}>
                  <input
                    type="checkbox"
                    checked={on}
                    aria-label={`${item.label}（${countText}）`}
                    aria-describedby={hintId}
                    onChange={(event) => setSection(item.key, event.target.checked)}
                  />
                  <svg className="xp-tile-ico" viewBox="0 0 24 24" aria-hidden="true">
                    {SECTION_ICON[item.key]}
                  </svg>
                  <span className="xp-tile-n" aria-hidden="true">
                    {n === 'err' ? (
                      <em>讀不到</em>
                    ) : n === null ? (
                      '…'
                    ) : (
                      <>
                        {n}
                        <small>{item.unit}</small>
                      </>
                    )}
                  </span>
                  <span className="xp-tile-label" aria-hidden="true">
                    {item.label}
                  </span>
                  <span className="xp-tile-hint" id={hintId}>
                    {item.hint}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <fieldset className="xp-set">
          <legend className="xp-legend">
            隱私處理
            <span className="xp-legend-n">{privacyOn.length ? `開了 ${privacyOn.length} 項` : '全部原樣'}</span>
          </legend>
          <div className="xp-privacy">
            {PRIVACY_OPTIONS.map((item) => (
              <label className="xp-switch-row" key={item.key}>
                <span className="xp-switch-text">
                  <strong>{item.label}</strong>
                  <small>{item.hint}</small>
                </span>
                <input
                  type="checkbox"
                  className="xp-switch"
                  ref={(el) => {
                    switchRefs.current[item.key] = el;
                  }}
                  checked={options.privacy[item.key]}
                  onChange={(event) => setPrivacy(item.key, event.target.checked)}
                />
              </label>
            ))}
          </div>
        </fieldset>
      </div>

      <section className="xp-file" aria-label="匯出內容預覽">
        <div className="xp-file-head">
          <span className={cx('xp-file-ico', format === 'json' && 'is-json')} aria-hidden="true">
            {format === 'json' ? '{ }' : 'ZIP'}
          </span>
          <div className="xp-file-meta">
            <b className="xp-file-name">{fileName}</b>
            {/* 換格式、勾選、開關隱私之後讀出新的內容 */}
            <span aria-live="polite">{fileSummary}</span>
          </div>
        </div>

        <div className="xp-format-wrap">
          <FormSegmented<ExportFormat>
            aria-label="檔案格式"
            className="data-export-format xp-format"
            value={format}
            onChange={(v) => {
              setFormat(v);
              setResult(null);
            }}
            options={[
              { value: 'csv', label: 'CSV（Excel）' },
              { value: 'json', label: 'JSON' },
            ]}
          />
        </div>

        <div className="xp-chips">
          {privacyOn.length ? (
            privacyOn.map((item) => (
              <button
                type="button"
                className="xp-chip"
                key={item.key}
                title={`跳到「${item.label}」`}
                onClick={() => focusSwitch(item.key)}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 3.5 5 6.5v5c0 4.2 2.9 7.6 7 9 4.1-1.4 7-4.8 7-9v-5Z" />
                </svg>
                {item.short}
              </button>
            ))
          ) : (
            <span className="xp-chip is-off">未做隱私處理</span>
          )}
        </div>

        {files.length > 0 && peek ? (
          <>
            {format === 'csv' && (
              <div className={cx('xp-files-wrap', files.length > 5 && 'has-more')}>{fileList}</div>
            )}
            <div className="xp-peek">
              <div className="xp-peek-cap">
                預覽 · {format === 'csv' ? `${FILE_LABEL[peek.name] ?? peek.name}（${peek.name}）前 ${PEEK_ROWS} 列` : `${fileName} › data`}
              </div>
              {format === 'csv' ? (
                peekBody.length ? (
                  <div className="xp-table-scroll">
                    <div className="xp-table" role="table" aria-label={`${peek.name} 的前幾列`}>
                      <div className="xp-tr is-head" role="row">
                        {peekHead.map((h, i) => (
                          <span role="columnheader" key={i}>
                            {h}
                          </span>
                        ))}
                      </div>
                      {peekBody.map((r, ri) => (
                        <div className="xp-tr" role="row" key={ri}>
                          {peekHead.map((_h, ci) => (
                            <span role="cell" key={ci}>
                              {r[ci] ? r[ci] : '—'}
                            </span>
                          ))}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <p className="xp-peek-empty">這個檔案沒有資料，只有表頭。</p>
                )
              ) : (
                <pre className="xp-json">{jsonPeek}</pre>
              )}
            </div>
          </>
        ) : (
          <div className="xp-empty">勾選左邊的資料，這裡會出現檔案的內容。</div>
        )}

        {messages}

        <div className="data-export-actions xp-actions">
          {copyButton}
          {exportButton}
        </div>
      </section>
    </div>
  );
}
