import { ccyAmount } from '../../format';
import { SummaryBlock } from '../form';

interface Props {
  /** 「記入本期支出」「記入本期收入」 */
  label: string;
  /** 這次要記的金額（已解析；≤ 0 = 還沒填好） */
  amount: number;
  currency: string;
  /** 規則的每月預期金額；編輯舊紀錄、沒帶規則時省略 */
  expected?: number;
  /** 最後一行：這個動作不會做什麼（不扣現金／不加現金） */
  effect: string;
}

/** 這一期跟規則的每月預期差多少；沒填金額或沒有規則可比時是 undefined */
export function expectedDiff(amount: number, expected: number | undefined, currency: string): string | undefined {
  if (!(amount > 0) || expected == null || !(expected > 0)) return undefined;
  const amt = (n: number) => ccyAmount(n, currency, { code: false });
  const diff = amount - expected;
  return Math.abs(diff) < 0.005 ? '跟每月預期一樣' : `比每月預期 ${amt(expected)} ${diff > 0 ? '多' : '少'} ${amt(Math.abs(diff))}`;
}

/**
 * 確認支付／確認收到的彙總塊：這一期會記多少、跟規則的預期差多少，以及
 * 「只寫流水、不動現金」—— 按下去之前先講結果。
 */
export function OccurrenceSummary({ label, amount, currency, expected, effect }: Props) {
  const ok = amount > 0;
  const amt = (n: number) => ccyAmount(n, currency, { code: false });
  const detail = expectedDiff(amount, expected, currency);

  return (
    <SummaryBlock
      label={label}
      detail={detail}
      value={
        ok ? (
          <>
            {amt(amount)} <span className="lg-ccy">{currency}</span>
          </>
        ) : (
          '—'
        )
      }
    >
      <div className="fm-summary-row lg-summary-effect">
        <span>{effect}</span>
      </div>
    </SummaryBlock>
  );
}
