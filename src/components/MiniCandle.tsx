import { price, pct } from '../format';

export interface CandleInputs {
  /** 現價／收盤 */
  close: number;
  previousClose: number | null;
  change: number | null;
  changePercent: number | null;
  openPrice?: number | null;
  highPrice?: number | null;
  lowPrice?: number | null;
  /** 沒有即時價時不畫 K */
  hasLivePrice?: boolean;
}

/**
 * 把報價收成日 K 四價。缺 open/high/low 時用昨收與現價推估，仍可畫出簡易蠟燭。
 */
export function resolveCandle(r: CandleInputs): {
  open: number;
  high: number;
  low: number;
  close: number;
  up: boolean;
  flat: boolean;
} | null {
  if (r.hasLivePrice === false) return null;
  const close = r.close;
  if (!Number.isFinite(close) || close <= 0) return null;

  const prev =
    r.previousClose != null && Number.isFinite(r.previousClose) && r.previousClose > 0
      ? r.previousClose
      : r.change != null
        ? close - r.change
        : close;

  const open =
    r.openPrice != null && Number.isFinite(r.openPrice) && r.openPrice > 0
      ? r.openPrice
      : prev;

  let high =
    r.highPrice != null && Number.isFinite(r.highPrice) && r.highPrice > 0
      ? r.highPrice
      : Math.max(open, close, prev);
  let low =
    r.lowPrice != null && Number.isFinite(r.lowPrice) && r.lowPrice > 0
      ? r.lowPrice
      : Math.min(open, close, prev);

  high = Math.max(high, open, close);
  low = Math.min(low, open, close);

  const flat = Math.abs(close - open) < 1e-9 && Math.abs(close - prev) < 1e-9;
  const up = close >= open;

  return { open, high, low, close, up, flat };
}

interface Props extends CandleInputs {
  showText?: boolean;
}

/**
 * 迷你日 K：影線 + 實體，顏色跟 --up / --down（設定可切紅漲／綠漲）。
 */
export default function MiniCandle(props: Props) {
  const c = resolveCandle(props);
  const showText = props.showText !== false;

  if (!c) {
    return (
      <div className="mini-candle-cell flat">
        {showText && <span className="mini-candle-text">—</span>}
      </div>
    );
  }

  const { open, high, low, close, up, flat } = c;
  const span = high - low || Math.max(Math.abs(close) * 0.002, 0.01);
  const pad = span * 0.08;
  const top = high + pad;
  const bottom = low - pad;
  const range = top - bottom || 1;

  const y = (v: number) => ((top - v) / range) * 36 + 2;
  const bodyTop = y(Math.max(open, close));
  const bodyBot = y(Math.min(open, close));
  const bodyH = Math.max(bodyBot - bodyTop, 1.2);
  const wickX = 10;
  const bodyW = 7;
  const bodyX = wickX - bodyW / 2;

  const tone = flat ? 'flat' : up ? 'up' : 'down';
  const ch = props.change;
  const chPct = props.changePercent;

  return (
    <div
      className={`mini-candle-cell ${tone}`}
      title={`開 ${price(open)}　高 ${price(high)}　低 ${price(low)}　收 ${price(close)}`}
    >
      <svg className="mini-candle" viewBox="0 0 20 40" width="18" height="36" aria-hidden="true">
        <line
          className="mini-candle-wick"
          x1={wickX}
          x2={wickX}
          y1={y(high)}
          y2={y(low)}
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <rect
          className="mini-candle-body"
          x={bodyX}
          y={bodyTop}
          width={bodyW}
          height={bodyH}
          rx="0.9"
        />
      </svg>
      {showText && (
        <div className="mini-candle-text">
          <span className="mini-candle-ch">
            {ch === null || ch === undefined
              ? '—'
              : `${ch > 0 ? '+' : ''}${ch.toFixed(2)}`}
          </span>
          <span className="mini-candle-pct">{pct(chPct)}</span>
        </div>
      )}
    </div>
  );
}
