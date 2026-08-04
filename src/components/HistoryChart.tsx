import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { api } from '../api';
import type { History, HistoryPoint } from '../types';
import { money, pct, pctParen, signed, trendClass } from '../format';
import { pathDraw, tweenFade } from '../motion';
import MotionPanel from './MotionPanel';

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
  /** 總覽的儀表板格子用：圖矮一點、不放區間統計，避免壓過旁邊的面板 */
  compact?: boolean;
}

interface Datum {
  point: HistoryPoint;
  total: number;
  /** 成本基準＝股票以成本計 ＋ 現金。跟總資產的落差就是未實現損益。 */
  cost: number | null;
}

export default function HistoryChart({ version, compact = false }: Props) {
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

  // 先把沒有總資產的點濾掉，之後所有索引都以這個序列為準（不再混用 points 的索引）
  const series = useMemo<Datum[]>(
    () =>
      (data?.points ?? []).flatMap((p) => {
        if (typeof p.total !== 'number') return [];
        const cost =
          typeof p.stockCostValue === 'number' && typeof p.cashTwd === 'number'
            ? p.stockCostValue + p.cashTwd
            : null;
        return [{ point: p, total: p.total, cost }];
      }),
    [data],
  );

  const geom = useMemo(() => {
    if (series.length === 0) return null;

    // 值域要同時容納兩條線，不然成本線會被切掉
    const all = series.flatMap((d) => (d.cost === null ? [d.total] : [d.total, d.cost]));
    const min = Math.min(...all);
    const max = Math.max(...all);
    const span = max - min || Math.max(1, max * 0.02);
    const lo = min - span * 0.12;
    const hi = max + span * 0.12;

    const innerW = W - PAD.left - PAD.right;
    const innerH = H - PAD.top - PAD.bottom;

    const x = (i: number) =>
      series.length === 1 ? PAD.left + innerW / 2 : PAD.left + (i / (series.length - 1)) * innerW;
    const y = (v: number) => PAD.top + innerH - ((v - lo) / (hi - lo)) * innerH;

    const line = series.map((d, i) => `${i === 0 ? 'M' : 'L'}${x(i)},${y(d.total)}`).join(' ');
    const area =
      series.length === 1
        ? ''
        : `${line} L${x(series.length - 1)},${PAD.top + innerH} L${x(0)},${PAD.top + innerH} Z`;

    // 成本線允許中間缺資料，遇到空洞就重新起筆
    let costLine = '';
    let drawing = false;
    series.forEach((d, i) => {
      if (d.cost === null) {
        drawing = false;
        return;
      }
      costLine += `${drawing ? 'L' : 'M'}${x(i)},${y(d.cost)} `;
      drawing = true;
    });

    return { min, max, x, y, line, area, costLine: costLine.trim(), innerH };
  }, [series]);

  const stats = useMemo(() => {
    if (series.length === 0) return null;
    const first = series[0]!.total;
    const lastVal = series.at(-1)!.total;

    let peak = -Infinity;
    let drawdown = 0;
    for (const d of series) {
      if (d.total > peak) peak = d.total;
      if (peak > 0) drawdown = Math.min(drawdown, ((d.total - peak) / peak) * 100);
    }

    return {
      change: lastVal - first,
      changePct: first > 0 ? ((lastVal - first) / first) * 100 : null,
      high: Math.max(...series.map((d) => d.total)),
      low: Math.min(...series.map((d) => d.total)),
      drawdown,
    };
  }, [series]);

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!geom || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    const px = ratio * W;
    const innerW = W - PAD.left - PAD.right;
    const t = Math.max(0, Math.min(1, (px - PAD.left) / innerW));
    setHover(Math.round(t * (series.length - 1)));
  };

  const focused = (hover !== null ? series[hover] : null) ?? series.at(-1) ?? null;
  const gap = focused && focused.cost !== null ? focused.total - focused.cost : null;

  return (
    <MotionPanel index={compact ? 1 : 0}>
      <div className="panel-head">
        <h2>淨值走勢</h2>
        {stats && series.length > 1 && (
          <span className={`sub ${trendClass(stats.change)}`}>
            {signed(stats.change)} <span className="pct-in">{pctParen(stats.changePct)}</span>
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

      {!err && series.length === 0 && (
        <div className="empty">還沒有歷史資料，每天記錄一筆，明天開始會看到走勢。</div>
      )}

      {!err && geom && (
        <div className="chart">
          <div className="chart-legend">
            <span>
              <i className="ln total" />
              總資產
            </span>
            <span title="股票以成本計 ＋ 現金。與總資產的落差就是未實現損益。">
              <i className="ln cost" />
              成本基準
            </span>
          </div>

          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H}`}
            width="100%"
            height={compact ? 150 : H}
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

            {geom.area && (
              <motion.path
                d={geom.area}
                fill="var(--accent)"
                initial={{ opacity: 0 }}
                animate={{ opacity: 0.11 }}
                transition={{ ...tweenFade, delay: 0.25 }}
              />
            )}

            {geom.costLine && (
              <motion.path
                d={geom.costLine}
                fill="none"
                stroke="var(--ink-4)"
                strokeWidth="1.5"
                strokeDasharray="5 4"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
                initial={{ pathLength: 0, opacity: 0 }}
                animate={{ pathLength: 1, opacity: 1 }}
                transition={{ ...pathDraw, delay: 0.12 }}
              />
            )}

            <motion.path
              key={`${days}-${series.length}-${geom.line.slice(0, 24)}`}
              d={geom.line}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2"
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
              initial={{ pathLength: 0, opacity: 0 }}
              animate={{ pathLength: 1, opacity: 1 }}
              transition={pathDraw}
            />

            {series.length === 1 && (
              <>
                <circle cx={geom.x(0)} cy={geom.y(series[0]!.total)} r="3.5" fill="var(--accent)" />
                {series[0]!.cost !== null && (
                  <circle
                    cx={geom.x(0)}
                    cy={geom.y(series[0]!.cost!)}
                    r="3"
                    fill="none"
                    stroke="var(--ink-4)"
                    strokeWidth="1.5"
                  />
                )}
              </>
            )}

            {hover !== null && series[hover] && (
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
                  cy={geom.y(series[hover]!.total)}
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
            <span>{series[0]?.point.date}</span>
            <span>{series.at(-1)?.point.date}</span>
          </div>

          <div className="chart-readout">
            <span className="d">{focused?.point.date}</span>
            <span className="v">{money(focused?.total)}</span>
            {gap !== null && (
              <span className="s">
                未實現 <b className={trendClass(gap)}>{signed(gap)}</b>
              </span>
            )}
          </div>

          {stats && !compact && (
            <dl className="stat-strip">
              <div>
                <dt>區間報酬</dt>
                <dd className={trendClass(stats.change)}>
                  {signed(stats.change)}{' '}
                  <span className="pct-in">{pctParen(stats.changePct)}</span>
                </dd>
              </div>
              <div>
                <dt>區間最高</dt>
                <dd>{money(stats.high)}</dd>
              </div>
              <div>
                <dt>區間最低</dt>
                <dd>{money(stats.low)}</dd>
              </div>
              <div>
                <dt>最大回撤</dt>
                <dd className={trendClass(stats.drawdown)}>{pct(stats.drawdown)}</dd>
              </div>
              <div>
                <dt>記錄天數</dt>
                <dd>{series.length}</dd>
              </div>
            </dl>
          )}
        </div>
      )}
    </MotionPanel>
  );
}
