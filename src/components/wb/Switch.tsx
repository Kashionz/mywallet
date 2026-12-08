import { animate, motion, useMotionValue, useReducedMotion, useTransform } from 'motion/react';
import { useLayoutEffect, useRef, useState } from 'react';
import { springSnap } from '../../motion';

interface Props {
  checked: boolean;
  /** 無障礙名稱，例如「薪資 啟用狀態」 */
  label: string;
  /** 開關右邊的字；預設 啟用／停用 */
  onText?: string;
  offText?: string;
  /** 省略 = 唯讀（只顯示狀態） */
  onChange?: (next: boolean) => void;
  disabled?: boolean;
  title?: string;
}

/* 軌 34×19、鈕 15×15、四周留 2px（跟 03-shell.css 的 .wb-switch 對得上） */
const TRACK = 34;
const PAD = 2;
const KNOB = 15;
/** 按住時圓鈕往軌道中間長出去的寬度 */
const GROW = 4;
/** 按住時圓鈕壓扁的比例 */
const SQUASH_Y = 0.88;
/** 圓鈕最窄不小於這個寬度（後緣回衝擠一下時的下限） */
const MIN_W = 11;
/*
 * 後緣：比 springSnap 軟、稍欠阻尼（ζ≈0.57）。前緣用 springSnap 先到底，後緣慢一點跟上 ——
 * 移動中圓鈕順著方向拉長到約 19px（1.25 倍）；後緣到位時往前衝約 2px，圓鈕被擠到約 13px
 * 再回正，看起來是「撞到底擠一下」而不是硬停。看得見的移動約 300ms 收完。
 * 只用在開關，所以不放進 motion.ts。
 */
const TRAIL = { type: 'spring', stiffness: 200, damping: 16 } as const;

const skipMotion = import.meta.env.MODE === 'test';

const clampLeft = (l: number) => Math.max(PAD, Math.min(l, TRACK - PAD - MIN_W));

/** 圓鈕左右兩條邊的目標位置（相對軌道左緣） */
function edges(checked: boolean, pressed: boolean): [number, number] {
  const l = checked ? TRACK - PAD - KNOB : PAD;
  const r = l + KNOB;
  if (!pressed) return [l, r];
  // 按住：往軌道中間長（關著往右長、開著往左長）
  return checked ? [l - GROW, r] : [l, r + GROW];
}

/**
 * 34×19 的開關，右邊跟著「啟用／停用」。role=switch。
 *
 * 圓鈕的左右兩條邊各用一組彈簧追目標（跟分段切換的 SegThumb 同一種液態做法）：前緣快、
 * 後緣慢，滑過去時拉長再收回；按住時變寬、稍微壓扁。系統「減少動態效果」時直接到位。
 */
export default function Switch({
  checked,
  label,
  onText = '啟用',
  offText = '停用',
  onChange,
  disabled = false,
  title,
}: Props) {
  const readOnly = !onChange;
  const interactive = !readOnly && !disabled;
  const reduce = useReducedMotion();
  const [pressed, setPressed] = useState(false);
  const squeezed = pressed && interactive;

  const [l0, r0] = edges(checked, false);
  const left = useMotionValue(l0);
  const right = useMotionValue(r0);
  const scaleY = useMotionValue(1);
  // 前緣往外衝會超出軌道：夾在軌道內，衝出去的那一點變成「擠」。兩個都直接讀 left／right，
  // 不讓 width 讀 x（衍生值再衍生，更新順序不保證，寬度會停在舊值）
  const x = useTransform(() => clampLeft(left.get()));
  const width = useTransform(() => Math.max(MIN_W, Math.min(right.get(), TRACK - PAD) - clampLeft(left.get())));
  const lastChecked = useRef(checked);

  useLayoutEffect(() => {
    const [l, r] = edges(checked, squeezed);
    const flipped = lastChecked.current !== checked;
    lastChecked.current = checked;
    if (reduce || skipMotion) {
      left.jump(l);
      right.jump(r);
      scaleY.jump(1);
      return;
    }
    if (flipped) {
      // 打開（往右）：右緣是前緣；關掉（往左）：左緣是前緣
      animate(right, r, checked ? springSnap : TRAIL);
      animate(left, l, checked ? TRAIL : springSnap);
    } else {
      animate(left, l, springSnap);
      animate(right, r, springSnap);
    }
    animate(scaleY, squeezed ? SQUASH_Y : 1, springSnap);
    // left／right／scaleY 是穩定的 MotionValue
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checked, squeezed, reduce]);

  const release = () => setPressed(false);

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="wb-switch"
      disabled={disabled || readOnly}
      data-readonly={readOnly || undefined}
      title={title}
      onClick={() => onChange?.(!checked)}
      onPointerDown={(e) => {
        if (interactive && e.button === 0) setPressed(true);
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onPointerLeave={release}
      onKeyDown={(e) => {
        // 空白鍵：按下去先壓住、放開才切換（跟原生按鈕一樣）
        if (interactive && e.key === ' ' && !e.repeat) setPressed(true);
      }}
      onKeyUp={(e) => {
        if (e.key === ' ') release();
      }}
      onBlur={release}
    >
      <span className="track" aria-hidden="true">
        <motion.span className="knob" style={{ x, width, scaleY }} />
      </span>
      <span className="txt">{checked ? onText : offText}</span>
    </button>
  );
}
