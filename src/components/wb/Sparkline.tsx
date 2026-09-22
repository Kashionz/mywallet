import { sparkPath, type Trend } from '../../selectors/holdings';

interface Props {
  values: readonly number[] | null;
  /** viewBox 的寬高；實際顯示大小由 CSS 決定（preserveAspectRatio=none） */
  width: number;
  height: number;
  /** 上下留白（viewBox 單位） */
  pad: number;
  trend: Trend;
  strokeWidth?: number;
  className?: string;
}

/**
 * 7 日走勢線。沒有資料時仍佔位（空的 svg），欄位不會縮起來讓後面的欄跳動。
 * 顏色走漲跌色（--up / --down），跟著使用者的紅漲綠跌偏好。
 */
export default function Sparkline({
  values,
  width,
  height,
  pad,
  trend,
  strokeWidth = 1.6,
  className = 'spark',
}: Props) {
  const d = values ? sparkPath(values, width, height, pad) : '';
  return (
    <svg
      className={`${className} ${trend}`}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {d && (
        <path
          d={d}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      )}
    </svg>
  );
}
