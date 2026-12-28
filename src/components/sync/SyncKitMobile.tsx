import { createContext, useContext, useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Chips, cx, type ChipOption } from '../form';
import { sheetLabel } from '../../format';
import { Icon } from '../mx/icons';
import type { SyncStatusProps, SyncStepsProps } from './SyncKit';

/**
 * 同步類彈出在手機的版面零件（桌機與說明在 `SyncKit.tsx`，樣式在 `styles/mx/sheets-detail.css`）。
 *
 * 差異在手機不排成表格：一個項目一張卡，卡裡左格是這裡記的、右格是來源回報的，
 * 要不要套用由左上角的勾決定。哪些能勾、勾了會怎樣都由呼叫端決定，這裡不加任何預設。
 */

/* ---------- 來源 ---------- */

interface SourceChipsProps<T extends string> {
  label: string;
  options: readonly ChipOption<T>[];
  value: T;
  /** 正在寫入（套用、登入）：先別讓人換到別家 */
  blocked?: boolean;
  onChange: (value: T) => void;
}

/**
 * 同步來源。一選就會去查，所以跟一般單選差兩點：方向鍵只移動焦點，按 Enter 或空白鍵
 * 才真的切換；查詢中選著的那顆不停用 —— 停用會把焦點彈掉，鍵盤使用者得從頭 Tab 過來。
 */
export function SourceChips<T extends string>({ label, options, value, blocked = false, onChange }: SourceChipsProps<T>) {
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    const all = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'));
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    all[(at + step + all.length) % all.length]?.focus();
  };
  return (
    <div className="mx-sources" onKeyDownCapture={move}>
      <Chips<T>
        aria-label={label}
        options={options.map((o) => ({ ...o, disabled: o.disabled || (blocked && o.value !== value) }))}
        value={value}
        onChange={(next) => {
          if (next) onChange(next);
        }}
      />
    </div>
  );
}

/* ---------- 內容區的高度 ---------- */

/**
 * 內容變矮時面板慢慢收，不要一格之內掉下去（切換來源、查到「沒有差異」）。變高不用管：
 * 查詢中有骨架撐著。掛在 `.mx-sync` 上，桌機的視窗不受影響。
 */
export function useSoftShrink() {
  const ref = useRef<HTMLDivElement>(null);
  const was = useRef(0);
  useLayoutEffect(() => {
    const el = ref.current;
    const body = el?.closest<HTMLElement>('.modal--sheet .modal-body');
    if (!el || !body) return;
    // 量內容本身，不量 el：上一次的收合還在跑時 el 是撐開的。空的清單不佔高度，略過
    const last = Array.from(el.children).reverse().map((c) => c.getBoundingClientRect()).find((r) => r.height > 0);
    if (!last) return;
    const now = last.bottom - el.getBoundingClientRect().top;
    const from = was.current;
    was.current = Math.min(now, body.clientHeight);
    if (from - now < 24 || typeof el.animate !== 'function') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    el.animate([{ minHeight: `${from}px` }, { minHeight: `${now}px` }], { duration: 240, easing: 'cubic-bezier(.2, .8, .2, 1)' });
  });
  return ref;
}

/** 套用完正在重新比對：舊的清單先留著、調淡、不能點，新的到了再換，畫面不會整個塌掉 */
export const StaleWhile = ({ busy, children }: { busy: boolean; children: ReactNode }) => (
  <div className={cx('mx-stale', busy && 'is-busy')} inert={busy}>{children}</div>
);

/** 查詢中的骨架：幾張差異卡的輪廓 */
export const MobileDiffSkeleton = () => (
  <div className="mx-diffs mx-diff-sk" aria-hidden="true">
    {[0, 1, 2].map((i) => (
      <div key={i} className="mx-diff">
        <div className="mx-diff-top"><i className="b" /><i className="n" /></div>
        <div className="mx-diff-cmp"><i /><span /><i /></div>
      </div>
    ))}
  </div>
);

/* ---------- 步驟與狀態 ---------- */

/** 步驟：一步一段橫條，字全部寫出來（還有幾步、卡在哪一步） */
export function MobileSteps({ steps, current, error, busy }: SyncStepsProps) {
  return (
    <ol className="mx-steps" aria-label="同步步驟">
      {steps.map((label, i) => {
        const state = i < current ? 'done' : i === current ? (error ? 'err' : 'on') : 'todo';
        return (
          <li key={label} className={`is-${state}`} aria-current={i === current ? 'step' : undefined}>
            <span className="bar" aria-hidden="true">{busy && state === 'on' && <i />}</span>
            <span className="t">
              {state === 'done' && <Icon name="check" />}
              {label}
              {state === 'done' && <span className="visually-hidden">（完成）</span>}
              {state === 'err' && <span className="visually-hidden">（失敗）</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function MobileStatus({ kind, busy = false, warn = false, children, next, action }: SyncStatusProps) {
  const look = warn && kind !== 'err' ? 'warn' : kind;
  const ref = useRef<HTMLDivElement>(null);
  // 結果寫在最上面，按「套用」時人在清單中段：有結果就捲回來，不然只看到按鈕閃一下
  const settled = !busy && look !== 'info' ? children : null;
  useEffect(() => {
    if (!settled) return;
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    ref.current?.scrollIntoView?.({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
  }, [settled]);
  return (
    <div ref={ref} className={cx('mx-status', `is-${look}`)}>
      <span className="ic" aria-hidden="true">
        {busy ? <span className="spin" /> : <Icon name={look === 'ok' ? 'check' : look === 'info' ? 'info' : 'alert'} />}
      </span>
      <div className="tx" role={kind === 'err' ? 'alert' : 'status'}>
        <div className="msg">{children}</div>
        {next && <div className="next">{next}</div>}
      </div>
      {action && <div className="act">{action}</div>}
    </div>
  );
}

/* ---------- 差異卡 ---------- */

/**
 * 前後對照的股數：兩邊一定同一個單位。「1 張 → 1,200 股」要先在心裡換算才知道差多少，
 * 所以只有兩邊都是整張才寫「張」。`diff` 是接在下面的差額。
 */
export function comparedShares(local: number | null | undefined, remote: number | null | undefined) {
  const whole = [local, remote].every((n) => n == null || (n >= 1000 && Math.round(n) % 1000 === 0));
  const text = (n: number | null | undefined) => (n == null ? '—' : whole ? sheetLabel(n) : `${Math.round(n).toLocaleString('zh-TW')} 股`);
  const gap = local == null || remote == null ? 0 : Math.round(remote - local);
  return { local: text(local), remote: text(remote), diff: gap === 0 ? null : `差 ${gap > 0 ? '+' : '−'}${text(Math.abs(gap))}` };
}

/** 兩格的欄名（「這裡記的」「券商回報」）：由清單給，卡片不用各自傳 */
const Captions = createContext<{ local: string; remote: string }>({ local: '', remote: '' });

export const MobileDiffs = ({ local, remote, label, children }: { local: string; remote: string; label: string; children: ReactNode }) => (
  <Captions.Provider value={{ local, remote }}>
    <ul className="mx-diffs" aria-label={label}>{children}</ul>
  </Captions.Provider>
);

export interface MobileDiffProps {
  /** 勾選框；沒有東西可勾的列是空的 */
  check?: ReactNode;
  checked?: boolean;
  /** 勾了會刪資料：整張卡換成警示色，而且只有勾選框本身可以點 */
  removing?: boolean;
  /** 這一列會發生什麼（更新／新增／移除…） */
  tag?: ReactNode;
  /** 名稱與說明 */
  children: ReactNode;
  local: ReactNode;
  remote: ReactNode;
  localSub?: ReactNode;
  remoteSub?: ReactNode;
  /** 兩格下面的一行（差額、上次同步後的變動） */
  foot?: ReactNode;
  actions?: ReactNode;
}

export function MobileDiff({ check, checked, removing, tag, children, local, remote, localSub, remoteSub, foot, actions }: MobileDiffProps) {
  const cap = useContext(Captions);
  return (
    <li className={cx('mx-diff', Boolean(check) && !removing && 'can-tap', checked && 'is-on', removing && 'is-remove')}>
      <div className="mx-diff-top">
        {check}
        <div className="who">{children}</div>
        {tag}
      </div>
      <div className="mx-diff-cmp">
        <div>
          <span className="k">{cap.local}</span>
          <b>{local}</b>
          {localSub != null && <span className="s">{localSub}</span>}
        </div>
        <Icon name="arrow" />
        <div className="to">
          <span className="k">{cap.remote}</span>
          <b>{remote}</b>
          {remoteSub != null && <span className="s">{remoteSub}</span>}
        </div>
      </div>
      {foot && <div className="mx-diff-foot">{foot}</div>}
      {actions && <div className="mx-diff-acts">{actions}</div>}
    </li>
  );
}
