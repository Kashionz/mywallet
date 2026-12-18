import { useLayoutEffect, useRef, type ChangeEvent, type CSSProperties, type ReactNode } from 'react';
import { Chips, Field, NumberInput, TextInput, cx, type NumberInputProps } from '../form';
import SelectInput from '../form/SelectInput';
import { useIsMobile } from '../../hooks/useMediaQuery';
import { groupDigits, localToday } from '../record/recordUtils';
import { isoDate } from '../../selectors/dates';

/*
 * 手機（≤720px）彈出的表單零件。桌機的 markup 不經過這裡：`Cells` 在桌機只是
 * 把子元素原樣放回去，其他只在手機分支使用。樣式在 styles/mx/sheets*.css。
 */

/** 一組欄位：手機是同一張白面、髮絲線分隔；桌機沒有這一層 */
export function Cells({ className, children }: { className?: string; children: ReactNode }) {
  const mobile = useIsMobile();
  return mobile ? <div className={cx('mx-cells', className)}>{children}</div> : <>{children}</>;
}

/* ---------- 金額輸入 ---------- */

/** 千分位，連負數一起（`groupDigits` 只認正數；透支帳戶的餘額是負的）。負號寫成全站用的「−」 */
export function groupAmount(text: string): string {
  const t = text.trim();
  if (!/^[-−]/.test(t)) return groupDigits(text);
  return `−${groupDigits(t.slice(1))}`;
}

/** 「−」寫回 `-`，`Number()` 才認得 */
export const plainAmount = (text: string): string => text.replace('−', '-');

/** 數字大約佔幾個字寬（逗號、小數點比較窄）：字級靠它算，位數多了自動縮小 */
const textLen = (text: string, min: number) => {
  let n = 0;
  for (const ch of text) n += ch === ',' || ch === '.' ? 0.45 : 1;
  return Math.max(n, min);
};

/** 一段文字裡跟分組無關的字（數字、小數點、負號）有幾個 */
const solid = (text: string) => text.replace(/[,\s]/g, '').length;

/**
 * 邊打邊補千分位。補完逗號字串變長，瀏覽器會把游標丟到最後面，所以記住「游標左邊有幾個
 * 數字」再放回去 —— 在中間改一個數字時才不會跳走。
 */
function useGrouped(onText: (text: string) => void) {
  const ref = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const want = caret.current;
    caret.current = null;
    if (want === null || !el || document.activeElement !== el) return;
    let at = 0;
    for (let seen = 0; at < el.value.length && seen < want; at++) if (solid(el.value[at]!)) seen++;
    el.setSelectionRange(at, at);
  });
  const onChange = (e: ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    const next = groupAmount(raw);
    caret.current = solid(raw.slice(0, e.target.selectionStart ?? raw.length));
    onText(next);
  };
  return { ref, onChange };
}

type AmountInputProps = Omit<NumberInputProps, 'value' | 'onChange' | 'ref'> & { value: string; onText: (text: string) => void };

/** 欄位裡的大數字：邊打邊補千分位，放不下就縮字，不會從中間被切掉（看起來像另一個數字） */
export function AmountInput({ onText, value, ...rest }: AmountInputProps) {
  return (
    <span className="mx-num" style={{ '--len': textLen(value, 4).toFixed(2) } as CSSProperties}>
      <NumberInput {...rest} {...useGrouped(onText)} value={value} />
    </span>
  );
}

interface StageProps {
  label: ReactNode;
  error?: ReactNode;
  hint?: ReactNode;
  aside?: ReactNode;
  amount: string;
  onAmount: (text: string) => void;
  currency: string;
  /** 省略 = 幣別不能改，只寫出來（`currency` 是空字串就不寫：欄名已經講了） */
  onCurrency?: (ccy: string) => void;
  currencies?: readonly string[];
  autoFocus?: boolean;
}

/**
 * 金額舞台：整張彈出的主角，置中的超大輸入（原生數字鍵盤），幣別是底下一顆小膠囊。
 * 一張彈出只放一個 —— 其他數字都在下面的欄位群組裡。
 */
export function StageAmount({ label, error, hint, aside, ...control }: StageProps) {
  return (
    <Field label={label} error={error} hint={hint} aside={aside} className="mx-stage">
      <StageControl {...control} />
    </Field>
  );
}

type ControlProps = Omit<StageProps, 'label' | 'error' | 'hint' | 'aside'> & {
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
};

function StageControl({ amount, onAmount, currency, onCurrency, currencies = [], autoFocus, ...aria }: ControlProps) {
  // 呼叫端拿到的一律是 `-`，畫面上寫「−」
  const shown = groupAmount(amount);
  const grouped = useGrouped((text) => onAmount(plainAmount(text)));
  // 清單外的幣別（同步進來的 SGD 帳戶）也要列得出來，不然 select 會退回第一個、寫成 TWD
  const options = !currency || currencies.includes(currency) ? currencies : [currency, ...currencies];
  return (
    <div className="mx-stage-box" style={{ '--len': textLen(shown, 5).toFixed(2) } as CSSProperties}>
      <NumberInput {...aria} {...grouped} className="mx-stage-input" value={shown} placeholder="0" autoFocus={autoFocus} />
      {onCurrency ? (
        <SelectInput className="mx-stage-ccy" aria-label="幣別" value={currency} onChange={(e) => onCurrency(e.target.value)}>
          {options.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </SelectInput>
      ) : currency ? (
        <span className="mx-stage-ccy is-fixed">{currency}</span>
      ) : null}
    </div>
  );
}

/* ---------- 匯率 ---------- */

/** 1 單位外幣換多少台幣；沒有這個幣別的匯率是 `null`，不能當成 1（會算出一個假的台幣金額） */
export function rateOf(rates: Record<string, number>, currency: string): number | null {
  if (currency === 'TWD') return 1;
  const r = rates[currency];
  return r !== undefined && r > 0 ? r : null;
}

/**
 * 成交匯率寫成一整句，永遠用大於 1 的那個方向：日圓換美元寫成小數只剩「0.007」一位
 * 有效數字，反過來「1 USD = 146.926 JPY」才看得出匯差。`rate` = 1 單位 from 換到多少 to。
 */
export function fxSentence(from: string, to: string, rate: number | null | undefined): string {
  if (!rate || rate <= 0) return '—';
  const [one, many, n] = rate >= 1 ? [from, to, rate] : [to, from, 1 / rate];
  return `1 ${one} = ${n.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} ${many}`;
}

/* ---------- 選項與日期 ---------- */

/**
 * 一列膠囊放得下幾個就給幾個：常用對象是捷徑，折成兩三行會把日期擠出畫面。
 * 14px 的字，中日韓一個字 14px、其他約 8px；膠囊左右內距共 24px，間距 6px。
 */
export function fitOneLine(names: readonly string[], width: number): string[] {
  let left = width;
  return names.filter((name) => {
    let w = 24;
    for (const ch of name) w += (ch.codePointAt(0) ?? 0) > 0x2e80 ? 14 : 8;
    if (w > left) return false;
    left -= w + 6;
    return true;
  });
}

/** 今天往前數：記帳幾乎都是這兩天的事，點一下就好，不用開月曆 */
const DAYS = [
  { back: 0, label: '今天' },
  { back: 1, label: '昨天' },
] as const;

const daysAgo = (back: number) => {
  const d = new Date();
  return back === 0 ? localToday(d) : isoDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() - back));
};

/** 日期那一格：名稱旁邊是「今天／昨天」，右邊是完整日期與月曆。一定要有日期，所以月曆沒有「清除」 */
export function DateCell({ label = '日期', value, onChange, error }: {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  error?: ReactNode;
}) {
  const options = DAYS.map((d) => ({ value: daysAgo(d.back), label: d.label }));
  return (
    <Field
      label={label}
      error={error}
      className="mx-date"
      aside={
        // 名稱刻意不含「日期」：那是右邊輸入框的名字
        <Chips aria-label="快選" options={options} value={value} onChange={(v) => v && onChange(v)} />
      }
    >
      <TextInput type="date" mono required value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}
