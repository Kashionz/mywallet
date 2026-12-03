import { useMemo, useRef, useState, type ComponentPropsWithRef, type KeyboardEvent } from 'react';
import * as Popover from 'radix-ui/popover';
import { cx } from './cx';

/**
 * 日期欄位：原生 `<input type="date">`（鍵盤直接打、表單語意、既有的 onChange
 * 都不變）＋ 我們自己畫的月曆彈出層，取代系統的月曆（系統的那個沒辦法改樣式）。
 *
 * 選日期時用原生的 value setter 改輸入框的值並送出 `input` 事件 —— React 的
 * onChange 照常收到 `e.target.value`（YYYY-MM-DD），呼叫端完全不用改。
 */

const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function parse(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

const sameDay = (a: Date | null, b: Date | null) =>
  Boolean(a && b) && a!.getFullYear() === b!.getFullYear() && a!.getMonth() === b!.getMonth() && a!.getDate() === b!.getDate();

const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const addMonths = (d: Date, n: number) => {
  const t = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
  return new Date(t.getFullYear(), t.getMonth(), Math.min(d.getDate(), last));
};

/** 這個月的 6 週（從週日開始），永遠 42 格，月曆高度不跳 */
function monthGrid(month: Date): Date[] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = addDays(first, -first.getDay());
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

/** 用原生 setter 改值並送 input 事件：React 的受控 onChange 才會收到 */
function setNativeValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

export type DateInputProps = Omit<ComponentPropsWithRef<'input'>, 'type'>;

export default function DateInput({ className, value, min, max, disabled, readOnly, required, ref, ...rest }: DateInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(false);
  const selected = parse(value);
  const today = useMemo(() => new Date(), []);
  const minD = parse(min);
  const maxD = parse(max);
  const [month, setMonth] = useState<Date>(() => selected ?? today);
  const [focus, setFocus] = useState<Date>(() => selected ?? today);
  const gridRef = useRef<HTMLDivElement | null>(null);

  const outOfRange = (d: Date) => Boolean((minD && d < minD) || (maxD && d > maxD));

  const openAt = (next: boolean) => {
    if (next) {
      const base = parse(inputRef.current?.value) ?? today;
      setMonth(base);
      setFocus(base);
    }
    setOpen(next);
  };

  const pick = (d: Date | null) => {
    const el = inputRef.current;
    if (!el) return;
    setNativeValue(el, d ? iso(d) : '');
    setOpen(false);
    el.focus();
  };

  const moveFocus = (d: Date) => {
    setFocus(d);
    if (d.getMonth() !== month.getMonth() || d.getFullYear() !== month.getFullYear()) setMonth(d);
    // 下一格再找按鈕（換月之後格子重畫）
    requestAnimationFrame(() => {
      gridRef.current?.querySelector<HTMLButtonElement>(`[data-day="${iso(d)}"]`)?.focus();
    });
  };

  const onGridKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, () => Date> = {
      ArrowLeft: () => addDays(focus, -1),
      ArrowRight: () => addDays(focus, 1),
      ArrowUp: () => addDays(focus, -7),
      ArrowDown: () => addDays(focus, 7),
      PageUp: () => addMonths(focus, -1),
      PageDown: () => addMonths(focus, 1),
      Home: () => addDays(focus, -focus.getDay()),
      End: () => addDays(focus, 6 - focus.getDay()),
    };
    const go = moves[e.key];
    if (!go) return;
    e.preventDefault();
    moveFocus(go());
  };

  const days = monthGrid(month);
  const title = `${month.getFullYear()} 年 ${month.getMonth() + 1} 月`;
  const locked = disabled || readOnly;

  return (
    <Popover.Root open={open} onOpenChange={openAt}>
      <Popover.Anchor asChild>
        <div className={cx('fm-date', open && 'is-open')}>
          <input
            {...rest}
            ref={(el) => {
              inputRef.current = el;
              if (typeof ref === 'function') ref(el);
              else if (ref) ref.current = el;
            }}
            type="date"
            value={value}
            min={min}
            max={max}
            disabled={disabled}
            readOnly={readOnly}
            required={required}
            className={cx('fm-input', 'fm-date-input', className)}
          />
          {!locked && (
            <Popover.Trigger asChild>
              <button type="button" className="fm-date-btn" aria-label="開啟月曆" title="開啟月曆">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="3.5" y="5" width="17" height="15.5" rx="3" />
                  <path d="M3.5 10h17M8 3v4M16 3v4" />
                </svg>
              </button>
            </Popover.Trigger>
          )}
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          className="fm-cal"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          aria-label="選擇日期"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            gridRef.current?.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus();
          }}
        >
          <div className="fm-cal-head">
            <span className="fm-cal-title" aria-live="polite">
              {title}
            </span>
            <button type="button" className="fm-cal-nav" aria-label="上個月" onClick={() => setMonth(addMonths(month, -1))}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m15 6-6 6 6 6" />
              </svg>
            </button>
            <button type="button" className="fm-cal-nav" aria-label="下個月" onClick={() => setMonth(addMonths(month, 1))}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m9 6 6 6-6 6" />
              </svg>
            </button>
          </div>

          <div className="fm-cal-week" aria-hidden="true">
            {WEEK.map((w) => (
              <span key={w}>{w}</span>
            ))}
          </div>

          <div className="fm-cal-grid" role="group" aria-label={title} ref={gridRef} onKeyDown={onGridKey}>
            {days.map((d) => {
              const inMonth = d.getMonth() === month.getMonth();
              const isSel = sameDay(d, selected);
              const isToday = sameDay(d, today);
              const isFocus = sameDay(d, focus) && inMonth;
              const off = outOfRange(d);
              return (
                <button
                  key={iso(d)}
                  type="button"
                  data-day={iso(d)}
                  tabIndex={isFocus ? 0 : -1}
                  disabled={off}
                  aria-pressed={isSel}
                  aria-current={isToday ? 'date' : undefined}
                  aria-label={`${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`}
                  className={cx(
                    'fm-cal-day',
                    !inMonth && 'is-outside',
                    isSel && 'is-selected',
                    isToday && 'is-today',
                  )}
                  onClick={() => pick(d)}
                  onFocus={() => setFocus(d)}
                >
                  {d.getDate()}
                </button>
              );
            })}
          </div>

          <div className="fm-cal-foot">
            {!required ? (
              <button type="button" className="fm-cal-link" onClick={() => pick(null)}>
                清除
              </button>
            ) : (
              <span />
            )}
            <button type="button" className="btn primary fm-cal-today" disabled={outOfRange(today)} onClick={() => pick(today)}>
              今天
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
