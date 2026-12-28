import { useId, useState, type FormEvent } from 'react';
import type { CashRow } from '../types';
import { formatFxRateToTwd, twdMoney } from '../format';
import Modal from './Modal';
import { Field, SummaryBlock, TextInput, useDirty, useFieldError } from './form';
import { CURRENCIES } from './modals/constants';
import { Cells, StageAmount, rateOf } from './modals/mobile';
import { CurrencyAmount, FormError, FormFooter } from './modals/parts';
import { groupDigits } from './record/recordUtils';
import { useIsMobile } from '../hooks/useMediaQuery';

interface Props {
  row: CashRow | null;
  rates: Record<string, number>;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

/**
 * 新增／編輯帳戶（資金 › 帳戶的「編輯帳戶」與 ⋯「新增帳戶」）。
 *
 * 440px：帳戶名稱 → 餘額（幣別在金額欄左邊，跟記一筆收支同一個樣子）→ 備註 →
 * 外幣時的台幣換算（彙總塊，在操作列正上方）。
 */
export default function CashModal({ row, rates, onClose, onSave }: Props) {
  const formId = `cash-${useId().replace(/:/g, '')}`;
  const [institution, setInstitution] = useState(row?.institution ?? '');
  const [currency, setCurrency] = useState(row?.currency ?? 'TWD');
  const [amount, setAmount] = useState(groupDigits(String(row?.amount ?? '')));
  const [note, setNote] = useState(row?.note ?? '');
  const [busy, setBusy] = useState(false);
  const { err, setErr, errorFor, clearErr } = useFieldError();
  const mobile = useIsMobile();

  const value = Number(String(amount).replace(/,/g, '')) || 0;
  // 手機：沒有這個幣別的匯率就講沒有，不拿 1 去乘出一個假的台幣金額
  const rate = mobile ? rateOf(rates, currency) : (rates[currency] ?? 1);
  const dirty = useDirty([institution, amount, note]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!institution.trim()) {
      setErr({ field: 'institution', message: '請填寫帳戶名稱，例如 國泰、中信' });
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
      title={row ? '編輯帳戶' : '新增帳戶'}
      description="外幣會依即時匯率換算成台幣計入總資產。"
      maxWidth={440}
      className="mf-modal rx-cash"
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      footer={<FormFooter formId={formId} busy={busy} label="儲存" />}
    >
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="現金帳戶">
        <Cells>
          <Field label="帳戶名稱" error={errorFor('institution')}>
            <TextInput
              value={institution}
              onChange={(e) => {
                setInstitution(e.target.value);
                clearErr('institution');
              }}
              placeholder="例如 國泰、中信、臺銀"
              autoFocus={!row}
            />
          </Field>
        </Cells>

        {mobile ? (
          <StageAmount label="餘額" amount={amount} onAmount={setAmount} currency={currency} onCurrency={setCurrency} currencies={CURRENCIES} />
        ) : (
          <Field label="餘額">
            <CurrencyAmount
              amount={amount}
              onAmount={setAmount}
              currency={currency}
              onCurrency={setCurrency}
              currencies={CURRENCIES}
            />
          </Field>
        )}

        <Cells>
          {/* 備註不收進「更多」：帳戶頁把它當帳戶的副標（「活存 0021」），不是次要欄位 */}
          <Field label="備註（選填）">
            <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如 活存 0021" />
          </Field>
        </Cells>

        {currency !== 'TWD' && (
          <SummaryBlock
            label="約合台幣"
            detail={
              rate === null ? (
                `目前沒有 ${currency} 匯率`
              ) : (
                <>
                  匯率 <span className="num">{formatFxRateToTwd(currency, rate)}</span>
                </>
              )
            }
            value={rate === null ? '—' : twdMoney(value * rate)}
          />
        )}

        <FormError>{err && !err.field ? err.message : ''}</FormError>
      </form>
    </Modal>
  );
}
