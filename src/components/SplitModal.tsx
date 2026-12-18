import { useId, useState, type FormEvent } from 'react';
import type { StockRow } from '../types';
import { qtyLabel } from '../format';
import Modal from './Modal';
import { Field, NumberInput } from './form';
import { FormError, FormFooter } from './modals/parts';
import { Icon } from './mx/icons';
import { useIsMobile } from '../hooks/useMediaQuery';

interface Props {
  row: StockRow;
  onClose: () => void;
  onSave: (ratio: { ratioFrom: number; ratioTo: number }) => Promise<void>;
}

const parse = (s: string): number => Number(s.replace(/,/g, '').trim());

/**
 * 拆股／反向分割。只收比例，股數與每股成本由後端換算（前端不做試算）。
 *
 * 1 拆 8：拆股前 1 → 拆股後 8；10 併 1（反向分割、減資）：10 → 1。
 * 這檔所有批次一起調，總成本不變；交易與股息紀錄是當時的事實，不回頭改。
 */
export default function SplitModal({ row, onClose, onSave }: Props) {
  const mobile = useIsMobile();
  const formId = `split-${useId().replace(/:/g, '')}`;
  const [ratioFrom, setRatioFrom] = useState('1');
  const [ratioTo, setRatioTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const from = parse(ratioFrom);
    const to = parse(ratioTo);
    if (!(from > 0) || !(to > 0)) return setError('拆股前後的股數都必須大於 0');
    if (from === to) return setError('拆股前後股數相同，不需要調整');
    setBusy(true);
    setError('');
    try {
      await onSave({ ratioFrom: from, ratioTo: to });
    } catch (e2) {
      setError(e2 instanceof Error ? e2.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`拆股／合股 · ${row.symbol}`}
      description={`目前持有 ${qtyLabel(row.shares, row)}。所有批次的股數與每股成本會一起依比例調整，總成本不變。`}
      maxWidth={440}
      className="mf-modal"
      onClose={onClose}
      footer={<FormFooter formId={formId} busy={busy} label="套用" busyLabel="套用中…" />}
    >
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="拆股比例">
        <div className={mobile ? 'mx-split' : 'rec-grid-2'}>
          <Field label="拆股前（股）">
            <NumberInput value={ratioFrom} onChange={(e) => setRatioFrom(e.target.value)} placeholder="1" />
          </Field>
          {mobile && <Icon name="arrow" />}
          <Field label="拆股後（股）" hint="1 拆 8 填 1 → 8；10 併 1 填 10 → 1">
            <NumberInput emphasis autoFocus value={ratioTo} onChange={(e) => setRatioTo(e.target.value)} placeholder="8" />
          </Field>
        </div>
        <FormError>{error}</FormError>
      </form>
    </Modal>
  );
}
