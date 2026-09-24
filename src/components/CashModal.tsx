import { useId, useRef, useState, type FormEvent } from 'react';
import type { CashRow } from '../types';
import { formatFxRateToTwd, money } from '../format';
import Modal from './Modal';
import { Field, NumberInput, Select, SummaryBlock, TextInput } from './form';
import { CURRENCIES } from './modals/constants';
import { FormError, FormFooter } from './modals/parts';
import { groupDigits } from './record/recordUtils';

interface Props {
  row: CashRow | null;
  /** 從「編輯名稱與備註」開的：游標停在名稱欄、全選，直接打字就是改名 */
  focusName?: boolean;
  rates: Record<string, number>;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

/**
 * 新增／編輯現金帳戶（資金 › 帳戶的「調整餘額」、⋯「編輯名稱與備註」與 ⋯「新增帳戶」）。
 *
 * 440px：帳戶名稱 → 幣別｜餘額 → 外幣時的台幣換算（彙總塊）→ 備註。
 */
export default function CashModal({ row, focusName = false, rates, onClose, onSave }: Props) {
  const formId = `cash-${useId().replace(/:/g, '')}`;
  const [institution, setInstitution] = useState(row?.institution ?? '');
  const [currency, setCurrency] = useState(row?.currency ?? 'TWD');
  const [amount, setAmount] = useState(groupDigits(String(row?.amount ?? '')));
  const [note, setNote] = useState(row?.note ?? '');
  const [busy, setBusy] = useState(false);
  // 改名入口：第一次聚焦時全選，之後點回來就是一般的游標，不要每次都把字選掉
  const selectOnce = useRef(focusName);
  // `field` 有值 = 這則錯誤屬於某一格；空字串 = 整張表單的錯，畫在最下面
  const [err, setErr] = useState<{ field: string; message: string } | null>(null);

  const errorFor = (field: string) => (err?.field === field ? err.message : undefined);
  /** 改動某一格就把那一格的錯誤收掉 */
  const clearErr = (field: string) => setErr((cur) => (cur?.field === field ? null : cur));

  const value = Number(String(amount).replace(/,/g, '')) || 0;
  const rate = rates[currency] ?? 1;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!institution.trim()) {
      setErr({ field: 'institution', message: '請填寫帳戶名稱' });
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await onSave({
        institution: institution.trim(),
        currency,
        amount: value,
        note: note.trim(),
      });
    } catch (e2) {
      setErr({ field: '', message: e2 instanceof Error ? e2.message : '儲存失敗' });
    } finally {
      // 成功時 App 會關 modal；409 衝突處理完不關、也不 throw，要解掉 busy
      setBusy(false);
    }
  };

  return (
    <Modal
      title={row ? '編輯現金帳戶' : '新增現金帳戶'}
      description="外幣會依即時匯率換算成台幣計入總資產。"
      maxWidth={440}
      className="mf-modal"
      onClose={onClose}
      footer={<FormFooter formId={formId} busy={busy} label="儲存" />}
    >
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="現金帳戶">
        <Field label="帳戶名稱" error={errorFor('institution')}>
          <TextInput
            value={institution}
            onChange={(e) => {
              setInstitution(e.target.value);
              clearErr('institution');
            }}
            placeholder="例如 國泰、中信、臺銀"
            autoFocus={!row || focusName}
            onFocus={(e) => {
              if (!selectOnce.current) return;
              selectOnce.current = false;
              e.currentTarget.select();
            }}
          />
        </Field>

        <div className="rec-grid-2">
          <Field label="幣別">
            <Select value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="餘額">
            <NumberInput
              emphasis
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              onBlur={() => setAmount(groupDigits)}
              placeholder="0"
            />
          </Field>
        </div>

        {/* 備註不收進「更多」：帳戶頁把它當帳戶的副標（「活存 0021」），不是次要欄位 */}
        <Field label="備註（選填）">
          <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如 活存 0021" />
        </Field>

        {currency !== 'TWD' && (
          <SummaryBlock
            label="約合台幣"
            detail={
              <>
                匯率 <span className="num">{formatFxRateToTwd(currency, rate)}</span>
              </>
            }
            value={money(value * rate)}
          />
        )}

        <FormError>{err && !err.field ? err.message : ''}</FormError>
      </form>
    </Modal>
  );
}
