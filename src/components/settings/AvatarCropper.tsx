import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type WheelEvent } from 'react';
import Modal from '../Modal';
import { AVATAR_PX } from '../../displayName';
import { useIsMobile } from '../../hooks/useMediaQuery';

/**
 * 換頭貼的裁切視窗：圓形取景框，拖曳移動照片、滑桿／滾輪／鍵盤縮放，按「使用這張」
 * 才裁成 160px 的正方形交出去（取消就什麼都不改）。
 *
 * 照片永遠蓋滿圓框（不會露出空白角落）：縮放下限是「短邊剛好等於圓框」，移動時夾住邊界。
 * 桌機的圓框剛好切到取景框四邊；手機往內縮一圈，圓外看得到壓暗的照片，知道還能往哪拖。
 * 觸控：一指拖、兩指捏合。鍵盤：方向鍵移動、+／- 縮放（焦點在取景框上）。
 */
interface Props {
  /** 選好的圖片（object URL） */
  src: string;
  onCancel: () => void;
  /** 裁好的 JPEG data URL */
  onDone: (dataUrl: string) => void;
}

/** 取景框邊長（CSS px）；手機窄的時候縮 */
const VIEW = 280;
const MAX_ZOOM = 4;
/** 手機：圓框離取景框邊緣多遠（px），跟 mx/settings.css 的 .av-crop-ring 同值 */
const MOBILE_INSET = 16;

interface Point {
  x: number;
  y: number;
}

interface Box {
  /** 圖片左上角相對取景框左上角的位置（px） */
  x: number;
  y: number;
  /** 縮放倍率（1 = 短邊剛好蓋滿圓框） */
  zoom: number;
}

export default function AvatarCropper({ src, onCancel, onDone }: Props) {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [box, setBox] = useState<Box>({ x: 0, y: 0, zoom: 1 });
  // 節點用 state 收：內容在對話框的 Portal 裡，第二輪 render 才掛上，物件 ref 在 effect 跑的時候還是空的
  const [viewNode, setViewNode] = useState<HTMLDivElement | null>(null);
  const [cropNode, setCropNode] = useState<HTMLDivElement | null>(null);
  const [view, setView] = useState(VIEW);
  const isMobile = useIsMobile();
  // 手勢進行中要讀「此刻」的位置，等下一次 render 才拿得到的值會慢一格
  const boxRef = useRef(box);
  boxRef.current = box;
  /** 按著的手指（最多兩指），與這一段手勢的起點：照片位置、兩指中點、兩指距離 */
  const fingers = useRef(new Map<number, Point>());
  const start = useRef<{ box: Box; mid: Point; gap: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  // 取景框實際邊長（手機上可能比 280 小）
  useEffect(() => {
    const el = viewNode;
    if (!el) return;
    const measure = () => setView(el.clientWidth || VIEW);
    measure();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [viewNode]);

  useEffect(() => {
    const el = new Image();
    el.onload = () => setImg(el);
    el.onerror = () => setError('這張圖片讀不出來，請換一張。');
    el.src = src;
  }, [src]);

  // 手機上面板往下拉會關掉，照片往下拖也是往下拉：取景框與縮放列上的手勢不交給面板
  useEffect(() => {
    const el = cropNode;
    if (!el) return;
    const keep = (e: Event) => e.stopPropagation();
    el.addEventListener('touchstart', keep, { passive: true });
    return () => el.removeEventListener('touchstart', keep);
  }, [cropNode]);

  const inset = isMobile ? MOBILE_INSET : 0;
  /** 圓框的直徑：最後裁下來的就是它的外接正方形 */
  const ring = view - inset * 2;

  /** 縮放 1 倍時，圖片要放大幾倍才剛好蓋滿圓框 */
  const base = img ? ring / Math.min(img.naturalWidth, img.naturalHeight) : 1;

  /** 夾住位置：圖片永遠蓋滿圓框 */
  const clamp = useCallback(
    (b: Box): Box => {
      if (!img) return b;
      const s = base * b.zoom;
      const w = img.naturalWidth * s;
      const h = img.naturalHeight * s;
      return {
        zoom: b.zoom,
        x: Math.min(inset, Math.max(view - inset - w, b.x)),
        y: Math.min(inset, Math.max(view - inset - h, b.y)),
      };
    },
    [img, base, view, inset],
  );

  // 一開始置中
  useEffect(() => {
    if (!img) return;
    const s = base;
    setBox({ zoom: 1, x: (view - img.naturalWidth * s) / 2, y: (view - img.naturalHeight * s) / 2 });
  }, [img, base, view]);

  /** 縮放到 `next`，原本在 `from` 的那一點移到 `to`（單純縮放時兩者相同，那一點就不動） */
  const place = (b: Box, next: number, from: Point, to: Point): Box => {
    const z = Math.min(MAX_ZOOM, Math.max(1, next));
    const s0 = base * b.zoom;
    const s1 = base * z;
    return clamp({ zoom: z, x: to.x - ((from.x - b.x) / s0) * s1, y: to.y - ((from.y - b.y) / s0) * s1 });
  };

  /** 以取景框中心為準縮放（中心那一點不動） */
  const zoomTo = (next: number) => {
    const c = { x: view / 2, y: view / 2 };
    setBox((b) => place(b, next, c, c));
  };

  /** 目前按著的手指：中點（相對取景框）與距離。一指時中點就是那一指、距離 0 */
  const grip = () => {
    const rect = viewNode!.getBoundingClientRect();
    const pts = [...fingers.current.values()];
    const [a, b = a] = pts as [Point, Point?];
    return {
      mid: { x: (a.x + b!.x) / 2 - rect.left, y: (a.y + b!.y) / 2 - rect.top },
      gap: Math.hypot(a.x - b!.x, a.y - b!.y),
    };
  };
  /** 手指多一根或少一根：從目前的位置重新起算，照片不會跳 */
  const regrip = () => {
    start.current = fingers.current.size ? { box: boxRef.current, ...grip() } : null;
    setDragging(fingers.current.size > 0);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || fingers.current.size >= 2) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    regrip();
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const from = start.current;
    if (!from || !fingers.current.has(e.pointerId)) return;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const now = grip();
    const zoom = from.gap > 0 ? (from.box.zoom * now.gap) / from.gap : from.box.zoom;
    boxRef.current = place(from.box, zoom, from.mid, now.mid);
    setBox(boxRef.current);
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (fingers.current.delete(e.pointerId)) regrip();
  };
  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    zoomTo(box.zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08));
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 30 : 8;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [step, 0],
      ArrowRight: [-step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
    };
    if (moves[e.key]) {
      const [dx, dy] = moves[e.key]!;
      setBox((b) => clamp({ ...b, x: b.x + dx, y: b.y + dy }));
    } else if (e.key === '+' || e.key === '=') zoomTo(box.zoom * 1.15);
    else if (e.key === '-') zoomTo(box.zoom / 1.15);
    else return;
    e.preventDefault();
  };

  /** 把圓框外接正方形裡的那一塊畫成 160px 的 JPEG */
  const confirm = () => {
    if (!img) return;
    const s = base * box.zoom;
    const canvas = document.createElement('canvas');
    canvas.width = AVATAR_PX;
    canvas.height = AVATAR_PX;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setError('這台電腦不能處理圖片。');
      return;
    }
    // 透明背景的 PNG 轉成 JPEG 會變黑：先鋪白底
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, AVATAR_PX, AVATAR_PX);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (inset - box.x) / s, (inset - box.y) / s, ring / s, ring / s, 0, 0, AVATAR_PX, AVATAR_PX);
    onDone(canvas.toDataURL('image/jpeg', 0.88));
  };

  const s = base * box.zoom;
  return (
    <Modal
      title="調整頭貼"
      description={isMobile ? '拖曳移動，兩指縮放。' : '拖曳照片調整位置，用下面的滑桿放大縮小。'}
      maxWidth={400}
      className="av-crop-modal"
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="btn" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="btn primary" disabled={!img} onClick={confirm}>
            使用這張
          </button>
        </>
      }
    >
      <div
        className="av-crop"
        ref={setCropNode}
        onPointerDown={isMobile && !error ? (e) => e.stopPropagation() : undefined}
      >
        {error ? (
          <p className="notice err" role="alert">
            {error}
          </p>
        ) : (
          <>
            <div
              ref={setViewNode}
              className={`av-crop-view${dragging ? ' is-dragging' : ''}`}
              role="group"
              aria-label="取景框：方向鍵移動照片，＋／－ 放大縮小"
              tabIndex={0}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onWheel={onWheel}
              onKeyDown={onKeyDown}
            >
              {img && (
                <img
                  src={src}
                  alt=""
                  draggable={false}
                  style={{
                    width: img.naturalWidth * s,
                    height: img.naturalHeight * s,
                    transform: `translate(${box.x}px, ${box.y}px)`,
                  }}
                />
              )}
              <span className="av-crop-ring" aria-hidden="true" />
            </div>
            <div className="av-crop-zoom">
              <button type="button" className="av-crop-zbtn" aria-label="縮小" onClick={() => zoomTo(box.zoom / 1.15)}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 12h12" />
                </svg>
              </button>
              <input
                type="range"
                min={1}
                max={MAX_ZOOM}
                style={{ '--at': (box.zoom - 1) / (MAX_ZOOM - 1) } as CSSProperties}
                step={0.01}
                value={box.zoom}
                aria-label="放大倍率"
                onChange={(e) => zoomTo(Number(e.target.value))}
              />
              <button type="button" className="av-crop-zbtn" aria-label="放大" onClick={() => zoomTo(box.zoom * 1.15)}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 12h12M12 6v12" />
                </svg>
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
