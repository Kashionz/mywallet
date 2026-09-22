/**
 * jsdom 沒有 `window.matchMedia`，也沒有版面寬度。這裡用一個假的視窗寬度
 * 去評估 media query，讓 `useIsMobile()`（`(max-width: 720px)`）與 App 的
 * 側邊欄收合（`(max-width: 1040px)`）在測試裡有確定的答案。
 *
 * ```ts
 * import { mockViewport } from '../../test/viewport';
 *
 * beforeEach(() => mockViewport('mobile'));
 * ```
 *
 * 再呼叫一次會換寬度，並對已註冊的 `change` 監聽者派發事件 —— 跟真的瀏覽器
 * 縮放視窗一樣，所以也能測「轉成手機版面」這種切換。
 */

export type ViewportKind = 'mobile' | 'desktop';

/** 跟 e2e 基準截圖同一組尺寸（設計稿：iPhone 14 與 1320 寬的桌機殼）。 */
export const VIEWPORTS: Record<ViewportKind, { width: number; height: number }> = {
  mobile: { width: 390, height: 844 },
  desktop: { width: 1320, height: 864 },
};

interface Entry {
  query: string;
  matches: boolean;
  listeners: Map<EventListenerOrEventListenerObject, (event: MediaQueryListEvent) => void>;
  list: MediaQueryList;
}

const MARK = Symbol.for('mywallet.viewportMock');

let width = VIEWPORTS.desktop.width;
const entries = new Set<Entry>();

/**
 * 只認 `(max-width: Npx)` / `(min-width: Npx)`（可用 `and` 串接）。其他特性
 * （prefers-color-scheme、hover…）一律不成立，等同「沒有偏好」。
 */
export function evaluateMediaQuery(query: string, atWidth = width): boolean {
  const parts = query
    .toLowerCase()
    .split(/\s+and\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
  return (
    parts.length > 0 &&
    parts.every((part) => {
      const m = /^\(\s*(max|min)-width\s*:\s*([\d.]+)px\s*\)$/.exec(part);
      if (!m) return false;
      return m[1] === 'max' ? atWidth <= Number(m[2]) : atWidth >= Number(m[2]);
    })
  );
}

function matchMedia(query: string): MediaQueryList {
  const entry: Entry = {
    query,
    matches: evaluateMediaQuery(query),
    listeners: new Map(),
    list: null as unknown as MediaQueryList,
  };
  const add = (type: string, listener: EventListenerOrEventListenerObject | null) => {
    if (type !== 'change' || !listener || entry.listeners.has(listener)) return;
    entry.listeners.set(listener, (event) =>
      typeof listener === 'function' ? listener(event) : listener.handleEvent(event),
    );
  };
  const remove = (type: string, listener: EventListenerOrEventListenerObject | null) => {
    if (type === 'change' && listener) entry.listeners.delete(listener);
  };
  entry.list = {
    get matches() {
      return entry.matches;
    },
    media: query,
    onchange: null,
    addListener: (listener: EventListener | null) => add('change', listener),
    removeListener: (listener: EventListener | null) => remove('change', listener),
    addEventListener: add,
    removeEventListener: remove,
    dispatchEvent: () => false,
  } as unknown as MediaQueryList;
  entries.add(entry);
  return entry.list;
}

const isInstalled = (): boolean =>
  typeof window.matchMedia === 'function' && MARK in (window.matchMedia as object);

/** 換上假的 matchMedia（會蓋掉 spec 自己塞的 stub），預設桌機寬度。 */
export function installMatchMedia(kind: ViewportKind = 'desktop'): void {
  width = VIEWPORTS[kind].width;
  entries.clear();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: Object.assign(matchMedia, { [MARK]: true }),
  });
}

/**
 * 切到手機或桌機寬度，同時設定 `innerWidth` / `innerHeight`。
 * 已建立的 MediaQueryList 會重新評估，結果有變的就派發 `change`。
 */
export function mockViewport(kind: ViewportKind): { width: number; height: number } {
  if (!isInstalled()) installMatchMedia(kind);
  const size = VIEWPORTS[kind];
  width = size.width;
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: size.width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: size.height });

  for (const entry of entries) {
    const next = evaluateMediaQuery(entry.query);
    if (next === entry.matches) continue;
    entry.matches = next;
    const event = { matches: next, media: entry.query } as MediaQueryListEvent;
    entry.list.onchange?.call(entry.list, event);
    for (const listener of entry.listeners.values()) listener(event);
  }
  return { ...size };
}
