import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { History } from '../types';
import { money, pct, signed, trendClass } from '../format';

const RANGES = [
  { days: 30, label: '30 天' },
  { days: 90, label: '90 天' },
  { days: 365, label: '1 年' },
  { days: 0, label: '全部' },
] as const;

// 圖表用固定 viewBox，靠 width:100% 縮放
const W = 900;
const H = 200;
const PAD = { top: 14, right: 8, bottom: 22, left: 8 };

interface Props {
  /** 每次抓到新快照就換一次，用來觸發重新載入 */
  version: number;
}

export default function HistoryChart({ version }: Props) {
  const [days, setDays] = useState<number>(90);
  const [data, setData] = useState<History | null>(null);
  const [err, setErr] = useState('');
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const h = await api.history(days);
        if (!cancelled) {
          setData(h);
          setErr('');
        }
      } catch (e) {
        if (!cancelled) setErr(e instanceof Error ? e.message : '讀取歷史失敗');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [days, version]);

  const points = data?.points ?? [];

  const geom = useMemo(() => {
    const values = points
      .map((p) => (typeof p.total === 'number' ? p.total : null))
      .filter((v): v is number => v !== null);

    if (values.length === 0) return null;

    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || Math.max(1, max * 0.02);
    const lo = min - span * 0.12;
    const hi = max + span * 0.12;

    const innerW = W - PAD.left - PAD.right;
    const innerH = H - PAD.top - PAD.bottom;

    const x = (i: number) =>
      values.length === 1
        ? PAD.left + innerW / 2
        : PAD.left + (i / (values.length - 1)) * innerW;
    const y = (v: number) => PAD.top + innerH - ((v - lo) / (hi - lo)) * innerH;

    const line = values.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i)},${y(v)}`).join(' ');
    const area =
      values.length === 1
        ? ''
        : `${line} L${x(values.length - 1)},${PAD.top + innerH} L${x(0)},${PAD.top + innerH} Z`;

    return { values, min, max, lo, hi, x, y, line, area, innerH };
  }, [points]);

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!geom || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    const px = ratio * W;
    const innerW = W - PAD.left - PAD.right;
    const t = Math.max(0, Math.min(1, (px - PAD.left) / innerW));
    setHover(Math.round(t * (geom.values.length - 1)));
  };

  const focused = hover !== null ? points[hover] : null;
  const last = points.at(-1);

  return (
    <section className="glass panel">
      <div className="panel-head">
        <h2>淨值走勢</h2>
        {data && data.count > 1 && data.change !== null && (
          <span className="sub">
            {data.firstDate} 起 {data.count} 筆 ·{' '}
            <span className={trendClass(data.change)}>
              {signed(data.change)} {pct(data.changePct)}
            </span>
          </span>
        )}
        <span className="grow" />
        <div className="seg-toggle">
          {RANGES.map((r) => (
            <button
              key={r.days}
              className={days === r.days ? 'on' : ''}
              onClick={() => setDays(r.days)}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {err && <div className="notice err">{err}</div>}

      {!err && points.length === 0 && (
        <div className="empty">
          還沒有歷史資料。每次抓到即時報價就會記錄一筆，同一天只保留最後一筆，
          明天開始就會看到走勢了。
        </div>
      )}

      {!err && points.length > 0 && geom && (
        <div className="chart">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H}`}
            width="100%"
            height={H}
            preserveAspectRatio="none"
            onMouseMove={onMove}
            onMouseLeave={() => setHover(null)}
            role="img"
            aria-label={`淨值走勢，${data?.firstDate} 至 ${data?.lastDate}`}
          >
            {/* 水平參考線 */}
            {[0, 0.5, 1].map((t) => {
              const y = PAD.top + geom.innerH * t;
              return (
                <line
                  key={t}
                  x1={PAD.left}
                  x2={W - PAD.right}
                  y1={y}
                  y2={y}
                  stroke="rgba(60,60,67,0.09)"
                  strokeWidth="1"
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}

            {geom.area && <path d={geom.area} fill="var(--accent)" opacity="0.11" />}

            <path
              d={geom.line}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2"
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />

            {geom.values.length === 1 && (
              <circle cx={geom.x(0)} cy={geom.y(geom.values[0]!)} r="3.5" fill="var(--accent)" />
            )}

            {hover !== null && geom.values[hover] !== undefined && (
              <>
                <line
                  x1={geom.x(hover)}
                  x2={geom.x(hover)}
                  y1={PAD.top}
                  y2={PAD.top + geom.innerH}
                  stroke="rgba(60,60,67,0.28)"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                  vectorEffect="non-scaling-stroke"
                />
                <circle
                  cx={geom.x(hover)}
                  cy={geom.y(geom.values[hover]!)}
                  r="4"
                  fill="var(--accent)"
                  stroke="#fff"
                  strokeWidth="2"
                  vectorEffect="non-scaling-stroke"
                />
              </>
            )}
          </svg>

          <div className="chart-axis">
            <span>{points[0]?.date}</span>
            <span className="mid">{money(geom.min)} ～ {money(geom.max)}</span>
            <span>{last?.date}</span>
          </div>

          <div className="chart-readout">
            {focused ? (
              <>
                <span className="d">{focused.date}</span>
                <span className="v">{money(focused.total)}</span>
                {typeof focused.stockMarketValue === 'number' && (
                  <span className="s">
                    台股 {money(focused.stockMarketValue)} ／ 現金 {money(focused.cashTwd)}
                  </span>
                )}
              </>
            ) : (
              <>
                <span className="d">最新 {last?.date}</span>
                <span className="v">{money(last?.total)}</span>
                <span className="s">游標移到圖上可看每日數字</span>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
