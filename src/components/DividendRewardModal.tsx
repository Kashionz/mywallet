import { useId, useMemo, useState, type FormEvent } from 'react';
import type { StockRow } from '../types';
import { twdMoney } from '../format';
import Modal from './Modal';
import { Disclosure, Field, NumberInput, Select, SummaryBlock, TextInput } from './form';
import { FormError, FormFooter } from './modals/parts';
import { groupDigits } from './record/recordUtils';

interface Props {
  stocks: StockRow[];
  presetStockId?: string;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

const num = (v: string): number => {
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
};

/**
 * 新增待領股息：只填股票與金額，入帳時再選帳戶。
 *
 * 440px：股票（持股清單可能很長，維持下拉）→ 金額 → 將加入待領（彙總塊）→ 更多（備註）。
 */
export default function DividendRewardModal({
  stocks,
  presetStockId = '',
  onClose,
  onSave,
}: Props) {
  const formId = `reward-${useId().replace(/:/g, '')}`;
  const [stockId, setStockId] = useState(presetStockId || stocks[0]?.id || '');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const selected = useMemo(
    () => stocks.find((s) => s.id === stockId) ?? null,
    [stocks, stockId],
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!stockId) {
      setErr('請選擇股票');
      return;
    }
    if (num(amount) <= 0) {
      setErr('金額要大於 0');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await onSave({
        stockId,
        amount: num(amount),
        note: note.trim(),
      });
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="新增待領"
      description="先掛進佇列，入帳時再選台幣帳戶。這是記帳，不是向券商請款。"
      maxWidth={440}
      className="mf-modal sy-modal sy-form"
      onClose={onClose}
      footer={<FormFooter formId={formId} busy={busy} label="加入待領" busyLabel="加入中…" />}
    >
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="待領股息">
        <Field
          label="股票"
          hint={
            selected ? (
              <>
                這檔累計已領 <span className="num">{twdMoney(selected.dividends)}</span>
              </>
            ) : undefined
          }
        >
          <Select value={stockId} onChange={(e) => setStockId(e.target.value)}>
            <option value="">請選擇</option>
            {stocks.map((s) => (
              <option key={s.id} value={s.id}>
                {s.symbol} {s.name}
              </option>
            ))}
          </Select>
        </Field>

        <Field label="金額（TWD）">
          <NumberInput
            emphasis
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            onBlur={() => setAmount(groupDigits)}
            placeholder="0"
          />
        </Field>

        <SummaryBlock
          label="將加入待領"
          detail={selected ? `${selected.symbol} ${selected.name}` : '先選股票'}
          value={selected && num(amount) > 0 ? twdMoney(num(amount)) : '—'}
        />

        <Disclosure summary={note.trim() ? '備註（已填）' : '備註'}>
          <Field label="備註">
            <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如 每股 7.00 × 500 股" />
          </Field>
        </Disclosure>

        <FormError>{err}</FormError>
      </form>
    </Modal>
  );
}
