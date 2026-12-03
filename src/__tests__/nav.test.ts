import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DESKTOP_SUBS,
  MOBILE_SUBS,
  firstSub,
  ledgerNeeds,
  migrateLegacyPage,
  normalizeView,
  parseView,
  viewKey,
} from '../nav';
import { loadView, saveView } from '../prefs';
import { applyDensity, loadDensity, saveDensity } from '../density';

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('兩層導覽定義', () => {
  it('桌機子分頁照設計稿順序（總覽多一個 AI 健檢；重複的總覽持股已併入投資持股）', () => {
    expect(DESKTOP_SUBS.overview.map((s) => s.label)).toEqual([
      '全部',
      '淨值走勢',
      '資產配置',
      '現金流',
      'AI 健檢',
    ]);
    expect(DESKTOP_SUBS.invest.map((s) => s.label)).toEqual(['持股', '交易紀錄', '目標配置', '股息', '成長模擬']);
    expect(DESKTOP_SUBS.funds.map((s) => s.label)).toEqual(['帳戶', '負債', '還款紀錄']);
    expect(DESKTOP_SUBS.flow.map((s) => s.label)).toEqual(['流水', '固定收支']);
  });

  it('手機子頁照設計稿順序', () => {
    expect(MOBILE_SUBS.overview.map((s) => s.label)).toEqual(['今天', '結構', '走勢', 'AI']);
    expect(MOBILE_SUBS.invest.map((s) => s.label)).toEqual(['持股', '交易', '目標', '股息', '模擬']);
    expect(MOBILE_SUBS.flow.map((s) => s.label)).toEqual(['流水', '固定', '分類']);
  });

  it('資產配置在手機併進「結構」', () => {
    expect(normalizeView({ group: 'overview', sub: 'allocation' }, true)).toEqual({ group: 'overview', sub: 'structure' });
  });

  it('換群組回到該群組第一個子分頁', () => {
    expect(firstSub('overview', false)).toBe('all');
    expect(firstSub('overview', true)).toBe('today');
    expect(firstSub('flow', false)).toBe('ledger');
  });
});

describe('normalizeView：換斷點時對到另一份清單', () => {
  it('另一份清單有同名子分頁就留著', () => {
    expect(normalizeView({ group: 'invest', sub: 'trades' }, true)).toEqual({ group: 'invest', sub: 'trades' });
    expect(normalizeView({ group: 'overview', sub: 'trend' }, true)).toEqual({ group: 'overview', sub: 'trend' });
  });

  it('還款紀錄（只有桌機）縮成手機時回到負債頁 —— 手機的還款紀錄在負債頁下半，不是帳戶', () => {
    expect(normalizeView({ group: 'funds', sub: 'repayments' }, true)).toEqual({ group: 'funds', sub: 'liabilities' });
    expect(normalizeView({ group: 'funds', sub: 'repayments' }, false)).toEqual({ group: 'funds', sub: 'repayments' });
  });

  it('沒有就回到同群組第一個，不跳到別的群組', () => {
    expect(normalizeView({ group: 'overview', sub: 'cashflow' }, true)).toEqual({ group: 'overview', sub: 'today' });
    expect(normalizeView({ group: 'flow', sub: 'categories' }, false)).toEqual({ group: 'flow', sub: 'ledger' });
  });
});

describe('parseView', () => {
  it('解析 group/sub', () => {
    expect(parseView('funds/liabilities')).toEqual({ group: 'funds', sub: 'liabilities' });
  });

  it('格式不對、群組或子分頁不存在都回 null', () => {
    // 目標偏離併進資產配置、總覽持股併進投資持股：存著舊位置的人帶到新頁
    expect(parseView('overview/drift')).toEqual({ group: 'overview', sub: 'allocation' });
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

describe('舊版 mywallet.page 遷移', () => {
  it.each([
    ['overview', 'overview/all'],
    ['history', 'overview/trend'],
    ['stocks', 'invest/holdings'],
    ['trades', 'invest/trades'],
    ['targets', 'invest/targets'],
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
  it('沒有任何偏好時回到總覽／全部', () => {
    expect(loadView()).toEqual({ group: 'overview', sub: 'all' });
  });

  it('只有舊 key 時換算舊分頁', () => {
    localStorage.setItem('mywallet.page', 'liabilities');
    expect(loadView()).toEqual({ group: 'funds', sub: 'liabilities' });
  });

  it('新 key 優先於舊 key', () => {
    localStorage.setItem('mywallet.page', 'liabilities');
    saveView({ group: 'invest', sub: 'dividends' });
    expect(loadView()).toEqual({ group: 'invest', sub: 'dividends' });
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
    expect(loadView()).toEqual({ group: 'overview', sub: 'all' });
  });
});

describe('ledgerNeeds：子分頁 ∪ 群組 ∪ modal', () => {
  it('交易紀錄子分頁要 trades', () => {
    expect(ledgerNeeds({ group: 'invest', sub: 'trades' }, null).has('trades')).toBe(true);
  });

  it('股息子分頁要已領與待領', () => {
    const needs = ledgerNeeds({ group: 'invest', sub: 'dividends' }, null);
    expect(needs.has('dividends')).toBe(true);
    expect(needs.has('rewards')).toBe(true);
  });

  it('總覽群組為了「即將發生」要待領股利與固定收入', () => {
    const needs = ledgerNeeds({ group: 'overview', sub: 'all' }, null);
    expect(needs.has('rewards')).toBe(true);
    expect(needs.has('incomes')).toBe(true);
  });

  it('總覽與收支群組：本月淨流入要四本收支帳（任一子分頁都一樣）', () => {
    const flowBooks = ['expenses', 'incomes', 'recurringExpenses', 'repayments'] as const;
    const views = [
      { group: 'overview', sub: 'all' },
      { group: 'overview', sub: 'today' },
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

  it('開著的 modal 需要的帳也要載入（分類清單、待領那一筆）', () => {
    expect(ledgerNeeds({ group: 'funds', sub: 'liabilities' }, 'expense').has('expenses')).toBe(true);
    expect(ledgerNeeds({ group: 'funds', sub: 'accounts' }, 'dividendClaim').has('rewards')).toBe(true);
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
