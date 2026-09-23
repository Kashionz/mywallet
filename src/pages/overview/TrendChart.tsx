import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { money, pct, signed } from '../../format';
import {
  hoverIndex,
  trendGeometry,
  trendPointAt,
  type ChartBox,
  type TrendSeries,
} from '../../selectors/history';
import { toneClass, trendOf } from '../../selectors/holdings';
import RangeTabs from './parts/RangeTabs';
import type { TrendState } from './useTrend';

/**
 * 淨值走勢圖。手畫 SVG（沒有圖表套件）：
 *
 * - `card`：總覽 › 全部的走勢卡（viewBox 760×116、三條格線）；
 * - `full`：總覽 › 淨值走勢，全高（760×300、四條格線、標題列的區間變化、圖例、區間統計）；
 * - `mobile`：手機 總覽 › 走勢（320×96，只畫淨資產）。
 *
 * 主線是**淨資產**；那天還沒有淨資產欄位 → 斷開，不補 0（會畫出一段假斜坡）。
 * 區間裡有缺值時多畫一條細的總資產線當脈絡。虛線是**成本基準**（股票以成本計
 * ＋ 現金；有淨資產的日子再扣負債，見 `costBaseline`）—— 跟主線的落差就是未實現損益。
 *
 * X 依索引（交易日）平均分佈，第一點貼左邊、最後一點貼右邊：圖跟卡片一樣寬。
 * 滑過（或手指按住拖）顯示那一天的讀數；方向鍵也可以逐日移動。
 */

type Variant = 'card' | 'full' | 'mobile';

const BOX: Record<Variant, ChartBox> = {
  card: { width: 760, height: 116, pad: 10 },
  full: { width: 760, height: 300, pad: 20 },
  mobile: { width: 320, height: 96, pad: 8 },
};

/** 格線的 y（viewBox 單位）；最後一條是底線，顏色深一點 */
const GRID: Record<Variant, readonly number[]> = {
  card: [10, 58, 106],
  full: [20, 110, 200, 285],
  mobile: [],
};

interface Props {
  variant: Variant;
  trend: TrendState;
}

export default function TrendChart({ variant, trend }: Props) {
  const { series, range, setRange, error } = trend;
  const box = BOX[variant];
  const withCost = variant !== 'mobile';
  const gid = `ovg${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const [hover, setHover] = useState<number | null>(null);

  const geom = useMemo(
    () => (series ? trendGeometry(series, box, { cost: withCost }) : null),
    [series, box, withCost],
  );
  const n = series?.dates.length ?? 0;
  const focus = hover !== null && hover < n ? hover : null;
  const point = series && focus !== null ? trendPointAt(series, focus) : null;
  const last = series && n > 0 ? trendPointAt(series, n - 1) : null;

  const focusAt = (clientX: number, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    setHover(hoverIndex((clientX - rect.left) / rect.width, n));
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    // 滑鼠：移過就顯示；觸控：按住拖才顯示
    if (e.pointerType !== 'mouse' && e.buttons === 0) return;
    focusAt(e.clientX, e.currentTarget);
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse') {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* 有些環境不支援，沒關係 */
      }
    }
    focusAt(e.clientX, e.currentTarget);
  };
  // 滑鼠離開才收；觸控放開就收（按住拖是在「刷」讀數）
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse') setHover(null);
  };
  const onPointerLeave = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse') setHover(null);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (n === 0) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const step = e.key === 'ArrowLeft' ? -1 : 1;
      setHover((h) => Math.max(0, Math.min(n - 1, (h ?? n - 1) + step)));
    } else if (e.key === 'Escape') {
      setHover(null);
    }
  };

  // 讀數的點：那天有淨資產就點在淨資產上，沒有（欄位出現之前）就點在總資產脈絡線上
  const dotIndex = focus ?? (n === 1 ? 0 : null);
  const dotPoint = series && dotIndex !== null ? trendPointAt(series, dotIndex) : null;
  const dotValue = dotPoint ? (geom?.primary === 'net' ? (dotPoint.net ?? dotPoint.total) : dotPoint.total) : null;
  const dot =
    geom && dotIndex !== null && dotValue !== null
      ? { left: (geom.x(dotIndex) / box.width) * 100, top: (geom.y(dotValue) / box.height) * 100 }
      : null;

  const primaryLabel = geom?.primary === 'total' ? '總資產' : '淨資產';
  const empty = series !== null && n === 0;
  const range0 = series && n > 0 ? `${series.dates[0]} 至 ${series.dates[n - 1]}` : '';

  const cls = variant === 'mobile' ? 'm-card ov-trend mobile' : `wb-card ov-trend ${variant}`;
  // 全高版照設計稿：線寬是 viewBox 單位（2.6／1.8），跟著圖一起拉高 —— 設計稿上那條線
  // 就是粗的（約 4px）。卡片與手機版高度就是 viewBox 高，維持固定像素線寬。
  const lineEffect = variant === 'full' ? undefined : 'non-scaling-stroke';

  return (
    <section className={cls} aria-label="淨值走勢">
      <div className="ov-trend-head">
        <div className="ov-trend-title">
          <h2 className="wb-card-title">淨值走勢</h2>
          {variant === 'full' && series && series.delta !== null && (
            <span
              className={`ov-trend-delta num${toneClass(trendOf(series.delta))}`}
              title={series.basis === 'total' ? '區間第一天還沒有淨資產紀錄，以總資產計算變化' : undefined}
            >
              {signed(series.delta)}
              {series.pct !== null && ` ${pct(series.pct)}`}
            </span>
          )}
        </div>
        <RangeTabs value={range} onChange={setRange} />
      </div>

      <div
        className="ov-plot"
        role="group"
        tabIndex={n > 0 ? 0 : -1}
        aria-label={range0 ? `淨值走勢 ${range0}，左右方向鍵逐日查看` : '淨值走勢'}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => setHover(null)}
        onPointerLeave={onPointerLeave}
        onKeyDown={onKeyDown}
        onBlur={() => setHover(null)}
      >
        <svg viewBox={`0 0 ${box.width} ${box.height}`} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--accent)" stopOpacity={variant === 'mobile' ? 0.24 : 0.26} />
              <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {GRID[variant].map((y, i, all) => (
            <line
              key={y}
              className={i === all.length - 1 ? 'grid base' : 'grid'}
              x1="0"
              x2={box.width}
              y1={y}
              y2={y}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {geom && (
            <>
              {geom.area && <path className="area" d={geom.area} fill={`url(#${gid})`} />}
              {geom.context && <path className="ctx" d={geom.context} vectorEffect="non-scaling-stroke" />}
              {geom.cost && <path className="cost" d={geom.cost} vectorEffect={lineEffect} />}
              {geom.line && <path className="main" d={geom.line} vectorEffect={lineEffect} />}
              {focus !== null && (
                <line
                  className="cross"
                  x1={geom.x(focus)}
                  x2={geom.x(focus)}
                  y1="0"
                  y2={box.height}
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </>
          )}
        </svg>

        {dot && <span className="ov-dot" style={{ left: `${dot.left}%`, top: `${dot.top}%` }} aria-hidden="true" />}

        {point && dot && (
          <div
            className={`ov-tip${dot.left > 58 ? ' flip' : ''}`}
            style={{ left: `${dot.left}%` }}
            role="status"
          >
            <div className="d num">{point.date}</div>
            {point.net !== null ? (
              <div className="r">
                <span>淨資產</span>
                <b className="num">{money(point.net)}</b>
              </div>
            ) : (
              <div className="r">
                <span>總資產</span>
                <b className="num">{money(point.total)}</b>
              </div>
            )}
            {withCost && point.cost !== null && (
              <div className="r">
                <span>成本基準</span>
                <b className="num">{money(point.cost)}</b>
              </div>
            )}
            {point.unrealized !== null && (
              <div className="r">
                <span>未實現</span>
                <b className={`num${toneClass(trendOf(point.unrealized))}`}>{signed(point.unrealized)}</b>
              </div>
            )}
            {/* 負債是中性資訊，不套漲跌色；那天沒有負債欄位就整行不出現（不寫 0） */}
            {point.liabilities !== null && point.liabilities > 0.5 && (
              <div className="r">
                <span>負債</span>
                <b className="num">{money(point.liabilities)}</b>
              </div>
            )}
          </div>
        )}

        {/* 錯誤要講是哪一份資料讀不到（只寫「500 Internal Server Error」沒人看得懂） */}
        {error && !geom && <div className="ov-plot-msg err">讀取走勢失敗：{error}</div>}
        {/* 還在抓：跟其他卡片一樣講「讀取中…」，不是只剩格線的一張空圖 */}
        {!error && series === null && (
          <div className="ov-plot-msg" role="status">
            讀取中…
          </div>
        )}
        {!error && empty && <div className="ov-plot-msg">還沒有歷史資料，每天記錄一筆，明天開始會看到走勢。</div>}
      </div>

      <div className="ov-ticks num" aria-hidden="true">
        {(series?.ticks ?? []).map((t) => (
          <span key={t}>{t}</span>
        ))}
      </div>

      {variant === 'full' && (
        <div className="ov-legend">
          <span className="lg">
            <i className="ln main" />
            {primaryLabel}
          </span>
          <span
            className="lg"
            title={
              geom?.primary === 'total'
                ? '股票以成本計 ＋ 現金。與總資產的落差就是未實現損益。'
                : '股票以成本計 ＋ 現金 − 負債（持股照成本價算的淨資產）。與淨資產的落差就是未實現損益。'
            }
          >
            <i className="ln cost" />
            成本基準
          </span>
          {geom?.context && (
            <span className="lg" title="淨資產是後來才開始記錄的，之前的日子只有總資產。">
              <i className="ln ctx" />
              總資產
            </span>
          )}
          {series?.stats && n > 1 && <Stats series={series} />}
          {last && (
            <span className="ov-legend-last">
              {last.cost !== null && (
                <>
                  成本基準 <span className="num">{money(last.cost)}</span>
                  {' · '}
                </>
              )}
              {last.net !== null ? (
                <>
                  淨值 <span className="num">{money(last.net)}</span>
                </>
              ) : (
                <>
                  總資產 <span className="num">{money(last.total)}</span>
                </>
              )}
            </span>
          )}
        </div>
      )}
    </section>
  );
}

/** 區間統計：最高、最低、最大回撤（依區間變化用的那一條線） */
function Stats({ series }: { series: TrendSeries }) {
  const s = series.stats!;
  return (
    <span className="ov-stats" title={`區間內 ${s.days} 筆紀錄；以${series.basis === 'net' ? '淨資產' : '總資產'}計`}>
      最高 <span className="num">{money(s.max)}</span>
      {' · '}最低 <span className="num">{money(s.min)}</span>
      {' · '}最大回撤 <span className={`num${toneClass(trendOf(s.maxDrawdownPct))}`}>{pct(s.maxDrawdownPct)}</span>
    </span>
  );
}
