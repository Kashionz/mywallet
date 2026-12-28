import type { CloudStatus, Connection, FeeBroker, FeeProfile, FeeTable, ProviderMode, ProviderName, ProviderStatus } from '../../types';

/**
 * 設定畫面上「怎麼講」的純函式：券商列的狀態字、費率卡、雲端同步列、更新間隔選項。
 * 抽出來是為了能直接測 —— 這幾句話是從後端狀態推出來的，推錯了畫面照樣好看。
 */

/** 行情與帳務那張卡的順序與名稱（設計稿：永豐在上、富邦在下） */
export const PROVIDERS: readonly { code: ProviderName; name: string }[] = [
  { code: 'sinopac', name: '永豐金 Shioaji' },
  { code: 'fubon', name: '富邦新一代' },
];

/** 行情來源三種模式（`POST /api/provider`） */
export const MODES: readonly { value: ProviderMode; label: string; hint: string }[] = [
  { value: 'auto', label: '自動', hint: '永豐優先，取不到價自動改用富邦' },
  { value: 'sinopac', label: '只用永豐', hint: '只向永豐 Shioaji 取價' },
  { value: 'fubon', label: '只用富邦', hint: '只向富邦新一代 API 取價' },
];

/**
 * 這家券商在目前模式下負責什麼。
 *
 * 帳務（庫存、餘額、同步）永遠只走永豐（`ACCOUNT_PROVIDERS`），模式只決定行情由誰供應。
 */
export function providerRole(code: ProviderName, mode: ProviderMode): string {
  if (code === 'sinopac') return mode === 'fubon' ? '帳務' : '帳務＋行情';
  if (mode === 'fubon') return '行情';
  if (mode === 'sinopac') return '不使用';
  return '行情備援';
}

/**
 * 券商列右邊那句話。
 *
 * - 桌機：登入了先講「已登入」再講角色（「已登入 · 帳務＋行情」）；沒登入先講角色再講
 *   狀態（「行情備援 · 未啟用」）—— 兩種情況各自把最要緊的那個字放前面。
 * - 手機（`short`）：只剩一個詞，「已登入」或角色。
 * - 還沒問到狀態：null（畫面顯示「讀取中…」）。
 */
export function providerStatusText(
  status: ProviderStatus | undefined,
  code: ProviderName,
  mode: ProviderMode,
  short = false,
): string | null {
  if (!status) return null;
  const role = providerRole(code, mode);
  if (status.logged_in) return short ? '已登入' : `已登入 · ${role}`;
  if (short) return role;
  return `${role} · ${status.sdk_installed ? '未啟用' : '未安裝 SDK'}`;
}

/** 手機：這家券商現在連著嗎，一個詞。null = 還沒問到 */
export const providerWord = (st: ProviderStatus | undefined): string | null =>
  !st ? null : st.restartRequired ? '連線卡住' : st.logged_in ? '已連線' : st.sdk_installed ? '未連線' : '未安裝套件';

/**
 * 手機設定首頁「券商連線」底下那句話：每家各講一個狀態（「永豐 已連線、富邦 未連線」）。
 * `alert` = 這一列要浮到最上面：永豐 SDK 卡住、或兩家都沒有在供應報價（跟首頁的
 * 「尚未連上行情」橫幅同一個條件）。只有一家沒登入不算問題 —— 很多人本來就只用一家。
 */
export function brokerLine(conn: Connection | null | undefined): { text: string | null; alert: boolean } {
  // 雲端在電腦還沒推過資料之前，providers 是空物件
  const list = PROVIDERS.map((p) => ({ name: p.code === 'sinopac' ? '永豐' : '富邦', st: conn?.providers?.[p.code] }));
  if (!list.some((p) => p.st)) return { text: null, alert: false };
  return {
    text: list.map((p) => `${p.name} ${providerWord(p.st) ?? '—'}`).join('、'),
    alert: !conn?.activeProvider || list.some((p) => p.st?.restartRequired),
  };
}

/** 一天最多更新幾次（背景常駐時整天都在更新）。刻度一格就是一次，除不盡的取整數 */
export const updatesPerDay = (seconds: number): number => Math.floor(86_400 / seconds);

/**
 * 手續費折扣：config.ini 的 `discount`（0.28）講成台灣券商的說法「2.8 折」。
 * 1（或以上）是沒有折扣，不要寫成「10 折」。只是換個講法，不涉及任何費用計算。
 */
export function discountLabel(discount: number | null | undefined): string {
  if (discount == null || !Number.isFinite(discount) || discount <= 0) return '—';
  if (discount >= 1) return '無折扣';
  return `${Number((discount * 10).toFixed(2))} 折`;
}

/** 費率表裡的一列：三家券商各一份，其他券商（含未標記）用 default */
export type FeeCode = FeeBroker | 'default';

/** 設定 → 費率那張卡的順序與名稱 */
export const FEE_ROWS: readonly { code: FeeCode; name: string }[] = [
  { code: 'cathay', name: '國泰' },
  { code: 'sinopac', name: '永豐' },
  { code: 'fubon', name: '富邦' },
  { code: 'default', name: '其他券商' },
];

/**
 * 某一列的費率。舊後端（或還沒更新的雲端）的 snapshot 只有 `discount` / `minFee`：
 * 那就只有台股兩欄看得到，複委託用後端當時寫死的國泰費率（0.08%、ETF 3 美元、英股 0.15%）。
 */
export function feeProfileOf(fees: FeeTable | null | undefined, code: FeeCode): FeeProfile | null {
  if (!fees) return null;
  const legacy: FeeProfile = {
    twDiscount: fees.discount,
    twMinFee: fees.minFee,
    usRate: 0.0008,
    usEtfFee: 3,
    usMinFee: 0,
    ukRate: 0.0015,
    ukMinFee: 0,
  };
  const base = fees.default ?? legacy;
  return code === 'default' ? base : (fees.brokers?.[code] ?? base);
}

/** 費率列右邊的一句話：「2.8 折 · 低收 1 元」 */
export function feeSummary(p: FeeProfile | null | undefined): string {
  if (!p) return '—';
  return `${discountLabel(p.twDiscount)} · 低收 ${Number(p.twMinFee.toFixed(2))} 元`;
}

/** 手機設定首頁「手續費」底下那句話：三家的台股折扣；舊 snapshot 沒有分券商就只講一組 */
export function feesLine(fees: FeeTable | null | undefined): string {
  if (!fees) return '—';
  if (!fees.brokers) return feeSummary(feeProfileOf(fees, 'default'));
  return FEE_ROWS.filter((r) => r.code !== 'default')
    .map((r) => `${r.name} ${discountLabel(feeProfileOf(fees, r.code)?.twDiscount)}`)
    .join('、');
}

/**
 * 證交稅是法定稅率（證券交易稅條例），不是設定值 —— 這裡只是把後端 `fees.py` 的
 * 兩個常數照抄成字，前端不拿它算任何東西。
 */
export const TAX_TEXT = { stock: '0.30%', etf: 'ETF 0.10%' } as const;

export type CloudTone = 'ok' | 'warn' | 'err' | 'off';

/**
 * 雲端同步列右邊的一個詞。細節（時間、錯誤訊息、schema 版本）在鑽進去的那一頁。
 *
 * 版本落後排最前面：後果是「存進去的欄位會不見」，比推送失敗更嚴重。
 */
export function cloudSummary(cloud: CloudStatus | undefined | null): { text: string; tone: CloudTone } {
  if (!cloud?.enabled) return { text: '未啟用', tone: 'off' };
  if (cloud.schemaDrift) return { text: '版本落後', tone: 'err' };
  if (cloud.alert) return { text: '連不上', tone: 'err' };
  if (cloud.lastError) return { text: '重新連線中', tone: 'warn' };
  if (cloud.lastPushAt) return { text: '正常', tone: 'ok' };
  return { text: '尚未推送', tone: 'warn' };
}

/**
 * 手機雲端同步頁最上面那一行大字。狀態跟設定首頁同一個判斷（`cloudSummary`），兩邊才不會
 * 一個寫「運作中」、一個寫「版本落後」；只有兩個詞單獨放大時要講完整。
 */
export function cloudHeadline(cloud: CloudStatus): { text: string; tone: CloudTone } {
  const s = cloudSummary(cloud);
  return { tone: s.tone, text: s.text === '連不上' ? '連不上雲端' : s.text === '正常' ? '運作中' : s.text };
}

/** 剩餘秒數 → 「4:08」 */
export const clockText = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** 更新間隔的三個常用值（秒） */
export const INTERVALS: readonly number[] = [900, 1800, 3600];

/**
 * 更新間隔的選項。config.ini 可以手寫成任何秒數（下限 15）—— 不在常用值裡的那個也要
 * 列出來並選著，不然畫面上三顆都沒選，看不出現在是多少。
 */
export function intervalOptions(current: number | null | undefined): number[] {
  const all = new Set(INTERVALS);
  if (current != null && current > 0) all.add(current);
  return [...all].sort((a, b) => a - b);
}
