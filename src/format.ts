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

/**
 * 股價：小數位數跟著台股跳動單位走，而不是一律兩位 ——
 * 股票 ≥500 整數（1,180）、50–500 一位（205.0、68.5）、<50 兩位（32.15）；
 * ETF 跳動單位是 0.01／0.05，一律兩位（198.05 不能被四捨五入成 198.1）。
 * 持股表是等寬字右對齊，同一檔每天的位數要固定，所以看價位不看數值本身。
 */
export const stockPrice = (n: number | null | undefined, isEtf = false): string => {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  const digits = isEtf ? 2 : n >= 500 ? 0 : n >= 50 ? 1 : 2;
  return n.toLocaleString('zh-TW', { minimumFractionDigits: digits, maximumFractionDigits: digits });
};

/**
 * 原幣金額，全 App 同一個規則：台幣整數（`18,000`）；外幣兩位小數，前面加幣別
 * （`USD 12.50`）—— 不寫幣別的話 12.50 會被當成台幣，四捨五入成整數又會讓同一筆
 * 美元還款在流水寫 `USD −12.50`、在負債頁寫 `USD −13`。
 *
 * - `signed`：帶正負號（U+2212；外幣絕對值 < 0.005 視為 0，不帶號）。
 * - `code: false`：不寫幣別（畫面上已經講了是哪個幣別，例如帳戶頁）。
 */
export function ccyAmount(
  n: number | null | undefined,
  currency: string | null | undefined,
  { signed: withSign = false, code = true }: { signed?: boolean; code?: boolean } = {},
): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  const ccy = (currency || 'TWD').toUpperCase();
  if (ccy === 'TWD') return withSign ? signed(n) : money(n);
  const zero = Math.abs(n) < 0.005;
  const body = withSign ? `${zero ? '' : n > 0 ? '+' : '−'}${money2(zero ? 0 : Math.abs(n))}` : money2(n);
  return code ? `${ccy} ${body}` : body;
}

/**
 * 代號是不是 ETF：`00` 開頭（跟後端 `fees.py` 的證交稅判斷同一條）。
 * 持股列有後端算好的 `isEtf`；交易紀錄只有代號，用這個。
 */
export const isEtfSymbol = (symbol: string | null | undefined): boolean => /^00/.test(symbol ?? '');

/** 均價：最多一位小數（1,080、236、68.5） */
export const avgPrice = (n: number | null | undefined): string => {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  return n.toLocaleString('zh-TW', { maximumFractionDigits: 1 });
};

/** 0..1 的比例 → 「31.1%」 */
export const ratioPct = (ratio: number | null | undefined, digits = 1): string =>
  ratio === null || ratio === undefined || Number.isNaN(ratio) ? '—' : `${(ratio * 100).toFixed(digits)}%`;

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

/**
 * 股數顯示：只有剛好整千（整數張）才寫「N 張」，其餘一律寫總股數。
 *
 * 例：7000 →「7 張」；7335 →「7,335 股」（不再拆成「7 張 335 股」）。
 */
export const sheetLabel = (shares: number): string => {
  if (shares === null || shares === undefined || Number.isNaN(shares)) return '—';
  const n = Math.round(shares);
  if (n >= 1000 && n % 1000 === 0) return `${n / 1000} 張`;
  return `${n.toLocaleString('zh-TW')} 股`;
};

/**
 * 顯示用報價單位：現在一律「1 外幣」。
 * 保留 export，避免舊 HMR／快取仍呼叫 `fxQuoteUnit` 時炸掉。
 */
export const fxQuoteUnit = (_currency?: string): number => 1;

/** 與 rate 相同（不再 ×100）；保留給舊呼叫端。 */
export const fxRateQuoted = (_currency: string, ratePerUnit: number): number => ratePerUnit;

/**
 * 市價／成交匯率顯示：**只回數字**，意義一律「1 外幣 = x 台幣」。
 * 日圓也是 1 JPY（如 0.208），不再用每 100 圓。
 * 內部 `rate` 仍是 1 外幣 = N 台幣，市值計算不要改。
 */
export const formatFxRateToTwd = (
  currency: string,
  ratePerUnit: number | null | undefined,
): string => {
  if (ratePerUnit === null || ratePerUnit === undefined || Number.isNaN(ratePerUnit)) {
    return '—';
  }
  if (String(currency || '').toUpperCase() === 'TWD') return '—';
  return ratePerUnit.toFixed(3);
};

/** 說明句仍可寫完整；數字與 formatFxRateToTwd 相同 */
export const formatFxRateToTwdLabel = (
  currency: string,
  ratePerUnit: number | null | undefined,
): string => {
  if (ratePerUnit === null || ratePerUnit === undefined || Number.isNaN(ratePerUnit)) {
    return '—';
  }
  const ccy = String(currency || '').toUpperCase() || '???';
  if (ccy === 'TWD') return '1 TWD = 1 TWD';
  return `1 ${ccy} = ${formatFxRateToTwd(ccy, ratePerUnit)} TWD`;
};

/**
 * 換匯成交／試算：**只回數字**（有台幣時為「1 外幣 = x 台幣」）。
 *
 * `toPerFrom` = 每 1 單位 from 換到多少 to（後端 raw rate）。
 * 例：100000 TWD → 480769 JPY → `0.208`（不是 4.80769）。
 */
export const formatCrossRate = (
  fromCcy: string,
  toCcy: string,
  toPerFrom: number | null | undefined,
): string => {
  if (toPerFrom === null || toPerFrom === undefined || Number.isNaN(toPerFrom) || toPerFrom <= 0) {
    return '—';
  }
  const from = String(fromCcy || '').toUpperCase();
  const to = String(toCcy || '').toUpperCase();

  // TWD → 外幣：toPerFrom = 外幣／台幣 → 取倒數得 台幣／1 外幣
  if (from === 'TWD' && to !== 'TWD') {
    return (1 / toPerFrom).toFixed(3);
  }
  // 外幣 → TWD：toPerFrom 已是 台幣／1 外幣
  if (to === 'TWD' && from !== 'TWD') {
    return toPerFrom.toFixed(3);
  }

  // 兩種都是外幣：to／from
  return toPerFrom.toFixed(3);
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
