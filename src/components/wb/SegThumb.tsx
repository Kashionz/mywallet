import { animate, motion, useMotionValue, useReducedMotion, useTransform } from 'motion/react';
import { useLayoutEffect, useRef, useState } from 'react';

interface Props {
  /** 容器裡「選中的那一顆」的選擇器 */
  activeSelector: string;
  /** 選中的值；變了才移動 */
  dep: unknown;
}

/*
 * 前緣（移動方向那一邊）稍欠阻尼、最多 1px 的回衝，約 150ms 到位；後緣臨界阻尼、稍慢，
 * 約 220ms。兩邊不同步，移動中那片白底會微微拉長再收攏 —— 看得出「從哪裡滑到哪裡」，
 * 但不是卡通式的彈跳。跨最遠（手機子頁頭尾）時最多拉長到按鈕寬度的約 1.4 倍。
 */
const LEAD = { type: 'spring', stiffness: 1400, damping: 70, mass: 1 } as const;
const TRAIL = { type: 'spring', stiffness: 900, damping: 60, mass: 1 } as const;

/**
 * 分段切換（藥丸、表單的兩／三段、手機子頁）選中片的白底，會滑到新的位置。放在容器的
 * 第一個子元素，容器就是它的 parentElement —— 不從外面傳 ref：子元件的 layout effect
 * 比父層的 ref 先跑，那時 ref 還是 null。
 *
 * 左右兩條邊各自用彈簧追目標（液態效果）。第一次出現、容器改尺寸、系統「減少動態效果」
 * 時直接定位不動畫。量不到尺寸（jsdom、還沒排版）時不接手：容器不加 `.has-thumb`，
 * 選中那顆照原本的 CSS 畫白底。
 */
export default function SegThumb({ activeSelector, dep }: Props) {
  const reduce = useReducedMotion();
  const self = useRef<HTMLSpanElement>(null);
  const left = useMotionValue(0);
  const right = useMotionValue(0);
  const width = useTransform(() => right.get() - left.get());
  const [box, setBox] = useState<{ top: number; height: number } | null>(null);
  const placed = useRef(false);

  useLayoutEffect(() => {
    const container = self.current?.parentElement;
    if (!container) return;

    const measure = () => {
      const el = container.querySelector<HTMLElement>(activeSelector);
      if (!el || el.offsetWidth === 0) return null;
      return { l: el.offsetLeft, r: el.offsetLeft + el.offsetWidth, top: el.offsetTop, height: el.offsetHeight };
    };
    const sameBox = (m: { top: number; height: number }) =>
      setBox((b) => (b && b.top === m.top && b.height === m.height ? b : { top: m.top, height: m.height }));

    const jump = () => {
      const m = measure();
      if (!m) {
        placed.current = false;
        container.classList.remove('has-thumb');
        setBox(null);
        return;
      }
      left.jump(m.l);
      right.jump(m.r);
      sameBox(m);
      container.classList.add('has-thumb');
      placed.current = true;
    };

    const m = measure();
    if (!placed.current || !m || reduce) {
      jump();
    } else {
      // 往右：右緣是前緣；往左：左緣是前緣
      const toRight = m.l > left.get();
      animate(right, m.r, toRight ? LEAD : TRAIL);
      animate(left, m.l, toRight ? TRAIL : LEAD);
      sameBox(m);
    }

    // 容器改尺寸（視窗寬度、字型載入）：直接跟上，不動畫。ResizeObserver 一開始觀察就會
    // 先回報一次目前尺寸 —— 那一次不能 jump，否則剛開始的滑動當場被打斷
    let size = `${container.offsetWidth}x${container.offsetHeight}`;
    const ro =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            const next = `${container.offsetWidth}x${container.offsetHeight}`;
            if (next === size) return;
            size = next;
            jump();
          });
    ro?.observe(container);
    return () => ro?.disconnect();
    // left／right 是穩定的 MotionValue
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dep, activeSelector, reduce]);

  return (
    <motion.span
      ref={self}
      className="seg-thumb"
      aria-hidden="true"
      style={box ? { x: left, width, top: box.top, height: box.height } : { display: 'none' }}
    />
  );
}
