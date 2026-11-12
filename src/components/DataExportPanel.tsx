import { useEffect, useMemo, useState } from 'react';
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
import { FormSegmented } from './form';

interface Props { snapshot: Snapshot | null; }

/** 要另外讀的流水帳。持股、現金、負債在 snapshot 裡，不用讀 */
type Source = 'cashflow' | 'trades' | 'dividends' | 'repayments' | 'fxTransfers';
type LoadState = 'loading' | 'ok' | 'error';

const SECTION_OPTIONS: { key: keyof ExportSections; label: string; hint: string; source?: Source }[] = [
  { key: 'holdings', label: '持股', hint: '部位、成本、市值與報酬' },
  { key: 'cash', label: '持有現金', hint: '幣別、餘額與資產占比' },
  { key: 'liabilities', label: '負債', hint: '餘額、利率、期數與月付' },
  { key: 'trades', label: '交易紀錄', hint: '買賣、成交價、手續費與已實現損益', source: 'trades' },
  { key: 'dividends', label: '已領股息', hint: '日期、金額與入帳帳戶', source: 'dividends' },
  { key: 'repayments', label: '還款紀錄', hint: '還款金額、本金與利息', source: 'repayments' },
  { key: 'fxTransfers', label: '換匯／轉帳', hint: '轉出轉入帳戶、金額與匯率', source: 'fxTransfers' },
  { key: 'cashflow', label: '收支流水', hint: '一般收支、固定收入與固定支出項目及處理紀錄', source: 'cashflow' },
];

const PRIVACY_OPTIONS: { key: keyof ExportPrivacy; label: string; hint: string }[] = [
  { key: 'hideInstitutions', label: '匿名金融機構與券商', hint: '以「金融機構 1、2…」取代，仍保留同一機構的關聯。' },
  { key: 'hideSecurities', label: '隱藏持股名稱與代碼', hint: '以「持股 1、2…」取代，交易與股息用同一組代稱。' },
  { key: 'hideAmounts', label: '隱藏精確金額與數量', hint: '移除餘額、股數、價格與交易金額，僅保留比例、報酬率與匯率。' },
  { key: 'monthOnly', label: '日期僅保留月份', hint: '所有日期改為 YYYY-MM，也會移除每月繳款日。' },
  { key: 'hideDescriptions', label: '隱藏來源、品項與備註', hint: '保留收支分類，但不匯出自由輸入的文字。' },
];

const SOURCE_LABEL: Record<Source, string> = {
  cashflow: '收支流水',
  trades: '交易紀錄',
  dividends: '已領股息',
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
  dividends: [],
  repayments: [],
  fxTransfers: [],
};

const ALL_LOADING: Record<Source, LoadState> = {
  cashflow: 'loading',
  trades: 'loading',
  dividends: 'loading',
  repayments: 'loading',
  fxTransfers: 'loading',
};

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const field = document.createElement('textarea');
  field.value = text;
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.appendChild(field);
  field.select();
  document.execCommand('copy');
  field.remove();
}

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
  | { kind: 'err'; text: string };

export default function DataExportPanel({ snapshot }: Props) {
  const [options, setOptions] = useState<ExportOptions>(DEFAULT_EXPORT_OPTIONS);
  const [format, setFormat] = useState<ExportFormat>('csv');
  const [ledgers, setLedgers] = useState<Required<ExportLedgers>>(EMPTY_LEDGERS);
  const [load, setLoad] = useState<Record<Source, LoadState>>(ALL_LOADING);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  // 五本帳各讀各的：一本讀不到，只有勾了它才擋，其他照樣能匯出
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const track = <T,>(source: Source, promise: Promise<T>, apply: (value: T) => Partial<ExportLedgers>) => {
      promise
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
      Promise.all([api.expenses(0, {}, signal), api.incomes(0, '', signal), api.recurringExpenses(0, '', signal)]),
      ([expense, income, recurring]) => ({
        incomes: income.occurrences,
        recurringIncomeRules: income.rules,
        expenses: expense.expenses,
        recurringExpenseRules: recurring.rules,
        recurringExpenseOccurrences: recurring.occurrences,
      }),
    );
    track('trades', api.trades(0, '', signal), (r) => ({ trades: r.trades }));
    track('dividends', api.dividends(0, '', signal), (r) => ({ dividends: r.dividends }));
    track('repayments', api.liabilities(0, signal), (r) => ({ repayments: r.repayments }));
    track('fxTransfers', api.fxTransfers(0, signal), (r) => ({ fxTransfers: r.transfers }));
    return () => controller.abort();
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
    dividends: ledgers.dividends.length,
    repayments: ledgers.repayments.length,
    fxTransfers: ledgers.fxTransfers.length,
  };
  const countText = neededSources
    .filter((s) => load[s] === 'ok')
    .map((s) => `${SOURCE_LABEL[s]} ${counts[s]} 筆`)
    .join('、');

  const setSection = (key: keyof ExportSections, checked: boolean) => {
    setOptions((current) => ({ ...current, sections: { ...current.sections, [key]: checked } }));
    setResult(null);
  };
  const setPrivacy = (key: keyof ExportPrivacy, checked: boolean) => {
    setOptions((current) => ({ ...current, privacy: { ...current.privacy, [key]: checked } }));
    setResult(null);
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
      setResult({ kind: 'err', text: e instanceof Error ? e.message : '匯出失敗' });
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!ready) return;
    try {
      await copyText(serializeDataExport(exportValue!));
      setResult({ kind: 'ok', text: 'JSON 已複製到剪貼簿。' });
    } catch {
      setResult({ kind: 'err', text: '複製失敗，請改用匯出檔案。' });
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

  return (
    <div className="data-export">
      <div className="data-export-intro">
        <div>
          <h4>資料匯出</h4>
          <p className="pane-hint">
            {canSaveLocally
              ? '檔案存到這台電腦的「下載」資料夾，不會上傳。內部 ID、登入與連線資訊永遠不會包含。'
              : '檔案只在這台裝置上產生，不會因匯出而上傳。內部 ID、登入與連線資訊永遠不會包含。'}
          </p>
        </div>
      </div>

      <fieldset className="export-fieldset">
        <legend>選擇資料</legend>
        <div className="export-option-grid">
          {SECTION_OPTIONS.map((item) => (
            <label className="export-option" key={item.key}>
              <input type="checkbox" checked={options.sections[item.key]} onChange={(event) => setSection(item.key, event.target.checked)} />
              <span><strong>{item.label}</strong><small>{item.hint}</small></span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="export-fieldset">
        <legend>隱私處理</legend>
        <div className="export-privacy-list">
          {PRIVACY_OPTIONS.map((item) => (
            <label className="export-option" key={item.key}>
              <input type="checkbox" checked={options.privacy[item.key]} onChange={(event) => setPrivacy(item.key, event.target.checked)} />
              <span><strong>{item.label}</strong><small>{item.hint}</small></span>
            </label>
          ))}
        </div>
      </fieldset>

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
          {result.text}
        </div>
      )}

      <div className="data-export-summary">
        <span>{selected.length ? `已選 ${selected.length} 類資料` : '請至少選擇一類資料'}</span>
        <span>
          {loadingSources.length
            ? `正在讀取${loadingSources.map((s) => SOURCE_LABEL[s]).join('、')}…`
            : countText}
        </span>
      </div>
      <div className="data-export-actions">
        {/* 格式跟匯出鈕放同一列：「用這個格式匯出」一眼看得懂，不另佔一段 */}
        <FormSegmented<ExportFormat>
          aria-label="檔案格式"
          className="data-export-format"
          value={format}
          onChange={(v) => {
            setFormat(v);
            setResult(null);
          }}
          options={[
            { value: 'csv', label: 'CSV' },
            { value: 'json', label: 'JSON' },
          ]}
        />
        {format === 'json' && (
          <button type="button" className="btn" disabled={!ready} onClick={() => void copy()}>
            複製 JSON
          </button>
        )}
        <button type="button" className="btn primary" disabled={!ready} onClick={() => void save()}>
          {busy ? '匯出中…' : format === 'csv' ? '匯出 CSV' : '匯出 JSON'}
        </button>
      </div>
    </div>
  );
}
