import { createContext, use, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useIsMobile } from '../../hooks/useMediaQuery';
import { cx } from '../form';
import { Icon, type IconName } from '../mx/icons';

/**
 * 設定頁的小零件。舊零件（`st-`）的基本樣式在 08-modals.css 的 `phase4:settings`；
 * 全頁設定（`stp-`，2026-12 改版）在 16-settings.css，把它們改成平鋪的髮絲線列。
 *
 * 全頁的版面：一個分類 → 幾組（`SettingGroup`：15px 組名＋髮絲線）→ 每組幾列
 * （`SettingRow`：左邊名稱＋一行說明，右邊控制項）。
 *
 * 手機（≤720px）同一個零件換成 `mx-set-*` 的 markup：組名在底色上、內容一塊白面板、
 * 列之間髮絲線。各分類的內容（ConnectionView、FeesView…）因此不用各寫一份手機版。
 */

/** 一組設定：組名（h3）＋ 一列一列 */
export function SettingGroup({ title, children }: { title?: string; children: ReactNode }) {
  const isMobile = useIsMobile();
  if (isMobile) {
    return (
      <div className="mx-set-group">
        {title && <h2>{title}</h2>}
        <div className="mx-panel mx-set-rows">{children}</div>
      </div>
    );
  }
  return (
    <div className="stp-group">
      {title && <h3 className="stp-group-title">{title}</h3>}
      <div className="stp-rows">{children}</div>
    </div>
  );
}

/**
 * 一列設定：左邊名稱＋說明，右邊控制項。名稱的 id 交給控制項當無障礙名稱
 * （色圓群組、segmented）；說明的 id 當 aria-describedby 用。
 */
export function SettingRow({
  label,
  desc,
  children,
}: {
  label: string;
  desc?: ReactNode;
  children: (labelId: string, descId: string | undefined) => ReactNode;
}) {
  const base = `stp-row-${useId().replace(/:/g, '')}`;
  const descId = desc ? `${base}-desc` : undefined;
  const isMobile = useIsMobile();
  if (isMobile) {
    return (
      <div className="mx-set-row">
        <div className="mx-set-tx">
          <span id={`${base}-label`} className="n">{label}</span>
          {desc && <span id={descId} className="s">{desc}</span>}
        </div>
        <div className="mx-set-ctrl">{children(`${base}-label`, descId)}</div>
      </div>
    );
  }
  return (
    <div className="stp-row">
      <div className="stp-row-text">
        <span id={`${base}-label`} className="stp-row-label">
          {label}
        </span>
        {desc && (
          <span id={descId} className="stp-row-desc">
            {desc}
          </span>
        )}
      </div>
      <div className="stp-row-ctrl">{children(`${base}-label`, descId)}</div>
    </div>
  );
}

/**
 * 一段：段名（h4）在上，內容在下。段名的 id 交給內容當無障礙名稱（色圓群組、
 * segmented、清單卡）—— 外層不再包一個 group／region，不然同一個名字會被念兩次。
 */
export function Section({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: (labelId: string) => ReactNode;
}) {
  const labelId = `st-sec-${useId().replace(/:/g, '')}`;
  const isMobile = useIsMobile();
  if (isMobile) {
    return (
      <div className={cx('mx-set-group', className)}>
        <h2 id={labelId}>{label}</h2>
        <div className="mx-panel mx-set-fields">{children(labelId)}</div>
      </div>
    );
  }
  return (
    <div className={cx('st-sec', className)}>
      <h4 id={labelId} className="st-sec-label">
        {label}
      </h4>
      {children(labelId)}
    </div>
  );
}

/** 清單（各類裡的狀態表、手機的分類清單）；全頁設定裡是平鋪的髮絲線列 */
export function List({ labelledBy, children }: { labelledBy?: string; children: ReactNode }) {
  const isMobile = useIsMobile();
  return (
    <div className={isMobile ? 'mx-panel mx-set-rows' : 'st-list'} role={labelledBy ? 'group' : undefined} aria-labelledby={labelledBy}>
      {children}
    </div>
  );
}

/**
 * 連線燈：跟第二欄底部同一組實心圓點，已登入綠、其他灰，沒有光暈。
 * 純裝飾，狀態文字在旁邊。
 */
export function ConnDot({ live }: { live: boolean }) {
  return <span className={cx('st-dot', live && 'is-live')} aria-hidden="true" />;
}

/** 清單卡的一列，只是顯示（「套件安裝狀態」「雲端位址」…） */
export function KvRow({ name, children, mono }: { name: string; children: ReactNode; mono?: boolean }) {
  const isMobile = useIsMobile();
  if (isMobile) {
    return (
      <div className="mx-set-kv">
        <span className="k">{name}</span>
        <span className={cx('v', mono && 'is-mono')}>{children}</span>
      </div>
    );
  }
  return (
    <div className="st-row st-row--kv">
      <span className="st-row-name is-muted">{name}</span>
      <span className={cx('st-row-kv', mono && 'is-mono')}>{children}</span>
    </div>
  );
}

/** 清單卡裡帶一個開關的列（開機時自動啟動） */
export function ControlRow({ name, children }: { name: string; children: ReactNode }) {
  const isMobile = useIsMobile();
  if (isMobile) {
    return (
      <div className="mx-set-row">
        <div className="mx-set-tx"><span className="n">{name}</span></div>
        <div className="mx-set-ctrl">{children}</div>
      </div>
    );
  }
  return (
    <div className="st-row st-row--control">
      <span className="st-row-name">{name}</span>
      <span className="st-row-end">{children}</span>
    </div>
  );
}

/** `wait`：還在跑的事（「連線中…」），等結果來換掉它，不會自己消失 */
export type Msg = { kind: 'ok' | 'err' | 'info'; text: string; wait?: boolean } | null;

/** 手機：操作結果要放進去的地方（底部操作列裡、按鈕上面）。沒有提供就畫在原地 */
export const NoticeSlot = createContext<HTMLElement | null>(null);

/** 成功訊息留多久：基本 4 秒，字多的多給一點時間讀 */
const shownFor = (text: string) => 4000 + text.length * 60;

/**
 * 操作結果（登入成功、間隔已改…）。錯誤用 alert 讀出來，其他用 status。
 *
 * 桌機：訊息固定在內容區最上面，但「登入」在固定的操作列上 —— 視窗矮一點時，券商連線
 * 那頁捲到底按下去，訊息會出現在捲動範圍上方看不到的地方（看起來像沒反應）。
 * 出現時把自己捲進畫面；已經看得到就不動（`block: 'nearest'`）。
 *
 * 手機：放進底部的操作列，不插進內容 —— 插在最上面會把手指正按著的開關推走。
 * 那裡一定看得到，所以也不捲；成功的幾秒後自己收掉，錯誤留著。
 *
 * `pinned`：不是操作結果，是固定寫在內容裡的說明。
 */
export function Notice({ msg, pinned = false }: { msg: NonNullable<Msg>; pinned?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  const slot = use(NoticeSlot);
  const [seen, setSeen] = useState<Msg>(null);
  useEffect(() => {
    if (!isMobile) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [msg.kind, msg.text, isMobile]);
  useEffect(() => {
    if (!isMobile || pinned || msg.kind === 'err' || msg.wait) return;
    const timer = setTimeout(() => setSeen(msg), shownFor(msg.text));
    return () => clearTimeout(timer);
  }, [msg, isMobile, pinned]);

  const role = msg.kind === 'err' ? 'alert' : 'status';
  if (!isMobile) {
    return (
      <div ref={ref} className={`notice ${msg.kind} st-notice`} role={role}>
        {msg.text}
      </div>
    );
  }
  if (seen === msg) return null;
  const body = <div className={`notice ${msg.kind}`} role={role}>{KIND_ICON[msg.kind]}<span>{msg.text}</span></div>;
  return slot && !pinned ? createPortal(body, slot) : body;
}

/** 手機的訊息前面都有一個實心圓記號：深色模式底色很淡，只靠顏色分不出是錯誤還是提醒 */
const KIND_ICON = {
  ok: <i className="mx-set-sign is-ok" aria-hidden="true"><Icon name="check" /></i>,
  err: <i className="mx-set-sign is-err" aria-hidden="true"><Icon name="alert" /></i>,
  warn: <i className="mx-set-sign is-warn" aria-hidden="true"><Icon name="alert" /></i>,
  info: null,
} as const;

/** 固定寫在內容裡的警告（缺套件、最近一次錯誤…） */
export function Callout({ kind, role, children }: { kind: 'err' | 'warn'; role?: 'alert'; children: ReactNode }) {
  const isMobile = useIsMobile();
  if (!isMobile) return <div className={`notice ${kind} st-notice`} role={role}>{children}</div>;
  return <div className={`notice ${kind}`} role={role}>{KIND_ICON[kind]}<div>{children}</div></div>;
}

/** 一次讀取的進度。「還在讀」跟「讀不到」要分開講，不能都停在「讀取中…」 */
export type ReadState = 'loading' | 'ok' | 'error';

/** 重試：讀的期間字換掉、擋重複點擊，但不停用（停用會把焦點丟掉） */
export function RetryButton({ onRetry, className = 'mx-link' }: { onRetry: () => Promise<unknown>; className?: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={className}
      aria-disabled={busy || undefined}
      onClick={() => {
        if (busy) return;
        setBusy(true);
        void onRetry().finally(() => setBusy(false));
      }}
    >
      {busy ? '讀取中…' : '重試'}
    </button>
  );
}

/** 手機：後端的狀態讀不到，這一頁（有的話）顯示的是上次的。一直留到讀到為止 */
export const ReadFail = ({ text, onRetry }: { text: string; onRetry: () => Promise<unknown> }) => (
  <div className="notice warn mx-set-fail" role="alert">
    {KIND_ICON.warn}
    <span><b>讀不到最新狀態</b>{text}</span>
    <RetryButton onRetry={onRetry} />
  </div>
);

/** 狀態卡的語氣：ok 綠、warn 琥珀、err 紅、off 灰 */
export type StatusTone = 'ok' | 'warn' | 'err' | 'off';

/** 手機：圖示角上的小記號。狀態不能只靠顏色分，形狀也不同 */
const TONE_ICON: Record<StatusTone, IconName> = { ok: 'check', warn: 'alert', err: 'close', off: 'minus' };

export const ToneMark = ({ tone }: { tone: StatusTone }) => (
  <i className={`mx-set-mark is-${tone}`} aria-hidden="true"><Icon name={TONE_ICON[tone]} /></i>
);

/**
 * 連線類設定（券商、集保、幣安、雲端）最上面的狀態卡：圖示＋名稱＋狀態膠囊＋一行補充，
 * 右邊放這一頁最重要的動作。操作結果由頁面上方的 Notice（role=status）唸，膠囊不重複。
 */
export function StatusCard({
  icon,
  title,
  status,
  tone,
  sub,
  children,
}: {
  icon: ReactNode;
  title: string;
  status: string;
  /** null = 還在讀，先不放記號（只有手機會遇到） */
  tone: StatusTone | null;
  sub?: ReactNode;
  children?: ReactNode;
}) {
  const isMobile = useIsMobile();
  // 手機：頁首已經是這一項的名字，這裡只回答「連上了沒」
  if (isMobile) {
    return (
      <div className="mx-set-hero">
        <span className="ic">{icon}{tone && <ToneMark tone={tone} />}</span>
        <span className="t">{status}</span>
        {sub && <span className="s">{sub}</span>}
        {children && <div className="acts">{children}</div>}
      </div>
    );
  }
  return (
    <div className={cx('stp-status', `is-${tone ?? 'off'}`)}>
      <span className="stp-status-ico">{icon}</span>
      <div className="stp-status-text">
        <span className="stp-status-title">
          {title}
          <span className={cx('stp-pill', `is-${tone ?? 'off'}`)}>
            <i aria-hidden="true" />
            {status}
          </span>
        </span>
        {sub && <span className="stp-status-sub">{sub}</span>}
      </div>
      {children && <div className="stp-status-actions">{children}</div>}
    </div>
  );
}

/** 還沒啟用的功能：圖示＋一句話＋怎麼開（雲端同步） */
export function EmptyState({ icon, title, lead, children }: {
  icon: ReactNode;
  title: string;
  /** 手機：標題與做法之間的一段（這個功能是什麼） */
  lead?: ReactNode;
  children: ReactNode;
}) {
  const isMobile = useIsMobile();
  if (isMobile) {
    return (
      <>
        <div className="mx-set-hero">
          <span className="ic">{icon}<ToneMark tone="off" /></span>
          <span className="t">{title}</span>
        </div>
        {lead}
        <div className="mx-panel mx-set-guide">{children}</div>
      </>
    );
  }
  return (
    <div className="stp-empty">
      <span className="stp-empty-ico">{icon}</span>
      <b className="stp-empty-title">{title}</b>
      <div className="stp-empty-body">{children}</div>
    </div>
  );
}
