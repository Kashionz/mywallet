import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MOBILE_GROUPS,
  SUBS,
  firstSub,
  groupLabel,
  ledgerNeeds,
  migrateLegacyPage,
  normalizeView,
  parseView,
  subsFor,
  viewKey,
} from '../nav';
import { loadView, saveView } from '../prefs';
import { applyDensity, loadDensity, saveDensity } from '../density';

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('兩層導覽定義（2026-12：4 區 13 頁）', () => {
  it('子分頁順序', () => {
    expect(SUBS.overview.map((s) => s.label)).toEqual(['首頁', 'AI 健檢']);
    expect(SUBS.invest.map((s) => s.label)).toEqual(['持股', '交易', '配置', '模擬']);
    expect(SUBS.funds.map((s) => s.label)).toEqual(['帳戶與同步', '負債與還款']);
    expect(SUBS.flow.map((s) => s.label)).toEqual(['流水', '固定收支', '分類', '現金流']);
  });

  it('手機只看資產：總覽、持股、帳戶各一頁，收支沒有分頁', () => {
    expect(MOBILE_GROUPS.map((g) => g.label)).toEqual(['總覽', '持股', '帳戶']);
    expect(subsFor('overview', true).map((s) => s.id)).toEqual(['home']);
    expect(subsFor('invest', true).map((s) => s.id)).toEqual(['holdings']);
    expect(subsFor('funds', true).map((s) => s.id)).toEqual(['accounts']);
    expect(subsFor('flow', true)).toEqual([]);
    expect(groupLabel('invest', true)).toBe('持股');
    expect(groupLabel('invest')).toBe('投資');
  });

  it('換群組回到該群組第一個子分頁', () => {
    expect(firstSub('overview')).toBe('home');
    expect(firstSub('invest')).toBe('holdings');
    expect(firstSub('flow')).toBe('ledger');
  });
});

describe('normalizeView', () => {
  it('清單裡有就留著', () => {
    expect(normalizeView({ group: 'invest', sub: 'trades' })).toEqual({ group: 'invest', sub: 'trades' });
  });

  it('不屬於這個群組就回到同群組第一個，不跳到別的群組', () => {
    expect(normalizeView({ group: 'overview', sub: 'cashflow' })).toEqual({ group: 'overview', sub: 'home' });
  });

  it('手機：只有桌機才有的頁回到該群組那一頁；收支回到總覽', () => {
    expect(normalizeView({ group: 'invest', sub: 'trades' }, true)).toEqual({ group: 'invest', sub: 'holdings' });
    expect(normalizeView({ group: 'funds', sub: 'liabilities' }, true)).toEqual({ group: 'funds', sub: 'accounts' });
    expect(normalizeView({ group: 'overview', sub: 'ai' }, true)).toEqual({ group: 'overview', sub: 'home' });
    expect(normalizeView({ group: 'flow', sub: 'ledger' }, true)).toEqual({ group: 'overview', sub: 'home' });
    expect(firstSub('flow', true)).toBe('home');
  });
});

describe('parseView', () => {
  it('解析 group/sub', () => {
    expect(parseView('funds/liabilities')).toEqual({ group: 'funds', sub: 'liabilities' });
  });

  it('格式不對、群組或子分頁不存在都回 null', () => {
    // 改版前的位置：存著舊位置的人帶到新頁
    expect(parseView('overview/drift')).toEqual({ group: 'invest', sub: 'allocation' });
    expect(parseView('overview/holdings')).toEqual({ group: 'invest', sub: 'holdings' });
    expect(parseView(null)).toBeNull();
    expect(parseView('')).toBeNull();
    expect(parseView('stocks')).toBeNull();
    expect(parseView('invest/nope')).toBeNull();
    expect(parseView('nope/holdings')).toBeNull();
    // 子分頁存在，但不屬於這個群組
    expect(parseView('funds/trades')).toBeNull();
  });
});

describe('改版前的子分頁導到新位置', () => {
  it.each([
    ['overview/all', 'overview/home'],
    ['overview/trend', 'overview/home'],
    ['overview/today', 'overview/home'],
    ['overview/structure', 'overview/home'],
    ['overview/allocation', 'invest/allocation'],
    ['overview/cashflow', 'flow/cashflow'],
    ['invest/targets', 'invest/allocation'],
    ['invest/dividends', 'invest/holdings'],
    ['funds/repayments', 'funds/liabilities'],
  ])('%s → %s', (old, expected) => {
    const view = parseView(old);
    expect(view && viewKey(view)).toBe(expected);
  });
});

describe('舊版 mywallet.page 遷移', () => {
  it.each([
    ['overview', 'overview/home'],
    ['history', 'overview/home'],
    ['stocks', 'invest/holdings'],
    ['trades', 'invest/trades'],
    ['targets', 'invest/allocation'],
    ['cash', 'funds/accounts'],
    ['liabilities', 'funds/liabilities'],
    ['income', 'flow/ledger'],
    ['expenses', 'flow/ledger'],
  ])('%s → %s', (legacy, expected) => {
    const view = migrateLegacyPage(legacy);
    expect(view && viewKey(view)).toBe(expected);
  });

  it('認不得的回 null', () => {
    expect(migrateLegacyPage('whatever')).toBeNull();
    expect(migrateLegacyPage(null)).toBeNull();
  });
});

describe('loadView / saveView', () => {
  it('沒有任何偏好時回到總覽／首頁', () => {
    expect(loadView()).toEqual({ group: 'overview', sub: 'home' });
  });

  it('只有舊 key 時換算舊分頁', () => {
    localStorage.setItem('mywallet.page', 'liabilities');
    expect(loadView()).toEqual({ group: 'funds', sub: 'liabilities' });
  });

  it('新 key 優先於舊 key', () => {
    localStorage.setItem('mywallet.page', 'liabilities');
    saveView({ group: 'invest', sub: 'allocation' });
    expect(loadView()).toEqual({ group: 'invest', sub: 'allocation' });
  });

  it('新 key 壞掉時退回舊 key', () => {
    localStorage.setItem('mywallet.view', 'garbage');
    localStorage.setItem('mywallet.page', 'trades');
    expect(loadView()).toEqual({ group: 'invest', sub: 'trades' });
  });

  it('localStorage 丟例外時用預設值', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(loadView()).toEqual({ group: 'overview', sub: 'home' });
  });
});

describe('ledgerNeeds：子分頁 ∪ 群組 ∪ modal', () => {
  it('交易紀錄子分頁要 trades', () => {
    expect(ledgerNeeds({ group: 'invest', sub: 'trades' }, null).has('trades')).toBe(true);
  });

  it('總覽群組為了「即將發生」要固定收入', () => {
    const needs = ledgerNeeds({ group: 'overview', sub: 'home' }, null);
    expect(needs.has('incomes')).toBe(true);
  });

  it('總覽與收支群組：本月淨流入要四本收支帳（任一子分頁都一樣）', () => {
    const flowBooks = ['expenses', 'incomes', 'recurringExpenses', 'repayments'] as const;
    const views = [
      { group: 'overview', sub: 'home' },
      { group: 'overview', sub: 'ai' },
      { group: 'flow', sub: 'cashflow' },
      { group: 'flow', sub: 'ledger' },
      { group: 'flow', sub: 'recurring' },
      { group: 'flow', sub: 'categories' },
    ] as const;
    for (const view of views) {
      const needs = ledgerNeeds(view, null);
      expect(flowBooks.filter((id) => !needs.has(id)), `${view.group}/${view.sub}`).toEqual([]);
    }
    // 收支群組用不到交易與換匯
    expect(ledgerNeeds({ group: 'flow', sub: 'ledger' }, null).has('trades')).toBe(false);
    expect(ledgerNeeds({ group: 'flow', sub: 'ledger' }, null).has('fx')).toBe(false);
  });

  it('資金群組只看負債時不抓換匯', () => {
    expect(ledgerNeeds({ group: 'funds', sub: 'liabilities' }, null).has('fx')).toBe(false);
  });

  it('開著的 modal 需要的帳也要載入（分類清單、固定收入規則）', () => {
    expect(ledgerNeeds({ group: 'funds', sub: 'liabilities' }, 'expense').has('expenses')).toBe(true);
    expect(ledgerNeeds({ group: 'funds', sub: 'accounts' }, 'incomeRule').has('incomes')).toBe(true);
  });
});

describe('表格密度', () => {
  it('預設標準', () => {
    expect(loadDensity()).toBe('standard');
  });

  it('存了什麼讀回什麼，不認得的值回預設', () => {
    saveDensity('compact');
    expect(loadDensity()).toBe('compact');
    localStorage.setItem('mywallet.density', 'huge');
    expect(loadDensity()).toBe('standard');
  });

  it('套用時寫在 <html data-density>', () => {
    applyDensity('comfortable');
    expect(document.documentElement.dataset.density).toBe('comfortable');
  });
});
