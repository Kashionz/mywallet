import { useEffect, useId, useRef, type ReactNode } from 'react';
import { cx } from '../form';

/**
 * 設定頁的小零件。舊零件（`st-`）的基本樣式在 08-modals.css 的 `phase4:settings`；
 * 全頁設定（`stp-`，2026-12 改版）在 16-settings.css，把它們改成平鋪的髮絲線列。
 *
 * 全頁的版面：一個分類 → 幾組（`SettingGroup`：15px 組名＋髮絲線）→ 每組幾列
 * （`SettingRow`：左邊名稱＋一行說明，右邊控制項）。
 */

/** 一組設定：組名（h3）＋ 一列一列 */
export function SettingGroup({ title, children }: { title?: string; children: ReactNode }) {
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
  return (
    <div className="st-list" role={labelledBy ? 'group' : undefined} aria-labelledby={labelledBy}>
      {children}
    </div>
  );
}

export type Dot = 'live' | 'off';

/**
 * 清單卡的一列，可以按（鑽進另一頁）。
 *
 * 右邊是狀態字（11.5px ink-3）或數值（12.5px 等寬），最右一個 › 表示「點了會進去」
 * —— 設計稿這幾列沒有箭頭，但它們現在是按鈕，不畫的話看不出能按。
 */
export function DrillRow({
  rowKey,
  name,
  dot,
  status,
  statusTone,
  value,
  muted,
  onClick,
}: {
  /** 返回主畫面時焦點要回到哪一列 */
  rowKey: string;
  name: string;
  /** 行情來源的燈號；省略 = 沒有燈（更新間隔、雲端同步） */
  dot?: Dot;
  /** 右邊的狀態字；null = 還在讀 */
  status?: string | null;
  statusTone?: 'err' | 'warn';
  /** 右邊的數值（更新間隔），等寬字 */
  value?: string;
  /** 名稱用次要字色（設計稿的「更新間隔」） */
  muted?: boolean;
  onClick: () => void;
}) {
  const statusText = status === null ? '讀取中…' : status;
  return (
    <button
      type="button"
      className="st-row st-row--drill"
      data-st-row={rowKey}
      // 名稱與狀態之間補一個停頓（直接串起來會念成「永豐金 Shioaji已登入」）
      aria-label={[name, statusText, value].filter(Boolean).join('，')}
      onClick={onClick}
    >
      {dot && <ConnDot live={dot === 'live'} />}
      <span className={cx('st-row-name', muted && 'is-muted')}>{name}</span>
      {statusText ? (
        <span className={cx('st-row-status', statusTone && `is-${statusTone}`)}>{statusText}</span>
      ) : null}
      {value ? <span className="st-row-value">{value}</span> : null}
      <Chevron />
    </button>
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
  return (
    <div className="st-row st-row--kv">
      <span className="st-row-name is-muted">{name}</span>
      <span className={cx('st-row-kv', mono && 'is-mono')}>{children}</span>
    </div>
  );
}

/** 清單卡裡帶一個開關的列（開機時自動啟動） */
export function ControlRow({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="st-row st-row--control">
      <span className="st-row-name">{name}</span>
      <span className="st-row-end">{children}</span>
    </div>
  );
}

export function Chevron() {
  return (
    <svg className="st-chev" viewBox="0 0 24 24" aria-hidden="true">
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

export type Msg = { kind: 'ok' | 'err' | 'info'; text: string } | null;

/**
 * 操作結果（登入成功、間隔已改…）。錯誤用 alert 讀出來，其他用 status。
 *
 * 訊息固定在內容區最上面，但「登入」在固定的操作列上 —— 視窗矮一點時，券商連線
 * 那頁捲到底按下去，訊息會出現在捲動範圍上方看不到的地方（看起來像沒反應）。
 * 出現時把自己捲進畫面；已經看得到就不動（`block: 'nearest'`）。
 */
export function Notice({ msg }: { msg: NonNullable<Msg> }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [msg.kind, msg.text]);
  return (
    <div ref={ref} className={`notice ${msg.kind} st-notice`} role={msg.kind === 'err' ? 'alert' : 'status'}>
      {msg.text}
    </div>
  );
}

/** 狀態卡的語氣：ok 綠、warn 琥珀、err 紅、off 灰 */
export type StatusTone = 'ok' | 'warn' | 'err' | 'off';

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
  tone: StatusTone;
  sub?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={cx('stp-status', `is-${tone}`)}>
      <span className="stp-status-ico">{icon}</span>
      <div className="stp-status-text">
        <span className="stp-status-title">
          {title}
          <span className={cx('stp-pill', `is-${tone}`)}>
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
export function EmptyState({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="stp-empty">
      <span className="stp-empty-ico">{icon}</span>
      <b className="stp-empty-title">{title}</b>
      <div className="stp-empty-body">{children}</div>
    </div>
  );
}
