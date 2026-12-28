import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { tweenFade } from '../../motion';
import { useIsMobile } from '../../hooks/useMediaQuery';
import { Disclosure } from '../form';
import { Fold } from '../detail/MobileKit';
import { MobileDiff, MobileDiffs, MobileStatus, MobileSteps } from './SyncKitMobile';

/**
 * 同步類彈窗（券商庫存、銀行餘額、幣安、集保對帳）共用的版面零件。樣式在
 * `19-modals-sync.css`，class 一律 `sy-` 開頭。
 *
 * 四個同步視窗是同一個形狀：選來源 → （登入）→ 看差異、勾選 → 套用。以前每一步
 * 都只靠一塊藍色提示塊講，查詢中、要密碼、部分失敗、套用完看起來都一樣。這裡把
 * 它拆成三件事：
 * - `SyncSteps`：現在在第幾步（一眼看出還要做什麼）
 * - `SyncStatus`：這一步的結果一句話＋下一步要做什麼（唯一的 status／alert 區）
 * - `DiffGroup`：差異依「套用會做什麼」分組，一致的收起來
 *
 * 手機的樣子在 `SyncKitMobile.tsx`，這裡依寬度挑一邊，呼叫端只寫一次。
 */

/* ---------- 步驟列 ---------- */

export interface SyncStepsProps {
  steps: readonly string[];
  /** 目前在第幾步（0 起算）；等於 steps.length = 全部完成 */
  current: number;
  /** 目前這一步失敗（查詢錯誤、登入失敗） */
  error?: boolean;
  /**
   * 正在跑（查詢、登入、套用中）：目前這一步下面多一條細的不定進度條。
   * 出錯（error）或全部完成時不畫。
   */
  busy?: boolean;
}

export function SyncSteps({ steps, current, error = false, busy = false }: SyncStepsProps) {
  if (useIsMobile()) return <MobileSteps steps={steps} current={current} error={error} busy={busy} />;
  return (
    <ol className="sy-steps" aria-label="同步步驟">
      {steps.map((label, i) => {
        const state = i < current ? 'done' : i === current ? (error ? 'err' : 'on') : 'todo';
        return (
          <li key={label} className={`sy-step is-${state}`} aria-current={i === current ? 'step' : undefined}>
            <span className="sy-step-dot" aria-hidden="true">
              {state === 'done' ? (
                <svg viewBox="0 0 24 24">
                  <path d="m6 12.5 4 4 8-9" />
                </svg>
              ) : state === 'err' ? (
                '!'
              ) : (
                i + 1
              )}
            </span>
            <span className="sy-step-label">
              {label}
              {state === 'done' && <span className="visually-hidden">（完成）</span>}
              {state === 'err' && <span className="visually-hidden">（失敗）</span>}
            </span>
            <AnimatePresence initial={false}>
              {busy && state === 'on' && <StepBusy key="busy" />}
            </AnimatePresence>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * 不定進度條：一小段亮條從左跑到右（1.3s、ease-in-out、無限，純 CSS 動畫、走合成層），
 * 外框掛上／收掉時淡入淡出。減少動態效果時 CSS 改成整條緩慢呼吸，不左右跑
 * （`24-fx-progress.css`）。只是視覺提示：進行中的文字由 SyncStatus 的 role=status 報讀。
 */
function StepBusy() {
  return (
    <motion.span
      className="sy-step-busy"
      aria-hidden="true"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={tweenFade}
    >
      <i />
    </motion.span>
  );
}

/* ---------- 狀態列 ---------- */

export interface SyncStatusProps {
  kind: 'ok' | 'err' | 'info';
  /** 查詢／套用進行中：圖示換成轉圈 */
  busy?: boolean;
  /**
   * 只換外觀、不換語意：部分失敗（「已同步，但重新讀取差異失敗」）要看得出來不對勁，
   * 但它是結果回報而不是阻擋操作的錯誤，仍然是 role=status
   */
  warn?: boolean;
  /** 一句話的結果（role=status，錯誤時 role=alert） */
  children: ReactNode;
  /** 下一步要做什麼（小一號的第二行） */
  next?: ReactNode;
  /** 右側的動作（重新查詢）。放在 live region 外面：按鈕不該被報讀成狀態的一部分 */
  action?: ReactNode;
}

export function SyncStatus(props: SyncStatusProps) {
  const { kind, busy = false, warn = false, children, next, action } = props;
  if (useIsMobile()) return <MobileStatus {...props} />;
  return (
    <div className={`sy-status is-${warn && kind !== 'err' ? 'warn' : kind}${busy ? ' is-busy' : ''}`}>
      <span className="sy-status-icon" aria-hidden="true">
        {busy ? (
          <span className="sy-spin" />
        ) : (
          <svg viewBox="0 0 24 24">
            {kind === 'ok' ? (
              <path d="m6 12.5 4 4 8-9" />
            ) : kind === 'err' || warn ? (
              <path d="M12 7.5v5.5M12 16.5v.01" />
            ) : (
              <path d="M12 11v5.5M12 7.5v.01" />
            )}
          </svg>
        )}
      </span>
      <div className="sy-status-text" role={kind === 'err' ? 'alert' : 'status'}>
        <div className="sy-status-msg">{children}</div>
        {next && <div className="sy-status-next">{next}</div>}
      </div>
      {action && <div className="sy-status-action">{action}</div>}
    </div>
  );
}

/* ---------- 提醒（需要注意，但不是這一步的結果） ---------- */

export function SyncNote({
  tone = 'info',
  children,
  role,
}: {
  tone?: 'info' | 'warn' | 'err';
  children: ReactNode;
  role?: 'alert' | 'status';
}) {
  return (
    <div className={`${useIsMobile() ? 'mx-note' : 'sy-note'} is-${tone}`} role={role}>
      {children}
    </div>
  );
}

/* ---------- 差異分組 ---------- */

export interface DiffGroupProps {
  title: string;
  /** 標題右邊的筆數；省略 = 不顯示（只有一則說明的組） */
  count?: number;
  /** 這一組套用時會發生什麼（一行） */
  note?: ReactNode;
  /** `warn`：會刪資料或需要先處理的組 */
  tone?: 'warn';
  /** 收起來（一致的那組）：只有標題列，點開才看得到 */
  folded?: boolean;
  children: ReactNode;
}

export function DiffGroup({ title, count, note, tone, folded = false, children }: DiffGroupProps) {
  const mobile = useIsMobile();
  if (folded) {
    if (mobile) {
      return <Fold className="mx-diff-fold" label={<>{title}{count != null && <> <span className="mx-count">{count}</span></>}</>}>{children}</Fold>;
    }
    // 數量放在標題裡、展開收起都在：放 summary 的話只在收起時出現，一展開整列重排，箭頭會跟著動
    return (
      <Disclosure
        className="sy-group sy-group--folded"
        label={
          <>
            {title}
            {count != null && <span className="sy-group-count num">{count}</span>}
          </>
        }
      >
        {children}
      </Disclosure>
    );
  }
  if (mobile) {
    return (
      <section className={`mx-diff-group${tone ? ` is-${tone}` : ''}`} aria-label={title}>
        <header>
          <h4>{title}</h4>
          {count != null && <span className="mx-count">{count}</span>}
        </header>
        {note && <p>{note}</p>}
        {children}
      </section>
    );
  }
  return (
    <section className={`sy-group${tone ? ` is-${tone}` : ''}`} aria-label={title}>
      <header className="sy-group-head">
        <h4>{title}</h4>
        {count != null && <span className="sy-group-count num">{count}</span>}
      </header>
      {note && <p className="sy-group-note">{note}</p>}
      {children}
    </section>
  );
}

/* ---------- 差異表 ---------- */

export interface DiffTableProps {
  /** 第一欄是勾選框 */
  check?: boolean;
  item: string;
  local: string;
  remote: string;
  /** 一列一個 `DiffRow` */
  children: ReactNode;
}

/** 桌機是表格；手機是一疊卡片，兩個數字的欄名寫在每張卡裡 */
export function DiffTable({ check = true, item, local, remote, children }: DiffTableProps) {
  if (useIsMobile()) return <MobileDiffs local={local} remote={remote} label={item}>{children}</MobileDiffs>;
  return (
    <table className="sy-diff">
      <thead>
        <tr>
          {check && (
            <th className="sy-check">
              <span className="visually-hidden">勾選</span>
            </th>
          )}
          <th>{item}</th>
          <th className="r">{local}</th>
          <th className="r">{remote}</th>
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

export interface DiffRowProps {
  /** 勾選框；`undefined` = 這張表沒有勾選欄，`null` = 有欄位但這一列不能勾 */
  check?: ReactNode;
  checked?: boolean;
  /** 這個勾是「移除」，不是「套用」 */
  removing?: boolean;
  /** 手機卡片右上角的字：這一列會發生什麼（桌機由分組標題與小字講） */
  tag?: ReactNode;
  /** 名稱與下面的說明 */
  children: ReactNode;
  local: ReactNode;
  remote: ReactNode;
  /** 數字下面的小字（均價） */
  localSub?: ReactNode;
  remoteSub?: ReactNode;
  /** 接在第一個數字格最下面（上次同步後的變動） */
  extra?: ReactNode;
  /** 這一列自己的操作（綁到哪一列、解除綁定、新幣種的成本）：桌機接在說明下面，手機在卡片最下面一排 */
  actions?: ReactNode;
}

/** 差異的一列：桌機是 `<tr>`，手機是一張卡 */
export function DiffRow({ check, checked = false, removing = false, tag, children, local, remote, localSub, remoteSub, extra, actions }: DiffRowProps) {
  if (useIsMobile()) {
    return (
      <MobileDiff
        check={check} checked={checked} removing={removing} tag={tag}
        local={local} remote={remote} localSub={localSub} remoteSub={remoteSub} foot={extra} actions={actions}
      >
        {children}
      </MobileDiff>
    );
  }
  return (
    <tr className={removing && checked ? 'is-removing' : undefined}>
      {check !== undefined && <td className="sy-check">{check}</td>}
      <td>
        {children}
        {actions}
      </td>
      <td className="r num">
        {local}
        {localSub != null && <div className="sy-sub">{localSub}</div>}
        {extra}
      </td>
      <td className="r num sy-cmp-new">
        {remote}
        {remoteSub != null && <div className="sy-sub">{remoteSub}</div>}
      </td>
    </tr>
  );
}

/**
 * 「一致」那組：兩邊數字一樣，沒有東西要比，就不排成表格。一塊淡底清單，
 * 左邊名稱、右邊數值（股票是數量＋下面一行均價，現金是餘額）。
 */
export function SameList({
  label,
  rows,
}: {
  /** 清單的無障礙名稱 */
  label: string;
  rows: readonly { key: string; name: ReactNode; value: ReactNode; sub?: ReactNode }[];
}) {
  return (
    <ul className={useIsMobile() ? 'mx-same' : 'sy-same'} aria-label={label}>
      {rows.map((r) => (
        <li key={r.key}>
          <div className="sy-same-name">{r.name}</div>
          <div className="sy-same-val">
            <span className="sy-same-main">{r.value}</span>
            {r.sub != null && <span className="sy-same-sub">{r.sub}</span>}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** 套用前的變更摘要（操作列左側）：「將新增 1 · 更新 2 · 移除 1」，0 的不列；什麼都沒勾就不顯示（套用鈕已寫 0 個項目） */
export function ChangeSummary({ parts }: { parts: readonly [label: string, n: number][] }) {
  const shown = parts.filter(([, n]) => n > 0).map(([label, n]) => `${label} ${n}`);
  if (!shown.length) return null;
  return <span className="sy-foot-change">將{shown.join(' · ')}</span>;
}
