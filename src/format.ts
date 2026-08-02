const twd = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 0 });
const twd2 = new Intl.NumberFormat('zh-TW', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export const money = (n: number | null | undefined): string =>
  n === null || n === undefined || Number.isNaN(n) ? '—' : twd.format(Math.round(n));

export const money2 = (n: number | null | undefined): string =>
  n === null || n === undefined || Number.isNaN(n) ? '—' : twd2.format(n);

export const price = (n: number | null | undefined): string => {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  return n.toLocaleString('zh-TW', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

export const signed = (n: number | null | undefined): string => {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  const s = money(Math.abs(n));
  if (Math.round(n) === 0) return s;
  return `${n > 0 ? '+' : '−'}${s}`;
};

export const pct = (n: number | null | undefined): string => {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(2)}%`;
};

/**
 * 附在金額後面的括號百分比，例如 `(+8.82%)`。
 *
 * 損益的主角是金額，百分比是註解，所以用括號括起來並搭配 `.pct-in` 降一級字。
 * 沒有數值時回傳空字串，讓呼叫端什麼都不用畫。
 */
export const pctParen = (n: number | null | undefined): string => {
  if (n === null || n === undefined || Number.isNaN(n)) return '';
  return `(${pct(n)})`;
};

/** 台股習慣：漲紅、跌綠 */
export const trendClass = (n: number | null | undefined): string => {
  if (n === null || n === undefined || Number.isNaN(n) || Math.abs(n) < 1e-9) return 'flat';
  return n > 0 ? 'up' : 'down';
};

export const sheetLabel = (shares: number): string => {
  const lots = Math.floor(shares / 1000);
  const odd = Math.round(shares % 1000);
  if (lots && odd) return `${lots} 張 ${odd} 股`;
  if (lots) return `${lots} 張`;
  return `${odd} 股`;
};

/** 把秒數講成人話：90 → 「1.5 分鐘」、1800 → 「30 分鐘」 */
export const intervalLabel = (seconds: number): string => {
  if (seconds >= 3600) {
    const h = seconds / 3600;
    return `${Number.isInteger(h) ? h : h.toFixed(1)} 小時`;
  }
  if (seconds >= 60) {
    const m = seconds / 60;
    return `${Number.isInteger(m) ? m : m.toFixed(1)} 分鐘`;
  }
  return `${seconds} 秒`;
};

export const timeAgo = (ts: number): string => {
  const diff = Math.max(0, Date.now() / 1000 - ts);
  if (diff < 60) return `${Math.floor(diff)} 秒前`;
  if (diff < 3600) return `${Math.floor(diff / 60)} 分鐘前`;
  return `${Math.floor(diff / 3600)} 小時前`;
};

/**
 * 雲端回來的 ISO 時間戳（帶時區）轉成「08/02 13:30」。
 *
 * 橫幅上要寫「數字停在什麼時候」，寫相對時間（「3 小時前」）在這裡是錯的 ——
 * 使用者要判斷的是「那是不是收盤時間」，絕對時刻才回答得了。
 */
export const isoStamp = (iso: string | null | undefined): string => {
  if (!iso) return '未知時間';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '未知時間';
  return d.toLocaleString('zh-TW', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
};
