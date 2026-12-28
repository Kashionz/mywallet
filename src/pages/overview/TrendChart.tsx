import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { twdMoney, pct, twdSigned } from '../../format';
import { easeOutSoft, springSnap } from '../../motion';
import {
  hoverIndex,
  trendGeometry,
  trendPointAt,
  type ChartBox,
  type TrendSeries,
} from '../../selectors/history';
import { toneClass, trendOf } from '../../selectors/holdings';
import RangeTabs from './parts/RangeTabs';
import { HoldingMasked, Masked } from '../../components/TotalsPrivacy';
import { useHoldingAmountsHidden, useTotalsHidden } from '../../privacy';
import { MAX_TRADE_MARKS, markText, tradeMarks, type TradeMark } from '../../selectors/tradeMarks';
import type { Trade } from '../../types';
import type { TrendState } from './useTrend';

/**
 * 淨值走勢圖。手畫 SVG（沒有圖表套件）：
 *
 * - `card`：總覽 › 全部的走勢卡（viewBox 760×116、三條格線）；
 * - `full`：總覽 › 淨值走勢，全高（760×300、四條格線、標題列的區間變化、圖例、區間統計）；
 * - `mobile`：手機 總覽 › 走勢（320×96，只畫淨資產）；
 * - `hero`：2026-12 改版的首頁（桌機 760×168、手機 `compact` 320×120）：沒有卡片外框與標題列
 *   （區間鈕在淨資產旁邊，由呼叫端放），格線落在整數金額上、右側寫刻度（萬）。
 *
 * 主線是**淨資產**；那天還沒有淨資產欄位 → 斷開，不補 0（會畫出一段假斜坡）。
 * 區間裡有缺值時多畫一條細的總資產線當脈絡。虛線是**成本基準**（股票以成本計
 * ＋ 現金；有淨資產的日子再扣負債，見 `costBaseline`）—— 跟主線的落差就是未實現損益。
 *
 * X 依索引（交易日）平均分佈，第一點貼左邊、最後一點貼右邊：圖跟卡片一樣寬。
 * 滑過（或手指按住拖）顯示那一天的讀數；方向鍵也可以逐日移動。
 *
 * 給了 `trades`（首頁）：區間內記過交易的日子在線上點一個小點（UI Stacks annotated-line，
 * 見 `selectors/tradeMarks`）。滑到那一天（或方向鍵停在那天）讀數多一段「記錄了什麼」；
 * 讀數是 role="status"，鍵盤逐日移動時一起唸出來。
 */

type Variant = 'card' | 'full' | 'mobile' | 'hero';

const BOX: Record<Variant, ChartBox> = {
  card: { width: 760, height: 116, pad: 10 },
  full: { width: 760, height: 300, pad: 20 },
  mobile: { width: 320, height: 96, pad: 8 },
  hero: { width: 760, height: 168, pad: 12 },
};

const HERO_COMPACT: ChartBox = { width: 320, height: 120, pad: 10 };

/** 格線的 y（viewBox 單位）；最後一條是底線，顏色深一點。`hero` 依金額另外算（{@link valueGrid}） */
const GRID: Record<Variant, readonly number[]> = {
  card: [10, 58, 106],
  full: [20, 110, 200, 285],
  mobile: [],
  hero: [],
};

/*
 * 動畫時間表（UI Stacks line-chart／metric-morph）：
 * - 第一次畫出來：線 1s 由左往右畫出、面積 0.5s 後淡入 0.6s、最後一點的圓點 0.85s 後彈出
 * - 換區間（新資料回來）：新的線 0.7s 由左往右掃進來，舊的那段 0.2s 淡掉
 * - 輪詢送來同一個區間的新資料：直接換，不重播
 *
 * 畫線用「裁切矩形由左往右長開」而不是 pathLength：成本基準是虛線（pathLength 靠
 * stroke-dasharray 畫，會把虛線吃掉），而且線寬多半是 non-scaling-stroke，pathLength 的
 * 長度換算在 preserveAspectRatio="none" 拉伸時不可靠。X 依日期單調遞增，掃開的樣子跟描線一樣。
 */
const DRAW_IN = { duration: 1, ease: easeOutSoft };
const SWAP_IN = { duration: 0.7, ease: easeOutSoft };
const AREA_IN = { duration: 0.6, ease: easeOutSoft, delay: 0.5 };
const AREA_SWAP = { duration: 0.4, ease: easeOutSoft, delay: 0.2 };
const SWAP_OUT = { duration: 0.2, ease: easeOutSoft };
const DOT_IN = { ...springSnap, delay: 0.85 };
const DOT_SWAP = { ...springSnap, delay: 0.55 };
/** 交易標註：線畫完（1s）之後一個接一個彈出；換區間是掃完（0.7s）之後 */
const MARK_IN = 1;
const MARK_SWAP = 0.7;
const MARK_STAGGER = 0.025;
/** 手機的圖只有 320 寬，標記上限少一點 */
const MAX_MARKS_COMPACT = 24;
const MARK_FADE = { duration: 0.2, ease: easeOutSoft };

interface Props {
  variant: Variant;
  trend: TrendState;
  /** `hero` 的手機尺寸（320×120） */
  compact?: boolean;
  /** 交易紀錄（首頁）：給了就在線上標出區間內的交易。null = 還沒讀到或讀取失敗，不標 */
  trades?: readonly Trade[] | null;
}

/** 一個數字寫出來要幾位小數（0.25 → 2、2.5 → 1、5 → 0） */
const decimalsOf = (n: number): number => {
  const s = String(+n.toPrecision(6));
  return s.includes('.') ? s.length - s.indexOf('.') - 1 : 0;
};

/**
 * 刻度文字：「185萬」「1.2億」；不到一萬照寫。
 * 小數位至少要寫得出格線間距（`step`）：區間很窄時間距是 0.25 萬，只寫整數萬會
 * 變成兩條都叫「150萬」。
 */
function tickLabel(v: number, step = 0): string {
  const a = Math.abs(v);
  if (a >= 1e8) return `${+(v / 1e8).toFixed(Math.max(2, decimalsOf(step / 1e8)))}億`;
  if (a >= 1e4) return `${+(v / 1e4).toFixed(Math.max(a >= 1e6 ? 0 : 1, decimalsOf(step / 1e4)))}萬`;
  return String(Math.round(v));
}

/**
 * 首頁走勢的格線：落在「好讀的整數」上（1／2／2.5／5 × 10ⁿ），三到四條。
 * 圖的 y 是值的線性函數，所以用 `y(0)`、`y(1)` 就能反推任一高度的值，不用另外存最大最小值。
 */
export function valueGrid(y: (v: number) => number, box: ChartBox): { y: number; label: string }[] {
  const a = y(0);
  const b = y(1) - a;
  if (!Number.isFinite(b) || b === 0) return [];
  const at = (py: number) => (py - a) / b;
  const lo = at(box.height - box.pad);
  const hi = at(box.pad);
  const span = hi - lo;
  if (!(span > 0)) return [];
  const ticks = (step: number) => {
    const out: { y: number; label: string }[] = [];
    for (let i = Math.ceil(lo / step); i * step <= hi; i += 1) out.push({ y: a + b * i * step, label: tickLabel(i * step, step) });
    return out;
  };
  // 由大到小試「好讀的」間距，取第一個能畫出三條以上的
  const mag = 10 ** Math.floor(Math.log10(span));
  for (const m of [5, 2.5, 2, 1, 0.5, 0.25, 0.2, 0.1, 0.05]) {
    const out = ticks(m * mag);
    if (out.length >= 3) return out.length <= 5 ? out : ticks(m * mag * 2);
  }
  return [];
}

export default function TrendChart({ variant, trend, compact = false, trades = null }: Props) {
  const { series, range, setRange, error, seriesRange } = trend;
  const reduce = useReducedMotion();
  const still = Boolean(reduce) || import.meta.env.MODE === 'test';
  const clipBase = `ovclip${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const box = variant === 'hero' && compact ? HERO_COMPACT : BOX[variant];
  const withCost = variant !== 'mobile';
  const [hover, setHover] = useState<number | null>(null);
  const hidden = useTotalsHidden();
  const hideQty = useHoldingAmountsHidden();

  const geom = useMemo(
    () => (series ? trendGeometry(series, box, { cost: withCost }) : null),
    [series, box, withCost],
  );
  // 第幾次「畫」：0 = 第一次有資料（進場），之後每換一個區間的資料 +1（掃進來）。
  // 輪詢只換同一個區間的資料，代數不變、不重播。依 props 調整 state 的寫法（render 中 setState）。
  const [draw, setDraw] = useState<{ range: string; gen: number } | null>(null);
  if (geom && (draw === null || draw.range !== seriesRange)) {
    setDraw({ range: seriesRange, gen: draw ? draw.gen + 1 : 0 });
  }
  const gen = draw?.gen ?? 0;
  const intro = gen === 0;

  const heroGrid = useMemo(() => (variant === 'hero' && geom ? valueGrid(geom.y, box) : []), [variant, geom, box]);
  const n = series?.dates.length ?? 0;
  const focus = hover !== null && hover < n ? hover : null;
  const point = series && focus !== null ? trendPointAt(series, focus) : null;

  // 交易標註：依日期對到索引，一個索引最多一個標記（同一天多筆併成一個）
  // 手機的「全部」：幾年擠在 320 寬裡，買賣點全疊在最右端一小段，分不出幾筆、還蓋住「現在」那顆點，乾脆不畫
  const marksOff = compact && range === 'ALL';
  const marks = useMemo(
    () => (series && !marksOff ? tradeMarks(series.dates, trades, compact ? MAX_MARKS_COMPACT : MAX_TRADE_MARKS) : []),
    [series, trades, compact, marksOff],
  );
  const markAt = useMemo(() => new Map(marks.map((m) => [m.index, m])), [marks]);
  const focusMark = focus !== null ? (markAt.get(focus) ?? null) : null;
  const focusMarkText = focusMark ? markText(focusMark, hideQty) : null;
  const last = series && n > 0 ? trendPointAt(series, n - 1) : null;

  const focusAt = (clientX: number, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    setHover(hoverIndex((clientX - rect.left) / rect.width, n));
  };
  /*
   * 手機（compact）的觸控：手指放上圖多半是要往上捲頁面。按下當下不出讀數，
   * 等「按住不動約 150ms」或「明顯往水平方向拖」才算要看讀數；先往垂直方向動就讓給捲動。
   */
  const touch = useRef<{ x: number; y: number; live: boolean; timer: number } | null>(null);
  const dropTouch = () => {
    if (touch.current) window.clearTimeout(touch.current.timer);
    touch.current = null;
  };
  useEffect(() => dropTouch, []);
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    // 滑鼠：移過就顯示；觸控：按住拖才顯示
    if (e.pointerType !== 'mouse' && e.buttons === 0) return;
    const t = touch.current;
    if (t && !t.live) {
      const dx = Math.abs(e.clientX - t.x);
      const dy = Math.abs(e.clientY - t.y);
      if (dx > 6 && dx > dy) {
        window.clearTimeout(t.timer);
        t.live = true;
      } else {
        if (dy > 6) dropTouch();
        return;
      }
    }
    focusAt(e.clientX, e.currentTarget);
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (compact && e.pointerType === 'touch') {
      dropTouch();
      const el = e.currentTarget;
      const { clientX, clientY } = e;
      const t = { x: clientX, y: clientY, live: false, timer: 0 };
      t.timer = window.setTimeout(() => {
        if (touch.current !== t) return;
        t.live = true;
        focusAt(t.x, el);
      }, 150);
      touch.current = t;
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        /* 有些環境不支援，沒關係 */
      }
      return;
    }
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
    dropTouch();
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
  // 首頁的圖沒滑過時點在最後一天（「現在在這裡」）
  const restingDot = variant === 'hero' || n === 1;
  const dotIndex = focus ?? (n === 1 ? 0 : variant === 'hero' && n > 0 ? n - 1 : null);
  const dotPoint = series && dotIndex !== null ? trendPointAt(series, dotIndex) : null;
  const dotValue = dotPoint ? (geom?.primary === 'net' ? (dotPoint.net ?? dotPoint.total) : dotPoint.total) : null;
  const dot =
    geom && dotIndex !== null && dotValue !== null
      ? { left: (geom.x(dotIndex) / box.width) * 100, top: (geom.y(dotValue) / box.height) * 100 }
      : null;

  const primaryLabel = geom?.primary === 'total' ? '總資產' : '淨資產';
  const empty = series !== null && n === 0;
  const range0 = series && n > 0 ? `${series.dates[0]} 至 ${series.dates[n - 1]}` : '';

  const cls =
    variant === 'mobile'
      ? 'm-card ov-trend mobile'
      : variant === 'hero'
        ? `ov-trend hero${compact ? ' compact' : ''}`
        : `wb-card ov-trend ${variant}`;
  // 全高版照設計稿：線寬是 viewBox 單位（2.6／1.8），跟著圖一起拉高 —— 設計稿上那條線
  // 就是粗的（約 4px）。卡片與手機版高度就是 viewBox 高，維持固定像素線寬。
  const lineEffect = variant === 'full' ? undefined : 'non-scaling-stroke';

  return (
    <section className={cls} aria-label="淨值走勢">
      {variant !== 'hero' && (
      <div className="ov-trend-head">
        <div className="ov-trend-title">
          <h2 className="wb-card-title">淨值走勢</h2>
          {variant === 'full' && series && series.delta !== null && (
            <span
              className={`ov-trend-delta num${toneClass(trendOf(series.delta))}`}
              title={series.basis === 'total' ? '區間第一天還沒有淨資產紀錄，以總資產計算變化' : undefined}
            >
              {twdSigned(series.delta)}
              {series.pct !== null && ` ${pct(series.pct)}`}
            </span>
          )}
        </div>
        <RangeTabs value={range} onChange={setRange} />
      </div>
      )}

      <div
        className="ov-plot"
        role="group"
        tabIndex={n > 0 ? 0 : -1}
        aria-label={range0 ? `淨值走勢 ${range0}，左右方向鍵逐日查看` : '淨值走勢'}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          dropTouch();
          setHover(null);
        }}
        onPointerLeave={onPointerLeave}
        onKeyDown={onKeyDown}
        onBlur={() => setHover(null)}
      >
        <svg viewBox={`0 0 ${box.width} ${box.height}`} preserveAspectRatio="none" aria-hidden="true">
          {heroGrid.map((g) => (
            <line key={g.y} className="grid" x1="0" x2={box.width} y1={g.y} y2={g.y} vectorEffect="non-scaling-stroke" />
          ))}
          {variant === 'hero' && (
            <line className="grid base" x1="0" x2={box.width} y1={box.height} y2={box.height} vectorEffect="non-scaling-stroke" />
          )}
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
          {geom &&
            (still ? (
              <>
                {geom.area && <path className="area" d={geom.area} />}
                {geom.context && <path className="ctx" d={geom.context} vectorEffect="non-scaling-stroke" />}
                {geom.cost && <path className="cost" d={geom.cost} vectorEffect={lineEffect} />}
                {geom.line && <path className="main" d={geom.line} vectorEffect={lineEffect} />}
              </>
            ) : (
              // 不加 initial={false}：第一代就是進場，要跑
              <AnimatePresence>
                <motion.g key={gen} exit={{ opacity: 0, transition: SWAP_OUT }}>
                  {/* 線往外多留一點（圓角線頭、非縮放線寬），裁切矩形從 0 長到整個寬 */}
                  <clipPath id={`${clipBase}-${gen}`}>
                    <motion.rect
                      x={-box.pad}
                      y={-box.height}
                      height={box.height * 3}
                      initial={{ width: 0 }}
                      animate={{ width: box.width + box.pad * 2 }}
                      transition={intro ? DRAW_IN : SWAP_IN}
                    />
                  </clipPath>
                  {geom.area && (
                    <motion.path
                      className="area"
                      d={geom.area}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={intro ? AREA_IN : AREA_SWAP}
                    />
                  )}
                  <g clipPath={`url(#${clipBase}-${gen})`}>
                    {geom.context && <path className="ctx" d={geom.context} vectorEffect="non-scaling-stroke" />}
                    {geom.cost && <path className="cost" d={geom.cost} vectorEffect={lineEffect} />}
                    {geom.line && <path className="main" d={geom.line} vectorEffect={lineEffect} />}
                  </g>
                </motion.g>
              </AnimatePresence>
            ))}
          {geom && (
            <>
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

        {/* 刻度是金額：隱藏總資產時一起收起來 */}
        {!hidden && heroGrid.length > 0 && (
          <div className="ov-yaxis num" aria-hidden="true">
            {heroGrid.map((g) => (
              <span key={g.y} style={{ top: `${(g.y / box.height) * 100}%` }}>
                {g.label}
              </span>
            ))}
          </div>
        )}

        {geom && marks.length > 0 && (
          <TradeMarks
            marks={marks}
            focus={focusMark}
            gen={gen}
            intro={intro}
            position={(i) => {
              const p = trendPointAt(series!, i);
              const v = p ? (geom.primary === 'net' ? (p.net ?? p.total) : p.total) : null;
              return v === null ? null : { left: (geom.x(i) / box.width) * 100, top: (geom.y(v) / box.height) * 100 };
            }}
            onHover={setHover}
          />
        )}

        {/* 首頁的圖：圓點一直在（沒滑過時停在最後一天），每畫一次就在線畫完時彈出一次。
            其他尺寸的圓點只在滑過時出現，跟著指標走，不做進場 */}
        {dot && (
          <motion.span
            key={restingDot ? `dot-${gen}` : 'dot'}
            className="ov-dot"
            style={{ left: `${dot.left}%`, top: `${dot.top}%` }}
            initial={restingDot && !still ? { scale: 0 } : false}
            animate={{ scale: 1 }}
            transition={intro ? DOT_IN : DOT_SWAP}
            aria-hidden="true"
          />
        )}

        {point && dot && (
          <div
            className={`ov-tip${dot.left > 58 ? ' flip' : ''}`}
            style={{ left: `${dot.left}%` }}
            role="status"
          >
            <div className="d num">{point.date}</div>
            {focusMark && focusMarkText && (
              <div className="ov-tip-trade">
                {focusMarkText.title}
                {focusMarkText.rows.map((row, i) => (
                  <span key={i} className={`tt-row${focusMark.trades[i]?.side === 'sell' ? ' sell' : ''}`}>
                    {row}
                  </span>
                ))}
                {focusMarkText.more > 0 && <span className="tt-row more">另 {focusMarkText.more} 筆</span>}
              </div>
            )}
            {point.net !== null ? (
              <div className="r">
                <span>淨資產</span>
                <b className="num">
                  <Masked>{twdMoney(point.net)}</Masked>
                </b>
              </div>
            ) : (
              <div className="r">
                <span>總資產</span>
                <b className="num">
                  <Masked>{twdMoney(point.total)}</Masked>
                </b>
              </div>
            )}
            {withCost && point.cost !== null && (
              <div className="r">
                <span>成本基準</span>
                <b className="num">
                  <Masked>{twdMoney(point.cost)}</Masked>
                </b>
              </div>
            )}
            {point.unrealized !== null && (
              <div className="r">
                <span>未實現</span>
                <b className={`num${toneClass(trendOf(point.unrealized))}`}>
                  <HoldingMasked>{twdSigned(point.unrealized)}</HoldingMasked>
                </b>
              </div>
            )}
            {/* 負債是中性資訊，不套漲跌色；那天沒有負債欄位就整行不出現（不寫 0） */}
            {point.liabilities !== null && point.liabilities > 0.5 && (
              <div className="r">
                <span>負債</span>
                <b className="num">
                  <Masked>{twdMoney(point.liabilities)}</Masked>
                </b>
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
                  成本基準 <span className="num">{twdMoney(last.cost)}</span>
                  {' · '}
                </>
              )}
              {last.net !== null ? (
                <>
                  淨值 <span className="num">{twdMoney(last.net)}</span>
                </>
              ) : (
                <>
                  總資產 <span className="num">{twdMoney(last.total)}</span>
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
      最高 <span className="num">{twdMoney(s.max)}</span>
      {' · '}最低 <span className="num">{twdMoney(s.min)}</span>
      {' · '}最大回撤 <span className={`num${toneClass(trendOf(s.maxDrawdownPct))}`}>{pct(s.maxDrawdownPct)}</span>
    </span>
  );
}

/**
 * 交易標註的小點。aria-hidden：內容由讀數（role="status"）講，不另外佔 Tab 順序 ——
 * 一年的圖可能有幾十個點，一個一個 Tab 過去比方向鍵逐日看還慢。
 *
 * - 進場：線畫完之後依序彈出（`springSnap`），換區間（`gen` 變了）重播一次；
 *   輪詢只換同一個區間的資料，key 不變（用日期不用索引：新的一天進來索引會整排位移），不重播；
 * - 滑鼠移到點上：讀數直接跳到那一天（不必剛好對準那個索引）。
 */
function TradeMarks({
  marks,
  focus,
  gen,
  intro,
  position,
  onHover,
}: {
  marks: readonly TradeMark[];
  focus: TradeMark | null;
  gen: number;
  intro: boolean;
  position: (index: number) => { left: number; top: number } | null;
  onHover: (index: number) => void;
}) {
  const reduce = useReducedMotion();
  const test = import.meta.env.MODE === 'test';
  const base = intro ? MARK_IN : MARK_SWAP;
  return (
    <div className="ov-marks" aria-hidden="true">
      {marks.map((m, k) => {
        const at = position(m.index);
        if (!at) return null;
        const delay = reduce ? 0 : base + Math.min(k, 16) * MARK_STAGGER;
        return (
          <motion.span
            key={`${gen}:${m.from}:${m.to}`}
            className={`ov-mark ${m.side}${m.count > 1 ? ' multi' : ''}${focus === m ? ' on' : ''}`}
            style={{ left: `${at.left}%`, top: `${at.top}%` }}
            initial={test ? false : reduce ? { opacity: 0 } : { opacity: 0, scale: 0 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={reduce ? { ...MARK_FADE, delay } : { ...springSnap, delay, opacity: { ...MARK_FADE, delay } }}
            onPointerMove={(e) => {
              if (e.pointerType !== 'mouse') return;
              e.stopPropagation();
              onHover(m.index);
            }}
          >
            {m.count > 1 && <span className="n">{m.count > 9 ? '9+' : m.count}</span>}
          </motion.span>
        );
      })}
    </div>
  );
}
