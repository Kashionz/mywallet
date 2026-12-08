import { useEffect, useRef, useState, type ReactNode } from 'react';
import { animate, motion, useReducedMotion } from 'motion/react';
import { easeOutSoft, springSnap } from '../../motion';

export interface DonutSegment {
  key: string;
  label: string;
  value: number;
  color: string;
}

interface Props {
  segments: readonly DonutSegment[];
  /** 選中的那一段；其他段變淡、選中那段加粗 */
  selected: string | null;
  /** 點同一段再點一次 = 取消（回到 null） */
  onSelect: (key: string | null) => void;
  /** 圓心（HTML，疊在 SVG 上） */
  children?: ReactNode;
  /** 整體的報讀名稱，例如「資產配置：台股 30%…」 */
  label: string;
}

const R = 40;
const C = 2 * Math.PI * R;
/** 段與段之間的縫（圓周單位）；只有一段時不留縫 */
const GAP = 0.9;

/** 線寬（viewBox 單位）：平常 13，選中／滑過加粗 4 */
const SEG_W = 13;
const SEG_W_ON = 17;

/** 第一次出現：從 12 點鐘方向順時針掃一圈（UI Stacks donut-chart） */
const SWEEP = { duration: 1.1, ease: easeOutSoft, delay: 0.08 };
/** 之後資料變了：各段長度平滑過渡到新比例，不整圈重掃 */
const MORPH = { duration: 0.6, ease: easeOutSoft };

type Geo = Map<string, { start: number; len: number }>;

function geometry(segments: readonly DonutSegment[]): Geo {
  const total = segments.reduce((sum, s) => sum + Math.max(0, s.value), 0);
  const out: Geo = new Map();
  let offset = 0;
  for (const s of segments) {
    const len = total > 0 ? (Math.max(0, s.value) / total) * C : 0;
    out.set(s.key, { start: offset, len });
    offset += len;
  }
  return out;
}

/** 兩組幾何之間插值；新出現的段從自己的起點、長度 0 長出來，拿掉的段直接消失 */
function lerpGeo(from: Geo, to: Geo, t: number): Geo {
  const out: Geo = new Map();
  for (const [key, b] of to) {
    const a = from.get(key) ?? { start: b.start, len: 0 };
    out.set(key, { start: a.start + (b.start - a.start) * t, len: a.len + (b.len - a.len) * t });
  }
  return out;
}

const geoKey = (g: Geo) => [...g].map(([k, v]) => `${k}:${v.start.toFixed(3)}:${v.len.toFixed(3)}`).join('|');

/**
 * 甜甜圈圖。手畫 SVG：每一段是同一個圓的 stroke-dasharray，從 12 點鐘方向順時針排。
 *
 * 圖本身只給滑鼠／觸控點（報讀器與鍵盤走旁邊的圖例按鈕，同一個 onSelect），
 * 所以 SVG 整個 aria-hidden，外層一個 role=img 念整體比例。
 *
 * 動畫：
 * - 第一次掛上：整體進度 0→1 掃一圈，每一段在這一圈裡畫出自己那一份（掃到哪、畫到哪）
 * - 之後輪詢或切換視角：只把各段的起點與長度平滑過渡到新比例，不重掃
 * - 選中段：線寬用 springSnap 加粗（motion 驅動 CSS 變數 `--seg-w`；直接動 strokeWidth
 *   會寫成 SVG 屬性，被 `.wb-donut-seg` 的 CSS 蓋掉）；淡化走 CSS 160ms
 * - 減少動態效果／測試環境：直接畫出整圈，資料變了直接換
 */
export default function Donut({ segments, selected, onSelect, children, label }: Props) {
  const reduce = useReducedMotion();
  const still = Boolean(reduce) || import.meta.env.MODE === 'test';
  const gap = segments.length > 1 ? GAP : 0;

  // 整體掃描進度：只在掛上時跑一次
  const [sweep, setSweep] = useState(still ? 1 : 0);
  useEffect(() => {
    if (still) {
      setSweep(1);
      return;
    }
    setSweep(0);
    const controls = animate(0, 1, { ...SWEEP, onUpdate: setSweep });
    return () => controls.stop();
    // 只在掛上時掃；之後切換「減少動態效果」也不重掃
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 各段幾何：資料變了，從「目前畫著的樣子」過渡到新比例
  const target = geometry(segments);
  const targetKey = geoKey(target);
  const [geo, setGeo] = useState<Geo>(target);
  const shown = useRef<Geo>(target);
  useEffect(() => {
    const from = shown.current;
    const to = geometry(segments);
    if (geoKey(from) === targetKey) return;
    if (still) {
      shown.current = to;
      setGeo(to);
      return;
    }
    const controls = animate(0, 1, {
      ...MORPH,
      onUpdate: (t) => {
        const g = lerpGeo(from, to, t);
        shown.current = g;
        setGeo(g);
      },
    });
    return () => controls.stop();
    // targetKey 已經涵蓋 segments 的幾何
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, still]);

  const head = sweep * C;

  return (
    <div className="wb-donut" role="img" aria-label={label}>
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle className="wb-donut-track" cx="50" cy="50" r={R} />
        <g transform="rotate(-90 50 50)">
        {segments.map((s) => {
          const g = geo.get(s.key) ?? target.get(s.key)!;
          const on = selected === s.key;
          const dim = selected !== null && !on;
          const from = g.start + gap / 2;
          // 掃描頭走到哪，這一段就畫到哪（不超過自己的長度）
          const visible = Math.max(0, Math.min(g.len - gap, head - from));
          return (
            <motion.circle
              key={s.key}
              className={`wb-donut-seg${on ? ' is-on' : ''}${dim ? ' is-dim' : ''}`}
              cx="50"
              cy="50"
              r={R}
              stroke={s.color}
              strokeDasharray={`${visible} ${C - visible}`}
              strokeDashoffset={-from}
              initial={false}
              animate={{ '--seg-w': on ? SEG_W_ON : SEG_W } as Record<string, number>}
              whileHover={{ '--seg-w': SEG_W_ON } as Record<string, number>}
              transition={springSnap}
              onClick={() => onSelect(on ? null : s.key)}
            >
              <title>{s.label}</title>
            </motion.circle>
          );
        })}
        </g>
      </svg>
      {children && <div className="wb-donut-center">{children}</div>}
    </div>
  );
}

/** 圓心數字第一次出現時從 0 數上來（跟掃圈同時起跑） */
const COUNT_UP = { duration: 0.6, ease: easeOutSoft, delay: SWEEP.delay };

interface CountProps {
  value: number;
  /** 金額格式（呼叫端從 format.ts 給，例如 twdMoney） */
  format: (n: number) => string;
  className?: string;
}

/**
 * 甜甜圈圓心的數字：**只有第一次掛上**從 0 數到值。之後值變了（換類別、輪詢）直接換 ——
 * 換類別是另一個量，從上一類的金額滾過去會像金額在變。
 * 減少動態效果與測試環境直接寫終值。
 */
export function DonutCount({ value, format, className }: CountProps) {
  const reduce = useReducedMotion();
  const still = Boolean(reduce) || import.meta.env.MODE === 'test';
  const [shown, setShown] = useState(0);
  const [counting, setCounting] = useState(!still);
  const first = useRef(value);

  useEffect(() => {
    if (still) return;
    const controls = animate(0, first.current, {
      ...COUNT_UP,
      onUpdate: setShown,
      onComplete: () => setCounting(false),
    });
    return () => controls.stop();
    // 只在掛上時數一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 數到一半值就換了（使用者點了別類、輪詢）：不追著滾，直接寫新值
  useEffect(() => {
    if (value !== first.current) setCounting(false);
  }, [value]);

  return <span className={className}>{format(counting && !still ? shown : value)}</span>;
}
