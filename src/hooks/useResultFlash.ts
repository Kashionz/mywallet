import { useCallback, useEffect, useRef, useState } from 'react';
import { RESULT_HOLD_MS, type ResultKind } from '../components/ResultGlyph';

/**
 * 按鈕的「結果」閃一下：`flash('done')`／`flash('error')` 之後 `result` 停在那個值
 * `hold` 毫秒，再自己回到 `null`。連按兩次會從頭算，元件卸載時收掉計時。
 *
 * 用法：`<Button status={result ?? (busy ? 'busy' : 'idle')} doneLabel="已套用" … />`
 * —— 結果排在 busy 前面：套用完緊接著重新讀取（又 busy）時，勾還是先秀完。
 */
export function useResultFlash(hold = RESULT_HOLD_MS): [ResultKind | null, (kind: ResultKind) => void] {
  const [result, setResult] = useState<ResultKind | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const flash = useCallback(
    (kind: ResultKind) => {
      window.clearTimeout(timer.current);
      setResult(kind);
      timer.current = window.setTimeout(() => setResult(null), hold);
    },
    [hold],
  );

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return [result, flash];
}
