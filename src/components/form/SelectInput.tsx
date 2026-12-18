import {
  useCallback,
  useId,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type KeyboardEvent,
  type PointerEvent,
  type SyntheticEvent,
} from 'react';
import * as Popover from 'radix-ui/popover';
import { cx } from './cx';

/**
 * 下拉選單：原生 `<select>`（鍵盤、表單、既有的 onChange 與測試都不變）＋ 我們自己畫的
 * 清單，取代系統的下拉清單（Windows WebView2 的那個灰底清單沒辦法改樣式，
 * `appearance: base-select` 也不是每台都有）。
 *
 * 滑鼠按下、Enter／空白鍵／Alt+↓ 時攔下原生清單，改開這個；選了就用原生 setter 改值並
 * 送 `change` 事件 —— React 的 onChange 照常收到 `e.target.value`，呼叫端不用改。
 * 選項直接讀 `<select>` 裡的 `<option>`（呼叫端照舊寫 children）。
 */

interface Opt {
  value: string;
  label: string;
  disabled: boolean;
}

function readOptions(el: HTMLSelectElement | null): Opt[] {
  if (!el) return [];
  return Array.from(el.options).map((o) => ({ value: o.value, label: o.text, disabled: o.disabled }));
}

function setNativeValue(el: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

export type SelectInputProps = ComponentPropsWithRef<'select'> & {
  /** 外層（定位用）加的 class */
  wrapClassName?: string;
};

export default function SelectInput({
  className,
  wrapClassName,
  ref,
  disabled,
  onPointerDown,
  onKeyDown,
  ...rest
}: SelectInputProps) {
  const selRef = useRef<HTMLSelectElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  /**
   * 清單是 portal 到 body 的，在對話框（Radix Dialog）外面。對話框的捲動鎖
   * （react-remove-scroll）在 document 上攔 wheel／touchmove，凡是從對話框外面來的就
   * preventDefault —— 清單整個滾不動。清單自己把這兩個事件擋在 document 之前，
   * 背後的頁面還是鎖著（事件本來就只會捲清單）。
   */
  const bindList = useCallback((el: HTMLDivElement | null) => {
    const prev = listRef.current as (HTMLDivElement & { __unbindScroll?: () => void }) | null;
    prev?.__unbindScroll?.();
    listRef.current = el;
    if (!el) return;
    const stop = (e: Event) => e.stopPropagation();
    el.addEventListener('wheel', stop, { passive: true });
    el.addEventListener('touchmove', stop, { passive: true });
    (el as HTMLDivElement & { __unbindScroll?: () => void }).__unbindScroll = () => {
      el.removeEventListener('wheel', stop);
      el.removeEventListener('touchmove', stop);
    };
  }, []);
  const [open, setOpen] = useState(false);
  const [opts, setOpts] = useState<Opt[]>([]);
  const [active, setActive] = useState(0);
  /** 這張清單在選什麼（「幣別」「開始月份年份」）：照抄 select 自己的名稱 */
  const [name, setName] = useState('');
  /** 手指按在 select 上、還沒分出是點還是捲 */
  const tapping = useRef(false);
  const idBase = `fm-opt-${useId().replace(/:/g, '')}`;

  const openList = () => {
    const el = selRef.current;
    if (!el || disabled) return;
    const list = readOptions(el);
    setOpts(list);
    setName(el.getAttribute('aria-label') ?? el.labels?.[0]?.textContent?.trim() ?? '');
    setActive(Math.max(0, list.findIndex((o) => o.value === el.value)));
    setOpen(true);
  };

  const choose = (o: Opt) => {
    const el = selRef.current;
    setOpen(false);
    if (!el || o.disabled) return;
    if (el.value !== o.value) setNativeValue(el, o.value);
    el.focus();
  };

  const move = (dir: 1 | -1, from = active) => {
    if (opts.length === 0) return;
    let i = from;
    for (let n = 0; n < opts.length; n++) {
      i = (i + dir + opts.length) % opts.length;
      if (!opts[i]!.disabled) break;
    }
    setActive(i);
    listRef.current?.querySelector<HTMLElement>(`[data-i="${i}"]`)?.scrollIntoView?.({ block: 'nearest' });
  };

  const onSelectPointerDown = (e: PointerEvent<HTMLSelectElement>) => {
    onPointerDown?.(e);
    if (e.defaultPrevented || e.button !== 0 || disabled) return;
    // 手指按下去可能是要捲動表單：等它確定是「點」（touchend／click 才會來）再開。
    // 變成捲動時瀏覽器送 pointercancel，這一下就不算
    if (e.pointerType === 'touch') {
      tapping.current = true;
      return;
    }
    // 不讓系統清單打開；焦點照樣給 select（鍵盤使用者接著按方向鍵也能改）
    e.preventDefault();
    selRef.current?.focus();
    if (open) setOpen(false);
    else openList();
  };

  const onTap = (e: SyntheticEvent) => {
    if (!tapping.current) return;
    tapping.current = false;
    // 系統的選單是在這之後才打開的，一起擋掉
    e.preventDefault();
    selRef.current?.focus({ preventScroll: true });
    if (open) setOpen(false);
    else openList();
  };

  const onSelectKeyDown = (e: KeyboardEvent<HTMLSelectElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    if (e.key === 'Enter' || e.key === ' ' || (e.altKey && e.key === 'ArrowDown') || e.key === 'F4') {
      e.preventDefault();
      openList();
    }
  };

  const onListKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowDown') move(1);
    else if (e.key === 'ArrowUp') move(-1);
    else if (e.key === 'Home') move(1, -1);
    else if (e.key === 'End') move(-1, opts.length);
    else if (e.key === 'Enter' || e.key === ' ') {
      const o = opts[active];
      if (o) choose(o);
    } else if (e.key === 'Tab') {
      setOpen(false);
      return;
    } else return;
    e.preventDefault();
  };

  const current = selRef.current?.value;

  // 測試環境：原生 select 照舊（testing-library 的 selectOptions 會按下 select，不能被攔）
  if (import.meta.env.MODE === 'test') {
    return (
      <select
        {...rest}
        ref={ref}
        disabled={disabled}
        className={className}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
      />
    );
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Anchor asChild>
        <span className={cx('fm-selectbox', open && 'is-open', wrapClassName)}>
          <select
            {...rest}
            ref={(el) => {
              selRef.current = el;
              if (typeof ref === 'function') ref(el);
              else if (ref) ref.current = el;
            }}
            disabled={disabled}
            className={className}
            aria-haspopup="listbox"
            aria-expanded={open}
            onPointerDown={onSelectPointerDown}
            onPointerCancel={() => {
              tapping.current = false;
            }}
            onTouchEnd={onTap}
            onMouseDown={(e) => {
              if (tapping.current) e.preventDefault();
            }}
            onClick={onTap}
            onKeyDown={onSelectKeyDown}
          />
        </span>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          className="fm-menu"
          aria-label={name || undefined}
          align="start"
          sideOffset={6}
          collisionPadding={12}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            listRef.current?.focus();
            listRef.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView?.({ block: 'nearest' });
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            // 收合動畫結束才會呼叫：這段時間使用者可能已經點到別的欄位（例如選完幣別馬上點金額），
            // 那就別把焦點搶回選單；只有焦點還沒去別的地方（在清單裡或掉到 body）才還給 select
            const active = document.activeElement;
            if (!active || active === document.body || listRef.current?.contains(active)) selRef.current?.focus();
          }}
          style={{ minWidth: 'var(--radix-popover-trigger-width)' }}
        >
          <div
            ref={bindList}
            className="fm-menu-list"
            role="listbox"
            aria-label={name || undefined}
            tabIndex={-1}
            aria-activedescendant={opts.length ? `${idBase}-${active}` : undefined}
            onKeyDown={onListKeyDown}
          >
            {opts.map((o, i) => {
              const selected = o.value === current;
              return (
                <div
                  key={`${o.value}-${i}`}
                  id={`${idBase}-${i}`}
                  data-i={i}
                  role="option"
                  aria-selected={selected}
                  aria-disabled={o.disabled || undefined}
                  className={cx('fm-menu-opt', selected && 'is-selected', i === active && 'is-active')}
                  onPointerMove={() => !o.disabled && setActive(i)}
                  onClick={() => choose(o)}
                >
                  <span className="t">{o.label}</span>
                  {selected && (
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="m5 12.5 4.5 4.5L19 7.5" />
                    </svg>
                  )}
                </div>
              );
            })}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
