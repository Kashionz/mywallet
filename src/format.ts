const twd = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 0 });
const twd2 = new Intl.NumberFormat('zh-TW', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * 沒有數字（null／NaN）或不是有限數（±Infinity，例如除以 0 的比例）→ 顯示「—」。
 * 全部的格式化函式共用這一條，不會有一個寫 `Infinity%`、一個寫「—」。
 */
const missing = (n: number | null | undefined): n is null | undefined =>
  n === null || n === undefined || !Number.isFinite(n);

/**
 * 負號一律用 U+2212（跟 `signed` 同一個字元）；四捨五入後是 0 的一律不帶號 ——
 * 後端的 `round(-0.0001, 4)` 會回 `-0.0`，餘額被轉光的帳戶不能顯示成「-0」。
 */
const withMinus = (rounded: number, body: (abs: number) => string): string =>
  rounded === 0 ? body(0) : rounded < 0 ? `−${body(-rounded)}` : body(rounded);

export const money = (n: number | null | undefined): string =>
  missing(n) ? '—' : withMinus(Math.round(n), (a) => twd.format(a));

export const money2 = (n: number | null | undefined): string =>
  missing(n) ? '—' : withMinus(Math.round(n * 100) / 100, (a) => twd2.format(a));

export const price = (n: number | null | undefined): string => {
  if (missing(n)) return '—';
  return n.toLocaleString('zh-TW', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

export const twdPrice = (n: number | null | undefined): string => {
  const value = price(n);
  return value === '—' ? value : `NT$${value}`;
};

/** 每股現金股利，以台幣計價並保留公告中的小數位。 */
export const twdPerShare = (n: number | null | undefined): string =>
  missing(n) ? '—' : `NT$${n.toLocaleString('zh-TW', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;

/**
 * 股價：小數位數跟著台股跳動單位走，而不是一律兩位 ——
 * 股票 ≥500 整數（1,180）、50–500 一位（205.0、68.5）、<50 兩位（32.15）；
 * ETF 跳動單位是 0.01／0.05，一律兩位（198.05 不能被四捨五入成 198.1）。
 * 持股表是等寬字右對齊，同一檔每天的位數要固定，所以看價位不看數值本身。
 */
export const stockPrice = (n: number | null | undefined, isEtf = false): string => {
  if (missing(n)) return '—';
  const digits = isEtf ? 2 : n >= 500 ? 0 : n >= 50 ? 1 : 2;
  return n.toLocaleString('zh-TW', { minimumFractionDigits: digits, maximumFractionDigits: digits });
};

/** 台股成交價保留實際輸入精度，至少符合股價跳動單位，最多四位小數。 */
export const twdTradePrice = (n: number | null | undefined, isEtf = false): string => {
  if (missing(n)) return '—';
  const tick = isEtf ? 2 : n >= 500 ? 0 : n >= 50 ? 1 : 2;
  const exact = Number(n.toFixed(4));
  const frac = String(exact).split('.')[1] ?? '';
  const digits = Math.max(tick, frac.length);
  return `NT$${n.toLocaleString('zh-TW', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
};

/** 券商成交時間以台北時間顯示，避免雲端與桌面裝置時區不同。 */
export const brokerDealTime = (timestamp: number | null | undefined): string =>
  timestamp == null || !Number.isFinite(timestamp)
    ? '—'
    : new Intl.DateTimeFormat('zh-TW', {
      timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(new Date(timestamp * 1000));

/**
 * 原幣金額，全 App 同一個規則：台幣整數（`NT$18,000`）；外幣兩位小數，前面加幣別
 * （`USD 12.50`）—— 不寫幣別的話 12.50 會被當成台幣，四捨五入成整數又會讓同一筆
 * 美元還款在流水寫 `USD −12.50`、在負債頁寫 `USD −13`。
 *
 * - `signed`：帶正負號（U+2212；外幣絕對值 < 0.005 視為 0，不帶號）。
 * - `code: false`：不寫幣別（純數字輸入或旁邊已標明幣別時使用）。
 */
export function ccyAmount(
  n: number | null | undefined,
  currency: string | null | undefined,
  { signed: withSign = false, code = true }: { signed?: boolean; code?: boolean } = {},
): string {
  if (missing(n)) return '—';
  const ccy = (currency || 'TWD').toUpperCase();
  if (ccy === 'TWD') return code ? (withSign ? twdSigned(n) : twdMoney(n)) : (withSign ? signed(n) : money(n));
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
  if (missing(n)) return '—';
  return n.toLocaleString('zh-TW', { maximumFractionDigits: 1 });
};

/** 0..1 的比例 → 「31.1%」。四捨五入後是 0 的不帶負號（`-0.0%` → `0.0%`） */
export const ratioPct = (ratio: number | null | undefined, digits = 1): string => {
  if (missing(ratio)) return '—';
  const v = Number((ratio * 100).toFixed(digits));
  return `${withMinus(v, (a) => a.toFixed(digits))}%`;
};

/**
 * 帶正負號的整數金額。正負號看**四捨五入後**的值：`-0.5` →「−1」（跟 `0.5` →
 * 「+1」對稱），`-0.4` →「0」（不是一個沒有號的「0」配上跌的顏色以外的東西）。
 */
export const signed = (n: number | null | undefined): string => {
  if (missing(n)) return '—';
  const r = Math.round(Math.abs(n));
  if (r === 0) return '0';
  return `${n > 0 ? '+' : '−'}${twd.format(r)}`;
};

/** 已換算為台幣的畫面金額；純數字輸入與股數仍使用 money / signed。 */
export const twdMoney = (n: number | null | undefined): string => {
  const value = money(n);
  if (value === '—') return value;
  return value.startsWith('−') ? `−NT$${value.slice(1)}` : `NT$${value}`;
};

export const twdSigned = (n: number | null | undefined): string => {
  const value = signed(n);
  if (value === '—') return value;
  return /^[+−]/.test(value) ? `${value[0]}NT$${value.slice(1)}` : `NT$${value}`;
};

/** 百分比（已經 ×100 的值）→「+0.40%」。四捨五入後是 0 的不帶號 */
export const pct = (n: number | null | undefined): string => {
  if (missing(n)) return '—';
  const a = Math.abs(n).toFixed(2);
  if (Number(a) === 0) return '0.00%';
  return `${n > 0 ? '+' : '−'}${a}%`;
};

/** 帶正負號的百分比（可指定小數位數，預設 1 位，例如 `+86.4%`）。 */
export const signedPct = (n: number | null | undefined, digits = 1): string => {
  if (missing(n)) return '—';
  const a = Math.abs(n).toFixed(digits);
  if (Number(a) === 0) return `${(0).toFixed(digits)}%`;
  return `${n > 0 ? '+' : '−'}${a}%`;
};

/** 無正負號的固定小數位百分比（例如 `0.143%`、`8.0%`）。 */
export const ratePct = (n: number | null | undefined, digits = 1): string =>
  missing(n) ? '—' : `${n.toFixed(digits)}%`;

/** 去掉尾端多餘 0 的百分比（例如 `15%`、`7.5%`）。 */
export const trimPct = (n: number | null | undefined, maxDigits = 2): string =>
  missing(n) ? '—' : `${Number(n.toFixed(maxDigits))}%`;

/** 固定小數位純數字（例如目標比例 `70.0`）。 */
export const fixedNum = (n: number | null | undefined, digits = 1): string =>
  missing(n) ? '—' : n.toFixed(digits);

/** 股數換算張數（保留指定小數位，預設 3 位，例如 `1.250`）。 */
export const sheetsDecimal = (shares: number | null | undefined, digits = 3): string =>
  missing(shares) ? '—' : (shares / 1000).toFixed(digits);

/** 精簡中文金額（供圖表 Y 軸使用，例如 `600萬`、`1.2億`）。 */
export const compactTwd = (v: number | null | undefined): string => {
  if (missing(v)) return '—';
  if (v === 0) return '0';
  if (Math.abs(v) >= 1e8) return `${Number((v / 1e8).toFixed(2))}億`;
  return `${Number((v / 1e4).toFixed(Math.abs(v) >= 1e6 ? 0 : 1))}萬`;
};

/**
 * 附在金額後面的括號百分比，例如 `(+8.82%)`。
 *
 * 損益的主角是金額，百分比是註解，所以用括號括起來並搭配 `.pct-in` 降一級字。
 * 沒有數值時回傳空字串，讓呼叫端什麼都不用畫。
 */
export const pctParen = (n: number | null | undefined): string => {
  if (missing(n)) return '';
  return `(${pct(n)})`;
};

/**
 * 股數顯示：只有剛好整千（整數張）才寫「N 張」，其餘一律寫總股數。
 *
 * 例：7000 →「7 張」；7335 →「7,335 股」（不再拆成「7 張 335 股」）。
 */
export const sheetLabel = (shares: number): string => {
  if (missing(shares)) return '—';
  const n = Math.round(shares);
  if (n >= 1000 && n % 1000 === 0) return `${n / 1000} 張`;
  return `${n.toLocaleString('zh-TW')} 股`;
};

/** 持股的計價：美股與加密貨幣是 USD（後端 `compute()` 的 `currency`）；舊後端沒有這個欄位 = 台股 */
interface Priced {
  currency?: string;
  isEtf?: boolean;
  category?: string;
}

const usdPrice = (n: number): string => {
  const abs = Math.abs(n);
  // ≥ 1,000 整數（BTC 83,718）、≥ 1 兩位（AAPL 337.02）、< 1 的幣價留四位有效數字（0.1234）
  const opts: Intl.NumberFormatOptions =
    abs >= 1000
      ? { maximumFractionDigits: 0 }
      : abs >= 1
        ? { minimumFractionDigits: 2, maximumFractionDigits: 2 }
        : { maximumSignificantDigits: 4 };
  return `$${n.toLocaleString('en-US', opts)}`;
};

/**
 * 持股的原幣價格（現價、均價、批次成本、昨收）。台股照台股跳動單位；
 * USD 計價的前面加 `$` —— 不寫的話 337.02 會被當成台幣。
 * `avg`：台股均價用 `avgPrice`（最多一位小數），不是跳動單位。
 */
export const holdingPrice = (n: number | null | undefined, r: Priced, avg = false): string => {
  if (missing(n)) return '—';
  if (r.currency === 'USD') return usdPrice(n);
  return avg ? avgPrice(n) : stockPrice(n, r.isEtf);
};

/** 持股畫面的金額直接標出計價幣別，避免把加密貨幣的美元單價看成台幣。 */
export const holdingCurrencyPrice = (n: number | null | undefined, r: Priced, avg = false): string => {
  const value = holdingPrice(n, r, avg);
  if (value === '—') return value;
  return r.currency === 'USD' ? `US${value}` : `NT$${value}`;
};

/** 後端的持股市值與損益均已換算為台幣。 */
export const holdingTwdMoney = (n: number | null | undefined): string => {
  return twdMoney(n);
};

export const holdingTwdSigned = (n: number | null | undefined): string => {
  return twdSigned(n);
};

/** 持股數量：台股整數股；美股零股到四位、加密貨幣到八位小數 */
export const holdingQty = (n: number | null | undefined, r: Priced): string => {
  if (missing(n)) return '—';
  const digits = r.category === 'crypto' ? 8 : r.category === 'usStock' ? 4 : 0;
  return n.toLocaleString('zh-TW', { maximumFractionDigits: digits });
};

/** 數量帶單位：台股、美股「7,335 股」；加密貨幣不帶單位（「0.5」） */
export const qtyLabel = (n: number | null | undefined, r: Priced): string =>
  r.category === 'crypto' ? holdingQty(n, r) : `${holdingQty(n, r)} 股`;

/** 批次的數量：台股照 `sheetLabel`（「7 張」「335 股」）；美股「股」、加密貨幣不帶單位 */
export const lotQty = (n: number, r: Priced): string => {
  if (r.category === 'crypto') return holdingQty(n, r);
  if (r.category === 'usStock') return `${holdingQty(n, r)} 股`;
  return sheetLabel(n);
};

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
  // 「0 秒前」讀起來很機械：5 秒內一律「剛剛」
  if (diff < 5) return '剛剛';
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
  // 有些 ICU 版本在日期與時間之間放的是窄不換行空白（U+202F），看起來一樣、比對卻不相等：
  // 一律換成一般空白，各平台輸出才一致
  return d
    .toLocaleString('zh-TW', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
    .replace(/\s+/g, ' ');
};
