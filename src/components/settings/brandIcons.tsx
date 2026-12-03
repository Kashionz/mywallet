import { useId, type JSX } from 'react';

/**
 * 券商／服務的品牌圖示：照各家標誌重畫的扁平版（只用實色、不用漸層，轉角略圓），
 * 放在設定頁的狀態卡與券商分頁上，一眼認得是哪一家。顏色走 16-settings.css 的
 * `--bi-*`（深色模式換亮一點的版本），這裡不寫死。
 *
 * 只是識別用的小圖示，名稱另外有文字，所以一律 aria-hidden。
 */
export type Brand = 'sinopac' | 'fubon' | 'binance' | 'tdcc';

interface Mark {
  viewBox: string;
  /** 圖形本體；有挖空的圖收到這一個圖示自己的 mask id */
  body: (maskId: string) => JSX.Element;
  /** 挖空的那道縫（黑色粗線，在 0–48 的格子裡） */
  cut?: string;
}

const MARKS: Record<Brand, Mark> = {
  // 永豐：紅色圓盤＋白色方塊字紋
  sinopac: {
    viewBox: '0 0 48 48',
    body: () => (
      <>
        <circle className="bi-a" cx="24" cy="24" r="24" />
        <g className="bi-w" strokeWidth="0.9" strokeLinejoin="round">
          <path d="M5.3 25.3H16V36h-5.3v-5.3H5.3Z" />
          <path d="M26.7 8.7h6v6h-6Z" />
          <path d="M6.7 14.7h20V36h-5.4V20H6.7Z" />
          <path d="M32 20h12v5.3h-6.7V36H32Z" />
        </g>
      </>
    ),
  },
  // 富邦：FB 字母組合，左半方角（藍）、右半弧角（綠）
  fubon: {
    viewBox: '-12 8 635 635',
    body: () => (
      <>
        <path
          className="bi-a"
          d="M20 615V170A150 150 0 0 1 170 20h42v87h-27a77 77 0 0 0-77 77v343h104V365h178v90h-90v160Z"
        />
        <path
          className="bi-b"
          d="M300 20h277v242q0 33-19 53 37 50 37 115a185 185 0 0 1-205 185v-85a115 115 0 0 0 115-110q0-63-50-103 35-27 35-67V110H390v162H212v-89h88Z"
        />
      </>
    ),
  },
  // 幣安：中間一顆菱形、左右兩顆、上下兩道折角
  binance: {
    viewBox: '0 0 48 48',
    body: () => (
      <g className="bi-a" strokeWidth="1.2" strokeLinejoin="round">
        <path d="M24 19.2 28.8 24 24 28.8 19.2 24Z" />
        <path d="M6 18.8 11.2 24 6 29.2.8 24Z" />
        <path d="M42 18.8 47.2 24 42 29.2 36.8 24Z" />
        <path d="M24 1.2 38.4 15.6 33.2 20.8 24 11.6 14.8 20.8 9.6 15.6Z" />
        <path d="M24 46.8 38.4 32.4 33.2 27.2 24 36.4 14.8 27.2 9.6 32.4Z" />
      </g>
    ),
  },
  // 集保：藍綠兩色的漩渦圓（太極的旋轉）。藍色大圓裡有一道從左邊切進來、往中間捲的縫
  //（用 mask 挖空，縫裡露出底色）；綠色是底部一彎，下厚、往兩端收尖
  tdcc: {
    viewBox: '0 0 48 48',
    body: (maskId) => (
      <>
        <path className="bi-b" d="M3.18 31.11A22 22 0 1 0 36.66 6.01A21 21 0 1 1 3.18 31.11Z" />
        <path className="bi-a" mask={`url(#${maskId})`} d="M2.1 21.93A22 22 0 0 1 28.14 2.39A19 19 0 1 1 2.1 21.93Z" />
      </>
    ),
    cut: 'M2.5 27.5C6 33.5 14 37.5 21 35.8c4-1 6.4-4 7.6-7.4 1.8-5-1.2-12.6-6.6-12.6-4.6 0-6 5.2-2.6 7.2',
  },
};

export function BrandIcon({ brand, className }: { brand: Brand; className?: string }) {
  const m = MARKS[brand];
  // 同一頁可能有好幾個（狀態卡＋分頁），mask 的 id 要各自不同
  const maskId = `bi-cut-${useId().replace(/:/g, '')}`;
  return (
    <svg className={`brand-ico brand-ico--${brand}${className ? ` ${className}` : ''}`} viewBox={m.viewBox} aria-hidden="true">
      {m.cut && (
        <defs>
          <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="48" height="48">
            <rect width="48" height="48" fill="#fff" />
            <path d={m.cut} fill="none" stroke="#000" strokeWidth="3.4" strokeLinecap="round" />
          </mask>
        </defs>
      )}
      {m.body(maskId)}
    </svg>
  );
}
