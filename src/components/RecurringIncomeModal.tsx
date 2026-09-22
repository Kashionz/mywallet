import { useState, type ReactNode } from 'react';
import * as Dialog from 'radix-ui/dialog';
import type { RecurringIncome } from '../types';
import Modal from './Modal';

const CURRENCIES = ['TWD', 'JPY', 'USD', 'EUR', 'CNY', 'HKD', 'GBP', 'AUD'];

interface Props {
  row?: RecurringIncome | null;
  categories: string[];
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

const currentMonth = () => {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 7);
};

interface MonthSelectProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  trailing?: ReactNode;
}

function MonthSelect({ id, label, value, onChange, trailing }: MonthSelectProps) {
  const [selectedYear, selectedMonth] = value.split('-');
  const thisYear = new Date().getFullYear();
  const valueYear = Number(selectedYear) || thisYear;
  const firstYear = Math.min(thisYear - 10, valueYear);
  const lastYear = Math.max(thisYear + 20, valueYear);
  const years = Array.from({ length: lastYear - firstYear + 1 }, (_, index) => firstYear + index);
  const month = selectedMonth || '01';

  return <div className="field income-month-picker">
    <div className="income-field-label-row">
      <label htmlFor={`${id}-year`}>{label}</label>
      {trailing}
    </div>
    <div className="income-month-selects">
      <select id={`${id}-year`} aria-label={`${label}年份`} value={selectedYear} onChange={(event) => onChange(`${event.target.value}-${month}`)}>
        {years.map((year) => <option key={year} value={year}>{year} 年</option>)}
      </select>
      <select aria-label={`${label}月份`} value={month} onChange={(event) => onChange(`${selectedYear}-${event.target.value}`)}>
        {Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(2, '0')).map((value) => <option key={value} value={value}>{Number(value)} 月</option>)}
      </select>
    </div>
  </div>;
}

export default function RecurringIncomeModal({ row, categories, onClose, onSave }: Props) {
  const [name, setName] = useState(row?.name ?? '');
  const [category, setCategory] = useState(row?.category ?? categories[0] ?? '薪資');
  const [currency, setCurrency] = useState(row?.currency ?? 'TWD');
  const [amount, setAmount] = useState(row ? String(row.expectedAmount) : '');
  const [day, setDay] = useState(row ? String(row.dayOfMonth) : '5');
  const [startMonth, setStartMonth] = useState(row?.startMonth ?? currentMonth());
  const [endMonth, setEndMonth] = useState(row?.endMonth ?? '');
  const [note, setNote] = useState(row?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    const expectedAmount = Number(amount.replace(/,/g, ''));
    const dayOfMonth = Number(day);
    if (!name.trim()) return setError('請輸入收入名稱');
    if (!(expectedAmount > 0)) return setError('預期金額必須大於 0');
    if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) return setError('每月入帳日必須是 1 到 31');
    if (!startMonth) return setError('請選擇開始月份');
    if (endMonth && endMonth < startMonth) return setError('結束月份不可早於開始月份');
    setBusy(true); setError('');
    try {
      await onSave({ name: name.trim(), category, currency, expectedAmount, dayOfMonth, startMonth, endMonth, active: row?.active ?? true, note: note.trim() });
    } catch (e) {
      setError(e instanceof Error ? e.message : '儲存失敗');
    } finally { setBusy(false); }
  };

  return <Modal
    title={row ? '編輯固定收入' : '新增固定收入'}
    description="只建立收入流水，不會增加現金或改變淨資產。"
    maxWidth={560}
    onClose={onClose}
    footer={<><span className="grow" /><Dialog.Close asChild><button className="btn" disabled={busy}>取消</button></Dialog.Close><button className="btn primary" disabled={busy} onClick={submit}>{busy ? '儲存中…' : '儲存'}</button></>}
  >
    {error && <div className="notice err">{error}</div>}
    <div className="expense-form-grid income-form-grid">
      <div className="field"><label htmlFor="income-name">名稱</label><input id="income-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：每月薪資" /></div>
      <div className="field"><label htmlFor="income-category">分類</label><select id="income-category" value={category} onChange={(e) => setCategory(e.target.value)}>{categories.map((value) => <option key={value}>{value}</option>)}</select></div>
      <div className="field"><label htmlFor="income-currency">幣別</label><select id="income-currency" value={currency} onChange={(e) => setCurrency(e.target.value)}>{CURRENCIES.map((value) => <option key={value}>{value}</option>)}</select></div>
      <div className="field"><label htmlFor="income-amount">每月預期金額</label><input id="income-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" /></div>
      <div className="field income-day-field"><label htmlFor="income-day">每月入帳日</label><input id="income-day" type="number" min="1" max="31" value={day} onChange={(e) => setDay(e.target.value)} /></div>
    </div>
    <fieldset className="income-period-fieldset">
      <legend>執行期間</legend>
      <div className="income-period-grid">
        <MonthSelect id="income-start" label="開始月份" value={startMonth} onChange={setStartMonth} />
        {endMonth ? <MonthSelect
          id="income-end"
          label="結束月份"
          value={endMonth}
          onChange={setEndMonth}
          trailing={<label className="income-open-ended" htmlFor="income-no-end"><input id="income-no-end" type="checkbox" checked={false} onChange={(event) => { if (event.target.checked) setEndMonth(''); }} /><span>無期限</span></label>}
        /> : <div className="field income-month-picker">
          <div className="income-field-label-row"><span className="field-label">結束月份</span><label className="income-open-ended" htmlFor="income-no-end"><input id="income-no-end" type="checkbox" checked onChange={(event) => { if (!event.target.checked) setEndMonth(startMonth); }} /><span>無期限</span></label></div>
          <div className="income-open-ended-status">持續執行，直到手動停用</div>
        </div>}
      </div>
    </fieldset>
    <div className="field expense-note-field"><label htmlFor="income-note">備註</label><textarea id="income-note" rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></div>
  </Modal>;
}
