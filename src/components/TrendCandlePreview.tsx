/**
 * 設定頁預覽用：一組「上漲 K + 下跌 K」，顏色由 props 指定
 * （不能依賴目前 --up/--down，否則兩張卡會看起來一樣）。
 */

interface Props {
  up: string;
  down: string;
}

/** 固定樣品 OHLC，只負責形狀 */
function SampleCandle({
  open,
  high,
  low,
  close,
  color,
}: {
  open: number;
  high: number;
  low: number;
  close: number;
  color: string;
}) {
  const span = high - low || 1;
  const pad = span * 0.1;
  const top = high + pad;
  const bottom = low - pad;
  const range = top - bottom || 1;
  const y = (v: number) => ((top - v) / range) * 44 + 3;
  const bodyTop = y(Math.max(open, close));
  const bodyBot = y(Math.min(open, close));
  const bodyH = Math.max(bodyBot - bodyTop, 1.5);
  const rising = close >= open;
  const x = 12;
  const w = 9;

  return (
    <svg className="trend-preview-candle" viewBox="0 0 24 50" width="28" height="52" aria-hidden="true">
      <line
        x1={x}
        x2={x}
        y1={y(high)}
        y2={y(low)}
        stroke={color}
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <rect
        x={x - w / 2}
        y={bodyTop}
        width={w}
        height={bodyH}
        rx="1"
        fill={rising ? color : 'transparent'}
        stroke={color}
        strokeWidth={rising ? 0.4 : 1.4}
      />
    </svg>
  );
}

export default function TrendCandlePreview({ up, down }: Props) {
  return (
    <div className="trend-preview" aria-hidden="true">
      <div className="trend-preview-col">
        <SampleCandle open={98} high={108} low={96} close={106} color={up} />
        <span className="trend-preview-label" style={{ color: up }}>
          漲
        </span>
      </div>
      <div className="trend-preview-col">
        <SampleCandle open={106} high={108} low={94} close={96} color={down} />
        <span className="trend-preview-label" style={{ color: down }}>
          跌
        </span>
      </div>
    </div>
  );
}
