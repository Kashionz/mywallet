import type { Ledger } from '../../../hooks/useLedger';

interface Props {
  ledgers: readonly Ledger<unknown>[];
}

/**
 * 流水帳的提示與讀取錯誤（記完一筆、刪掉一列、略過一期之後的那一行字）。
 * 同一張卡會用到好幾本帳，每本各自的 notice / error 都要講出來。
 */
export default function FlowNotices({ ledgers }: Props) {
  const items = ledgers.flatMap((l, i) => [
    ...(l.notice ? [{ key: `n${i}`, text: l.notice, err: false }] : []),
    ...(l.error ? [{ key: `e${i}`, text: l.error, err: true }] : []),
  ]);
  if (items.length === 0) return null;
  return (
    <>
      {items.map((it) => (
        <div key={it.key} className={it.err ? 'wb-inline-notice err' : 'wb-inline-notice'} role="status">
          {it.text}
        </div>
      ))}
    </>
  );
}
