import type { CSSProperties, ReactNode } from 'react';

/**
 * 骨架載入（UI Stacks skeleton）：資料還沒回來時，先畫出內容的形狀，一道淡淡的光由左往右掃過。
 *
 * - 掃光是純 CSS（`25-fx-overview.css` 的 `@keyframes sk-sweep`）：1.5 秒 ease-in-out 掃過去、
 *   停 0.3 秒再掃。不用 motion —— 幾十塊同時掃，CSS 動畫交給合成器，不佔 JS。
 * - `delay` 讓相鄰幾塊錯開一點點，看起來是一道光掃過整片，而不是每塊一起閃。
 * - 「減少動態效果」：不掃，只留灰底。
 * - 外層 `SkeletonGroup` 是 `role="status" aria-busy="true"`，螢幕閱讀器只聽到一句
 *   「載入中…」（看不見的文字），灰塊本身 aria-hidden。
 *
 * 只取代「讀取中…」那一行字；錯誤、空的狀態照舊用文字講清楚。
 */

export type SkeletonShape = 'line' | 'block' | 'circle';

interface SkeletonProps {
  shape?: SkeletonShape;
  /** CSS 寬度；數字是 px */
  width?: number | string;
  /** CSS 高度；數字是 px。line 預設一行字高、circle 預設跟寬一樣 */
  height?: number | string;
  /** 掃光延後幾秒（錯開用） */
  delay?: number;
  className?: string;
}

const px = (v: number | string | undefined): string | undefined => (typeof v === 'number' ? `${v}px` : v);

export function Skeleton({ shape = 'line', width, height, delay = 0, className }: SkeletonProps) {
  const style: CSSProperties & { '--sk-delay'?: string } = {
    width: px(width),
    height: px(height ?? (shape === 'circle' ? width : undefined)),
  };
  if (delay) style['--sk-delay'] = `${delay}s`;
  return <span className={`sk sk-${shape}${className ? ` ${className}` : ''}`} style={style} aria-hidden="true" />;
}

interface GroupProps {
  /** 螢幕閱讀器聽到的那一句（看不見）。預設「載入中…」 */
  label?: string;
  /**
   * false：外層不當 status、整片 aria-hidden，那一句由呼叫端自己放。表格裡要這樣用 ——
   * 格子的名稱是由內容算的，裡面包一層 role="status" 會讓那句「讀取中…」算不進格子的名稱。
   */
  announce?: boolean;
  className?: string;
  children: ReactNode;
}

export function SkeletonGroup({ label = '載入中…', announce = true, className, children }: GroupProps) {
  const cls = `sk-group${className ? ` ${className}` : ''}`;
  if (!announce) {
    return (
      <div className={cls} aria-hidden="true">
        {children}
      </div>
    );
  }
  return (
    <div className={cls} role="status" aria-busy="true">
      <span className="visually-hidden">{label}</span>
      {children}
    </div>
  );
}

/** 錯開的間距：一列比上一列晚 0.08 秒 */
const STAGGER = 0.08;

/**
 * 總覽形狀的骨架：大數字一行、走勢圖一塊、幾列清單。用在分頁還在載的 Suspense fallback。
 */
export function OverviewSkeleton({ label, rows = 4 }: { label?: string; rows?: number }) {
  return (
    <SkeletonGroup label={label} className="sk-overview">
      <Skeleton width={72} height={12} />
      <Skeleton width="38%" height={34} delay={STAGGER} className="sk-big" />
      <Skeleton shape="block" width="100%" height={140} delay={STAGGER * 2} />
      <div className="sk-rows">
        {Array.from({ length: rows }, (_, i) => (
          <div className="sk-row" key={i}>
            <Skeleton shape="circle" width={28} delay={STAGGER * (3 + i)} />
            <span className="sk-col">
              <Skeleton width={`${46 - (i % 3) * 8}%`} delay={STAGGER * (3 + i)} />
              <Skeleton width={`${28 + (i % 2) * 6}%`} height={10} delay={STAGGER * (3 + i)} />
            </span>
            <Skeleton width={84} delay={STAGGER * (3 + i)} />
          </div>
        ))}
      </div>
    </SkeletonGroup>
  );
}

/** 一列的各段寬度（跟交易紀錄的欄差不多：日期、別、股票、數字欄…） */
const ROW_WIDTHS = ['9%', '5%', '22%', '9%', '9%', '12%', '8%', '12%'] as const;

/**
 * 表格列形狀的骨架（交易紀錄）。`mobile`：手機的兩行列（日期、徽章、名稱兩行、金額）。
 */
export function SkeletonRows({
  rows = 4,
  mobile = false,
  label = '讀取中…',
  announce = true,
}: {
  rows?: number;
  mobile?: boolean;
  label?: string;
  /** 見 {@link SkeletonGroup} 的 `announce`（表格的格子裡用 false） */
  announce?: boolean;
}) {
  return (
    <SkeletonGroup label={label} announce={announce} className={`sk-table${mobile ? ' mobile' : ''}`}>
      {Array.from({ length: rows }, (_, i) =>
        mobile ? (
          <div className="sk-row" key={i}>
            <Skeleton width={34} delay={STAGGER * i} />
            <Skeleton width={22} height={18} delay={STAGGER * i} />
            <span className="sk-col">
              <Skeleton width={`${58 - (i % 3) * 10}%`} delay={STAGGER * i} />
              <Skeleton width="40%" height={10} delay={STAGGER * i} />
            </span>
            <Skeleton width={72} delay={STAGGER * i} />
          </div>
        ) : (
          <div className="sk-row" key={i}>
            {ROW_WIDTHS.map((w, j) => (
              <Skeleton key={j} width={j === 2 ? `${22 - (i % 3) * 4}%` : w} delay={STAGGER * i} />
            ))}
          </div>
        ),
      )}
    </SkeletonGroup>
  );
}
