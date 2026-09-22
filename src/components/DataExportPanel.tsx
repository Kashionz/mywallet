import { useEffect, useMemo, useState } from 'react';
import { api, isAbortError } from '../api';
import {
  DEFAULT_EXPORT_OPTIONS,
  buildDataExport,
  serializeDataExport,
  type CashflowExportData,
  type ExportOptions,
  type ExportPrivacy,
  type ExportSections,
} from '../dataExport';
import type { Snapshot } from '../types';

interface Props { snapshot: Snapshot | null; }

const SECTION_OPTIONS: { key: keyof ExportSections; label: string; hint: string }[] = [
  { key: 'holdings', label: '持股', hint: '部位、成本、市值與報酬' },
  { key: 'cash', label: '持有現金', hint: '幣別、餘額與資產占比' },
  { key: 'liabilities', label: '負債', hint: '餘額、利率、期數與月付' },
  { key: 'cashflow', label: '收支流水', hint: '收入、一般支出、固定支出項目與處理紀錄' },
];

const PRIVACY_OPTIONS: { key: keyof ExportPrivacy; label: string; hint: string }[] = [
  { key: 'hideInstitutions', label: '匿名金融機構與券商', hint: '以「金融機構 1、2…」取代，仍保留同一機構的關聯。' },
  { key: 'hideSecurities', label: '隱藏持股名稱與代碼', hint: '以「持股 1、2…」取代，保留配置與報酬比例。' },
  { key: 'hideAmounts', label: '隱藏精確金額與數量', hint: '移除餘額、股數與價格，僅保留比例及報酬率。' },
  { key: 'monthOnly', label: '日期僅保留月份', hint: '收支日期改為 YYYY-MM，也會移除每月繳款日。' },
  { key: 'hideDescriptions', label: '隱藏來源、品項與備註', hint: '保留收支分類，但不匯出自由輸入的文字。' },
];

const EMPTY_CASHFLOW: CashflowExportData = {
  incomes: [],
  expenses: [],
  recurringExpenseRules: [],
  recurringExpenseOccurrences: [],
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

export default function DataExportPanel({ snapshot }: Props) {
  const [options, setOptions] = useState<ExportOptions>(DEFAULT_EXPORT_OPTIONS);
  const [cashflow, setCashflow] = useState<CashflowExportData>(EMPTY_CASHFLOW);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      api.expenses(0, {}, controller.signal),
      api.incomes(0, '', controller.signal),
      api.recurringExpenses(0, '', controller.signal),
    ])
      .then(([expenseResponse, incomeResponse, recurringExpenseResponse]) => setCashflow({
        incomes: incomeResponse.occurrences,
        expenses: expenseResponse.expenses,
        recurringExpenseRules: recurringExpenseResponse.rules,
        recurringExpenseOccurrences: recurringExpenseResponse.occurrences,
      }))
      .catch((cause) => { if (!isAbortError(cause)) setError('無法讀取收支流水，請稍後再試。'); })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, []);

  const selectedCount = Object.values(options.sections).filter(Boolean).length;
  const cashflowUnavailable = options.sections.cashflow && Boolean(error);
  const waitingForCashflow = options.sections.cashflow && loading;
  const incomeCount = cashflow.incomes.length;
  const expenseCount = cashflow.expenses.length + cashflow.recurringExpenseOccurrences.length;
  const recurringExpenseCount = cashflow.recurringExpenseRules.length;
  const output = useMemo(() => {
    if (!snapshot || selectedCount === 0) return '';
    return serializeDataExport(buildDataExport(snapshot, cashflow, options));
  }, [cashflow, options, selectedCount, snapshot]);

  const setSection = (key: keyof ExportSections, checked: boolean) => {
    setOptions((current) => ({ ...current, sections: { ...current.sections, [key]: checked } }));
    setNotice('');
  };
  const setPrivacy = (key: keyof ExportPrivacy, checked: boolean) => {
    setOptions((current) => ({ ...current, privacy: { ...current.privacy, [key]: checked } }));
    setNotice('');
  };
  const copy = async () => {
    try { await copyText(output); setNotice('JSON 已複製到剪貼簿。'); }
    catch { setNotice('複製失敗，請改用下載 JSON。'); }
  };
  const download = () => {
    const blob = new Blob([output], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `mywallet-data-export-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setNotice('JSON 檔案已建立。');
  };

  return (
    <div className="data-export">
      <div className="data-export-intro">
        <div>
          <h4>資料匯出</h4>
          <p className="pane-hint">檔案只在這台裝置上產生，不會因匯出而上傳。內部 ID、登入與連線資訊永遠不會包含。</p>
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

      {cashflowUnavailable && <div className="notice err">{error}你仍可取消勾選收支流水並匯出其他資料。</div>}
      {notice && <div className="notice ok" role="status">{notice}</div>}
      <div className="data-export-summary">
        <span>{selectedCount ? `已選 ${selectedCount} 類資料` : '請至少選擇一類資料'}</span>
        <span>{loading ? '正在整理收支流水…' : `共 ${incomeCount + expenseCount} 筆流水（收入 ${incomeCount}、支出 ${expenseCount}），固定支出 ${recurringExpenseCount} 項`}</span>
      </div>
      <div className="data-export-actions">
        <button type="button" className="btn" disabled={!output || waitingForCashflow || cashflowUnavailable} onClick={() => void copy()}>複製 JSON</button>
        <button type="button" className="btn primary" disabled={!output || waitingForCashflow || cashflowUnavailable} onClick={download}>下載 JSON</button>
      </div>
    </div>
  );
}
