import type { ReactNode } from 'react';

/**
 * 只讀明細彈窗（個股明細、交易明細、股息明細、交易統計、賣出試算）共用的版面。
 * 樣式在 `19-modals-sync.css`，class 是 `sy-hero`／`sy-figs`／`sy-sec`／`sy-rows`。
 *
 * 規則（docs/redesign-2026-12.md 彈窗第 4 條）：上面一列關鍵數字（同 PageSummary 的
 * 節奏：一個主數字＋幾個次要數字），下面是分組的髮絲線列表，不要卡片套卡片。
 */

/** 主數字：28px，下面接一行說明（損益、狀態）。`className` 留給舊的 e2e 掛鉤（`sd-num`） */
export function DetailHero({
  value,
  label,
  side,
  className,
}: {
  value: ReactNode;
  /** 主數字上方的小標（「市值」「實收」） */
  label?: ReactNode;
  /** 主數字右側或下方的補充（損益、買賣標籤） */
  side?: ReactNode;
  className?: string;
}) {
  return (
    <div className={['sy-hero', className].filter(Boolean).join(' ')}>
      {label && <span className="sy-hero-label">{label}</span>}
      <span className="mv num">{value}</span>
      {side && <span className="side">{side}</span>}
    </div>
  );
}

export interface Figure {
  key: string;
  label: ReactNode;
  value: ReactNode;
  /** 漲跌色（損益類才傳） */
  tone?: string;
}

/** 次要數字列：標籤在上、數字在下，橫排；手機兩欄 */
export function DetailFigs({ figs, className }: { figs: readonly Figure[]; className?: string }) {
  return (
    <dl className={['sy-figs', className].filter(Boolean).join(' ')}>
      {figs.map((f) => (
        <div key={f.key}>
          <dt>{f.label}</dt>
          <dd className={['num', f.tone].filter(Boolean).join(' ')}>{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** 一組：15px 標題＋髮絲線，下面放 `DetailRows` 或表格 */
export function DetailSection({
  title,
  aside,
  label,
  className,
  children,
}: {
  title: ReactNode;
  /** 標題右邊的小字或小動作 */
  aside?: ReactNode;
  /** region 的無障礙名稱（標題不是純文字時） */
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={['sy-sec', className].filter(Boolean).join(' ')} aria-label={label}>
      <header className="sy-sec-head">
        <h4>{title}</h4>
        {aside && <span className="sy-sec-aside">{aside}</span>}
      </header>
      {children}
    </section>
  );
}

export interface Row {
  key: string;
  label: ReactNode;
  value: ReactNode;
  /** 值是文字（帳戶名、備註）：內文字體、可換行 */
  text?: boolean;
  /** 漲跌色 */
  tone?: string;
  /** 加粗的總結列（實收淨額） */
  strong?: boolean;
  title?: string;
}

/** 左標籤、右值的髮絲線列表 */
export function DetailRows({ rows, className }: { rows: readonly Row[]; className?: string }) {
  return (
    <dl className={['sy-rows', className].filter(Boolean).join(' ')}>
      {rows.map((r) => (
        <div key={r.key} className={[r.strong ? 'strong' : null, r.text ? 'is-text' : null].filter(Boolean).join(' ') || undefined}>
          <dt title={r.title}>{r.label}</dt>
          <dd className={[r.text ? 'txt' : 'num', r.tone].filter(Boolean).join(' ')}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}
