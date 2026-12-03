/**
 * 兩層導覽：4 個群組 × 子分頁。
 *
 * 桌機與手機的子分頁**不是同一份清單**（手機的「今天／結構」是桌機「全部」
 * 拆開的，收支多一個「分類」），所以子分頁用字串 id 而不是索引 —— 索引在
 * 兩份清單之間沒有意義，加一個子分頁也會讓存下來的偏好整個錯位。
 *
 * 這個檔案只有純資料與純函式，不 import React：路由規則、舊偏好遷移、
 * 每個畫面需要哪幾本流水帳，全部在這裡決定，App 只負責照做。
 */

export type Group = 'overview' | 'invest' | 'funds' | 'flow';

export type SubId =
  // 總覽
  | 'all'
  | 'trend'
  | 'cashflow'
  | 'ai'
  | 'allocation'
  | 'today'
  | 'structure'
  // 投資（'holdings' 總覽也有）
  | 'holdings'
  | 'trades'
  | 'targets'
  | 'dividends'
  | 'simulate'
  // 資金
  | 'accounts'
  | 'liabilities'
  | 'repayments'
  // 收支
  | 'ledger'
  | 'recurring'
  | 'categories';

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
  { id: 'funds', label: '資金' },
  { id: 'flow', label: '收支' },
];

export const DESKTOP_SUBS: Readonly<Record<Group, readonly SubDef[]>> = {
  overview: [
    { id: 'all', label: '全部' },
    { id: 'trend', label: '淨值走勢' },
    // 資產配置 = 配置分析 ＋ 目標偏離／再平衡建議 ＋ 再平衡監控（原本的「目標偏離」併進來）
    { id: 'allocation', label: '資產配置' },
    { id: 'cashflow', label: '現金流' },
    { id: 'ai', label: 'AI 健檢' },
  ],
  invest: [
    { id: 'holdings', label: '持股' },
    { id: 'trades', label: '交易紀錄' },
    { id: 'targets', label: '目標配置' },
    { id: 'dividends', label: '股息' },
    { id: 'simulate', label: '成長模擬' },
  ],
  // 還款紀錄自己一頁（桌機）：跟負債表擠在同一張卡，兩邊都只剩半張卡的高度。
  // 手機是整頁往下捲，負債卡下面接還款卡就好，不另開
  funds: [
    { id: 'accounts', label: '帳戶' },
    { id: 'liabilities', label: '負債' },
    { id: 'repayments', label: '還款紀錄' },
  ],
  flow: [
    { id: 'ledger', label: '流水' },
    { id: 'recurring', label: '固定收支' },
  ],
};

export const MOBILE_SUBS: Readonly<Record<Group, readonly SubDef[]>> = {
  overview: [
    { id: 'today', label: '今天' },
    { id: 'structure', label: '結構' },
    { id: 'trend', label: '走勢' },
    { id: 'ai', label: 'AI' },
  ],
  invest: [
    { id: 'holdings', label: '持股' },
    { id: 'trades', label: '交易' },
    { id: 'targets', label: '目標' },
    { id: 'dividends', label: '股息' },
    { id: 'simulate', label: '模擬' },
  ],
  funds: [
    { id: 'accounts', label: '帳戶' },
    { id: 'liabilities', label: '負債' },
  ],
  flow: [
    { id: 'ledger', label: '流水' },
    { id: 'recurring', label: '固定' },
    { id: 'categories', label: '分類' },
  ],
};

export const DEFAULT_VIEW: View = { group: 'overview', sub: 'all' };

export const subsFor = (group: Group, mobile: boolean): readonly SubDef[] =>
  (mobile ? MOBILE_SUBS : DESKTOP_SUBS)[group];

export const firstSub = (group: Group, mobile: boolean): SubId => subsFor(group, mobile)[0]!.id;

export const isGroup = (value: unknown): value is Group =>
  GROUPS.some((g) => g.id === value);

/**
 * 換斷點時把 view 對到另一份清單。那份清單有同名子分頁就留著，沒有就回到
 * 該群組第一個 —— 群組本身不變，使用者不會被帶到另一個群組去。
 */
export function normalizeView(view: View, mobile: boolean): View {
  const subs = subsFor(view.group, mobile);
  if (subs.some((s) => s.id === view.sub)) return view;
  // 另一份清單沒有、但有「最接近的那一頁」：還款紀錄在手機是負債頁的下半
  const near = NEAREST[view.sub];
  if (near && subs.some((s) => s.id === near)) return { group: view.group, sub: near };
  return { group: view.group, sub: subs[0]!.id };
}

// 資產配置在手機併進「結構」分段
const NEAREST: Partial<Record<SubId, SubId>> = { repayments: 'liabilities', allocation: 'structure' };

export const viewKey = (view: View): string => `${view.group}/${view.sub}`;

/** `"group/sub"` → View；格式不對或 id 不存在時回 null（交給呼叫端決定預設） */
/** 已經拿掉、併進別頁的子分頁：存著舊位置的人打開時帶到新的那一頁 */
const MERGED: Readonly<Record<string, string>> = {
  'overview/drift': 'overview/allocation',
  'overview/holdings': 'invest/holdings',
};

export function parseView(raw: string | null | undefined): View | null {
  if (!raw) return null;
  raw = MERGED[raw] ?? raw;
  const [group, sub] = raw.split('/');
  if (!isGroup(group)) return null;
  const known = [...DESKTOP_SUBS[group], ...MOBILE_SUBS[group]].some((s) => s.id === sub);
  return known ? { group, sub: sub as SubId } : null;
}

/**
 * 舊版 `mywallet.page`（8 個平排分頁）→ 新的兩層位置。
 * `expenses` 早就沒有導覽入口、一直被導到收支，這裡照舊。
 */
const LEGACY_PAGES: Readonly<Record<string, View>> = {
  overview: { group: 'overview', sub: 'all' },
  history: { group: 'overview', sub: 'trend' },
  stocks: { group: 'invest', sub: 'holdings' },
  trades: { group: 'invest', sub: 'trades' },
  targets: { group: 'invest', sub: 'targets' },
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
  'funds/repayments': ['repayments'],
  'flow/ledger': ['expenses', 'incomes', 'recurringExpenses', 'repayments'],
  'flow/recurring': ['incomes', 'recurringExpenses'],
  // 成長模擬的緊急預備金 = 6 個月固定支出
  'invest/simulate': ['recurringExpenses'],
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
