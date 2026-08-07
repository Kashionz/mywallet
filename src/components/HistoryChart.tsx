import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { api, isAbortError } from '../api';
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
  /** 報價或歷史資料有意義地變化時才觸發重新載入 */
  revision: string;
  /** 總覽的儀表板格子用：圖矮一點、不放區間統計，避免壓過旁邊的面板 */
  compact?: boolean;
}

interface Datum {
  point: HistoryPoint;
  total: number;
  /** 成本基準＝股票以成本計 ＋ 現金。跟總資產的落差就是未實現損益。 */
  cost: number | null;
  /**
   * 淨資產＝總資產 − 負債。**`null` 代表那天沒有這個資訊**，不是「沒有負債」
   * —— 這兩欄是後來才加進 `history.FIELDS` 的，之前的每一天都缺值。
   * 當成 0 會畫出一段「負債從無到有」的假斜坡。
   */
  netWorth: number | null;
  liabilities: number | null;
}

/** 缺值一律回 null；只有真的是數字才採用（0 是有效值，不能被吃掉）。 */
const num = (value: number | null | undefined): number | null =>
  typeof value === 'number' ? value : null;

export default function HistoryChart({ revision, compact = false }: Props) {
  const [days, setDays] = useState<number>(90);
  const [data, setData] = useState<History | null>(null);
  const [err, setErr] = useState('');
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const h = await api.history(days, controller.signal);
        setData(h);
        setErr('');
      } catch (e) {
        if (controller.signal.aborted || isAbortError(e)) return;
        setErr(e instanceof Error ? e.message : '讀取歷史失敗');
      }
    })();
    return () => controller.abort();
  }, [days, revision]);

  // 先把沒有總資產的點濾掉，之後所有索引都以這個序列為準（不再混用 points 的索引）
  const series = useMemo<Datum[]>(
    () =>
      (data?.points ?? []).flatMap((p) => {
        if (typeof p.total !== 'number') return [];
        const cost =
          typeof p.stockCostValue === 'number' && typeof p.cashTwd === 'number'
            ? p.stockCostValue + p.cashTwd
            : null;
        return [
          {
            point: p,
            total: p.total,
            cost,
            netWorth: num(p.netWorth),
            liabilities: num(p.liabilities),
          },
        ];
      }),
    [data],
  );

  /**
   * 有沒有必要畫淨資產這條線。
   *
   * 只要「有值」還不夠 —— 沒有任何負債的日子 `liabilities` 是 0（不是缺值），
   * 那時淨資產與總資產完全重合，畫上去只是把同一條線描兩次。真的欠過錢才畫。
   */
  const hasLiabilities = useMemo(
    () => series.some((d) => d.liabilities !== null && d.liabilities > 0),
    [series],
  );

  const geom = useMemo(() => {
    if (series.length === 0) return null;

    // 值域要同時容納所有畫出來的線，不然成本線／淨資產線會被切掉。
    // 淨資產只有在真的要畫時才納入值域 —— 否則一段缺值的區間會白白撐寬 y 軸。
    const all = series.flatMap((d) => {
      const values = [d.total];
      if (d.cost !== null) values.push(d.cost);
      if (hasLiabilities && d.netWorth !== null) values.push(d.netWorth);
      return values;
    });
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

    /**
     * 允許中間缺資料的折線：遇到空洞就重新起筆（`M` 而不是 `L`）。
     *
     * 這正是「舊資料缺值不要當成 0」的實作 —— 負債欄位是後來才加的，
     * 直接補 0 會畫出一條從 0 爬上來的假斜坡；改成不畫，線就從第一筆
     * 真的有值的地方才開始。
     */
    const brokenLine = (pick: (d: Datum) => number | null): string => {
      let path = '';
      let drawing = false;
      series.forEach((d, i) => {
        const value = pick(d);
        if (value === null) {
          drawing = false;
          return;
        }
        path += `${drawing ? 'L' : 'M'}${x(i)},${y(value)} `;
        drawing = true;
      });
      return path.trim();
    };

    return {
      min,
      max,
      x,
      y,
      line,
      area,
      costLine: brokenLine((d) => d.cost),
      netLine: hasLiabilities ? brokenLine((d) => d.netWorth) : '',
      innerH,
    };
  }, [series, hasLiabilities]);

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

  const focusAtClientX = (clientX: number) => {
    if (!geom || !svgRef.current || series.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    const ratio = (clientX - rect.left) / rect.width;
    const px = ratio * W;
    const innerW = W - PAD.left - PAD.right;
    const t = Math.max(0, Math.min(1, (px - PAD.left) / innerW));
    setHover(Math.round(t * (series.length - 1)));
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    // 僅主指標（滑鼠左鍵／觸控）
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      focusAtClientX(e.clientX);
      return;
    }
    if (e.pointerType === 'mouse' && e.buttons !== 1) return;
    focusAtClientX(e.clientX);
  };

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    focusAtClientX(e.clientX);
  };

  const focused = (hover !== null ? series[hover] : null) ?? series.at(-1) ?? null;
  const gap = focused && focused.cost !== null ? focused.total - focused.cost : null;
  // 讀數只在那一天真的有負債資料時才出現。缺值就整個不顯示，不要寫 0。
  const liab = focused?.liabilities ?? null;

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
              type="button"
              className={days === r.days ? 'on' : ''}
              aria-pressed={days === r.days}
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
            {/* 負債是中性資訊，不套 --up / --down（那是漲跌慣例）。
                --chart-7 在每一套主題裡都是中性的灰藍。 */}
            {geom.netLine && (
              <span title="總資產 − 負債。負債欄位是後來才加的，之前的日子沒有資料，線就從有值的那天才開始。">
                <i className="ln net" />
                淨資產
              </span>
            )}
          </div>

          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H}`}
            width="100%"
            height={compact ? 150 : H}
            preserveAspectRatio="none"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerLeave={() => {
              // 觸控沒有可靠 leave；僅滑鼠離開時清讀數
            }}
            onMouseLeave={() => setHover(null)}
            role="img"
            aria-label={`淨值走勢，${data?.firstDate} 至 ${data?.lastDate}`}
            style={{ touchAction: 'none' }}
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

            {geom.netLine && (
              <motion.path
                d={geom.netLine}
                fill="none"
                stroke="var(--chart-7)"
                strokeWidth="1.75"
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
                initial={{ pathLength: 0, opacity: 0 }}
                animate={{ pathLength: 1, opacity: 1 }}
                transition={{ ...pathDraw, delay: 0.06 }}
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
            {(gap !== null || liab !== null) && (
              <span className="s">
                {gap !== null && (
                  <>
                    未實現 <b className={trendClass(gap)}>{signed(gap)}</b>
                  </>
                )}
                {liab !== null && (
                  <>
                    {gap !== null && <i className="sep" />}
                    {/* 負債不是漲跌，不套 trendClass */}
                    負債 <b>{money(liab)}</b>
                  </>
                )}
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
