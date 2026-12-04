import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from 'react';
import Modal from '../Modal';
import { AVATAR_PX } from '../../displayName';

/**
 * 換頭貼的裁切視窗：圓形取景框，拖曳移動照片、滑桿／滾輪／鍵盤縮放，按「使用這張」
 * 才裁成 160px 的正方形交出去（取消就什麼都不改）。
 *
 * 照片永遠蓋滿取景框（不會露出空白角落）：縮放下限是「短邊剛好等於框」，移動時夾住邊界。
 * 鍵盤：方向鍵移動、+／- 縮放（焦點在取景框上）。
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

interface Box {
  /** 圖片左上角相對取景框左上角的位置（px） */
  x: number;
  y: number;
  /** 縮放倍率（1 = 短邊剛好蓋滿取景框） */
  zoom: number;
}

export default function AvatarCropper({ src, onCancel, onDone }: Props) {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [box, setBox] = useState<Box>({ x: 0, y: 0, zoom: 1 });
  const viewRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState(VIEW);
  const drag = useRef<{ id: number; sx: number; sy: number; bx: number; by: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  // 取景框實際邊長（手機上可能比 280 小）
  useEffect(() => {
    const el = viewRef.current;
    if (!el) return;
    const measure = () => setView(el.clientWidth || VIEW);
    measure();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);

  useEffect(() => {
    const el = new Image();
    el.onload = () => setImg(el);
    el.onerror = () => setError('這張圖片讀不出來，請換一張。');
    el.src = src;
  }, [src]);

  /** 縮放 1 倍時，圖片要放大幾倍才剛好蓋滿取景框 */
  const base = img ? view / Math.min(img.naturalWidth, img.naturalHeight) : 1;

  /** 夾住位置：圖片永遠蓋滿取景框 */
  const clamp = useCallback(
    (b: Box): Box => {
      if (!img) return b;
      const s = base * b.zoom;
      const w = img.naturalWidth * s;
      const h = img.naturalHeight * s;
      return {
        zoom: b.zoom,
        x: Math.min(0, Math.max(view - w, b.x)),
        y: Math.min(0, Math.max(view - h, b.y)),
      };
    },
    [img, base, view],
  );

  // 一開始置中
  useEffect(() => {
    if (!img) return;
    const s = base;
    setBox({ zoom: 1, x: (view - img.naturalWidth * s) / 2, y: (view - img.naturalHeight * s) / 2 });
  }, [img, base, view]);

  /** 以取景框中心為準縮放（中心那一點不動） */
  const zoomTo = (next: number) => {
    setBox((b) => {
      const z = Math.min(MAX_ZOOM, Math.max(1, next));
      const s0 = base * b.zoom;
      const s1 = base * z;
      const c = view / 2;
      const u = (c - b.x) / s0;
      const v = (c - b.y) / s0;
      return clamp({ zoom: z, x: c - u * s1, y: c - v * s1 });
    });
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, bx: box.x, by: box.y };
    setDragging(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    setBox((b) => clamp({ ...b, x: d.bx + e.clientX - d.sx, y: d.by + e.clientY - d.sy }));
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === e.pointerId) {
      drag.current = null;
      setDragging(false);
    }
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

  /** 把取景框裡看得到的那一塊畫成 160px 的 JPEG */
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
    ctx.drawImage(img, -box.x / s, -box.y / s, view / s, view / s, 0, 0, AVATAR_PX, AVATAR_PX);
    onDone(canvas.toDataURL('image/jpeg', 0.88));
  };

  const s = base * box.zoom;
  return (
    <Modal
      title="調整頭貼"
      description="拖曳照片調整位置，用下面的滑桿放大縮小。"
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
      <div className="av-crop">
        {error ? (
          <p className="notice err" role="alert">
            {error}
          </p>
        ) : (
          <>
            <div
              ref={viewRef}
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
