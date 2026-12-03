import { useId, useMemo, useState, type FormEvent } from 'react';
import type { CashRow, DividendReward } from '../types';
import { twdMoney } from '../format';
import Modal from './Modal';
import { SummaryBlock } from './form';
import { FormError, FormFooter, PickField } from './modals/parts';

interface Props {
  reward: DividendReward;
  cash: CashRow[];
  onClose: () => void;
  onClaim: (cashId: string) => Promise<void>;
}

/**
 * 領取待領：只選台幣帳戶，金額與日期固定。
 *
 * 440px：入帳現金帳戶（帳戶少時是 chips）→ 入帳金額（彙總塊，附帳戶餘額前後）。
 */
export default function DividendClaimModal({ reward, cash, onClose, onClaim }: Props) {
  const formId = `claim-${useId().replace(/:/g, '')}`;
  const twdCash = useMemo(() => cash.filter((c) => c.currency === 'TWD'), [cash]);
  const [cashId, setCashId] = useState(twdCash[0]?.id || '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const selected = useMemo(
    () => twdCash.find((c) => c.id === cashId) ?? null,
    [twdCash, cashId],
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!cashId) {
      setErr('請指定入帳的台幣現金帳戶');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await onClaim(cashId);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '領取失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`領取「${reward.name || reward.symbol}」`}
      description="全額入指定台幣帳戶，並累加該檔已領股利。日期為今天。"
      maxWidth={440}
      className="mf-modal sy-modal sy-form"
      onClose={onClose}
      footer={
        <FormFooter formId={formId} busy={busy} disabled={!cashId} label="領取" busyLabel="領取中…" />
      }
    >
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="領取股息">
        <PickField
          label="入帳現金帳戶"
          variant="accent2"
          options={twdCash.map((c) => ({
            value: c.id,
            label: c.institution,
            title: twdMoney(c.amount),
          }))}
          value={cashId}
          onChange={setCashId}
          placeholder="請選擇台幣帳戶"
          hint={twdCash.length === 0 ? '沒有台幣現金帳戶，請先到資金 › 帳戶新增一筆。' : undefined}
        />

        <SummaryBlock
          label="入帳金額"
          value={twdMoney(reward.amount)}
          detail={
            <>
              <span className="num">{reward.symbol}</span>
              {reward.note ? <> · {keepDatesWhole(reward.note)}</> : ''}
            </>
          }
        >
          {selected && (
            <div className="fm-summary-row">
              <span>{selected.institution} 餘額</span>
              <span className="num fm-summary-num">
                {twdMoney(selected.amount)} → {twdMoney(selected.amount + reward.amount)}
              </span>
            </div>
          )}
        </SummaryBlock>

        <FormError>{err}</FormError>
      </form>
    </Modal>
  );
}

/**
 * 備註裡的日期（「預計 2026-09-25 發放」）不要在連字號後斷行 —— 手機上會變成
 * 「2026-09-」接下一行「25」。日期包成不斷行的等寬片段，其餘文字照常換行。
 */
function keepDatesWhole(note: string) {
  return note.split(/(\d{4}-\d{2}-\d{2})/).map((part, i) =>
    i % 2 === 1 ? (
      <span key={i} className="num" style={{ whiteSpace: 'nowrap' }}>
        {part}
      </span>
    ) : (
      part
    ),
  );
}
