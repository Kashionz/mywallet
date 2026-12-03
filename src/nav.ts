/**
 * 兩層導覽：4 個群組 × 子分頁（2026-12 改版：13 頁）。
 *
 * 桌機與手機用**同一份**子分頁清單：桌機是側欄＋頁首分頁標籤，手機是底部 tab
 * ＋分段切換，名稱一樣，換斷點不會跑到別頁。子分頁用字串 id 而不是索引 ——
 * 加一個子分頁不會讓存下來的偏好整個錯位。
 *
 * 這個檔案只有純資料與純函式，不 import React：路由規則、舊偏好遷移、
 * 每個畫面需要哪幾本流水帳，全部在這裡決定，App 只負責照做。
 */

export type Group = 'overview' | 'invest' | 'funds' | 'flow';

export type SubId =
  // 總覽
  | 'home'
  | 'ai'
  // 投資
  | 'holdings'
  | 'trades'
  | 'dividends'
  | 'allocation'
  | 'simulate'
  // 帳戶（id 沿用 funds，存過的偏好對得回來）
  | 'accounts'
  | 'liabilities'
  // 收支
  | 'ledger'
  | 'recurring'
  | 'categories'
  | 'cashflow';

export interface View {
  group: Group;
  sub: SubId;
}

export interface SubDef {
  id: SubId;
  label: string;
}

export interface GroupDef {
  id: Group;
  label: string;
}

export const GROUPS: readonly GroupDef[] = [
  { id: 'overview', label: '總覽' },
  { id: 'invest', label: '投資' },
  { id: 'funds', label: '帳戶' },
  { id: 'flow', label: '收支' },
];

export const SUBS: Readonly<Record<Group, readonly SubDef[]>> = {
  // 首頁 = 淨資產＋走勢（可切區間）＋待辦＋資產組成＋持股前幾名
  overview: [
    { id: 'home', label: '首頁' },
    { id: 'ai', label: 'AI 健檢' },
  ],
  // 配置 = 目標配置＋資產配置分析＋再平衡監控
  invest: [
    { id: 'holdings', label: '持股' },
    { id: 'trades', label: '交易' },
    { id: 'dividends', label: '股息' },
    { id: 'allocation', label: '配置' },
    { id: 'simulate', label: '模擬' },
  ],
  // 負債與還款 = 負債表＋還款紀錄（原本桌機分兩頁）
  funds: [
    { id: 'accounts', label: '帳戶與同步' },
    { id: 'liabilities', label: '負債與還款' },
  ],
  flow: [
    { id: 'ledger', label: '流水' },
    { id: 'recurring', label: '固定收支' },
    { id: 'categories', label: '分類' },
    { id: 'cashflow', label: '現金流' },
  ],
};

export const DEFAULT_VIEW: View = { group: 'overview', sub: 'home' };

/** 群組的子分頁清單（桌機手機同一份；第二個參數只為了相容舊呼叫） */
export const subsFor = (group: Group, _mobile?: boolean): readonly SubDef[] => SUBS[group];

export const firstSub = (group: Group, _mobile?: boolean): SubId => SUBS[group][0]!.id;

export const groupLabel = (group: Group): string => GROUPS.find((g) => g.id === group)!.label;

export const isGroup = (value: unknown): value is Group =>
  GROUPS.some((g) => g.id === value);

/** 子分頁不在這個群組的清單裡（舊程式傳進來的 view）時回到群組第一頁 */
export function normalizeView(view: View, _mobile?: boolean): View {
  const subs = SUBS[view.group];
  return subs.some((s) => s.id === view.sub) ? view : { group: view.group, sub: subs[0]!.id };
}

export const viewKey = (view: View): string => `${view.group}/${view.sub}`;

/**
 * 已經拿掉、併進別頁的子分頁：存著舊位置的人打開時帶到新的那一頁。
 * 2026-12 改版前的桌機／手機清單全部列在這裡。
 */
const MERGED: Readonly<Record<string, string>> = {
  'overview/all': 'overview/home',
  'overview/trend': 'overview/home',
  'overview/today': 'overview/home',
  'overview/structure': 'overview/home',
  'overview/holdings': 'invest/holdings',
  'overview/drift': 'invest/allocation',
  'overview/allocation': 'invest/allocation',
  'overview/cashflow': 'flow/cashflow',
  'invest/targets': 'invest/allocation',
  'funds/repayments': 'funds/liabilities',
};

/** `"group/sub"` → View；格式不對或 id 不存在時回 null（交給呼叫端決定預設） */
export function parseView(raw: string | null | undefined): View | null {
  if (!raw) return null;
  raw = MERGED[raw] ?? raw;
  const [group, sub] = raw.split('/');
  if (!isGroup(group)) return null;
  const known = SUBS[group].some((s) => s.id === sub);
  return known ? { group, sub: sub as SubId } : null;
}

/**
 * 舊版 `mywallet.page`（8 個平排分頁）→ 新的兩層位置。
 * `expenses` 早就沒有導覽入口、一直被導到收支，這裡照舊。
 */
const LEGACY_PAGES: Readonly<Record<string, View>> = {
  overview: { group: 'overview', sub: 'home' },
  history: { group: 'overview', sub: 'home' },
  stocks: { group: 'invest', sub: 'holdings' },
  trades: { group: 'invest', sub: 'trades' },
  targets: { group: 'invest', sub: 'allocation' },
  cash: { group: 'funds', sub: 'accounts' },
  liabilities: { group: 'funds', sub: 'liabilities' },
  income: { group: 'flow', sub: 'ledger' },
  expenses: { group: 'flow', sub: 'ledger' },
};

export function migrateLegacyPage(page: string | null | undefined): View | null {
  return (page && LEGACY_PAGES[page]) || null;
}

/* ---------- 流水帳需求 ---------- */

export type LedgerId =
  | 'trades'
  | 'expenses'
  | 'incomes'
  | 'recurringExpenses'
  | 'fx'
  | 'repayments'
  | 'dividends'
  | 'rewards';

/**
 * 子分頁本身要顯示的流水帳。
 *
 * key 是 `group/sub`：同一個 sub id 在不同群組（總覽／投資的「持股」）
 * 需要的東西不一定一樣。
 */
const SUB_LEDGERS: Readonly<Record<string, readonly LedgerId[]>> = {
  'invest/trades': ['trades'],
  'invest/dividends': ['dividends', 'rewards'],
  // 帳戶的現金異動：連動現金的交易、股利、還款、換匯轉帳
  'funds/accounts': ['fx', 'trades', 'repayments', 'dividends'],
  'funds/liabilities': ['repayments'],
  'flow/ledger': ['expenses', 'incomes', 'recurringExpenses', 'repayments'],
  'flow/recurring': ['incomes', 'recurringExpenses'],
  // 成長模擬的緊急預備金 = 6 個月固定支出；再平衡監控的閒置現金也一樣
  'invest/simulate': ['recurringExpenses'],
  'invest/allocation': ['recurringExpenses'],
};

/** 本月收支（淨流入、分類）要合併的四本帳 —— 少一本合計就是錯的 */
const FLOW_LEDGERS: readonly LedgerId[] = ['expenses', 'incomes', 'recurringExpenses', 'repayments'];

/**
 * 群組層級：第二層清單的筆數、情境側欄、hero 的彙總。切子分頁時這些不能
 * 重抓，所以跟著群組走，不跟著子分頁走。
 */
const GROUP_LEDGERS: Readonly<Record<Group, readonly LedgerId[]>> = {
  // 即將發生（待繳在 snapshot 裡；待領股利、固定收入要抓）＋ 本月淨流入 KPI
  overview: ['rewards', ...FLOW_LEDGERS],
  // 交易紀錄／股息筆數
  invest: ['trades', 'dividends', 'rewards'],
  // 還款紀錄的筆數
  funds: ['repayments'],
  // 本月淨流入、流水筆數、固定收支筆數、本月分類
  flow: FLOW_LEDGERS,
};

/** 開著的 modal 需要哪本帳（分類清單、要找的那筆待領、存檔後要刷新的列表） */
const MODAL_LEDGERS: Readonly<Record<string, readonly LedgerId[]>> = {
  // 記一筆：交易存完要刷新交易紀錄；消費分頁要分類清單與常用對象
  record: ['trades', 'expenses'],
  expense: ['expenses'],
  expenseCategories: ['expenses'],
  incomeRule: ['incomes'],
  incomeReceive: ['incomes'],
  expenseRule: ['recurringExpenses'],
  expensePay: ['recurringExpenses'],
  dividendReward: ['rewards'],
  dividendClaim: ['rewards', 'dividends'],
  tradeDetail: ['trades'],
  tradeStats: ['trades'],
  dividendDetail: ['rewards', 'dividends'],
  fx: ['fx'],
  repayment: ['repayments'],
};

/**
 * 目前畫面需要載入的流水帳：子分頁 ∪ 群組 ∪ 開著的 modal。
 *
 * 衝突重載用的也是這一份 —— 「載了什麼就重載什麼」，不會有某一本漏掉。
 */
export function ledgerNeeds(view: View, modalKind: string | null | undefined): Set<LedgerId> {
  const needs = new Set<LedgerId>([
    ...(SUB_LEDGERS[viewKey(view)] ?? []),
    ...GROUP_LEDGERS[view.group],
    ...(modalKind ? (MODAL_LEDGERS[modalKind] ?? []) : []),
  ]);
  return needs;
}
