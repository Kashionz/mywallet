/**
 * 總覽群組：桌機（1440×900）全部／淨值走勢／持股／目標偏離／現金流，
 * 手機（390×844）今天／結構／走勢。餵設計稿資料集，時間固定在 2026-09-22 12:00 台北。
 */
import { expect, test, type Page } from '@playwright/test';
import { DESIGN_NOW, DESIGN_TIMEZONE, designData } from './fixtures/design-data';
import { collectPageErrors, fulfillJson, mockApi, type MockApi } from './fixtures/mock-api';
import type { RepaymentPreview } from '../src/types';
import { compute } from './fixtures/backend-logic';

test.use({
  locale: 'zh-TW',
  timezoneId: DESIGN_TIMEZONE,
  contextOptions: { reducedMotion: 'reduce' },
});

let api: MockApi;
let errors: string[];

/** 還款表單打開就會試算一次（只算不寫），回一份照請求算出來的預覽 */
function repaymentPreview(body: Record<string, unknown>): RepaymentPreview {
  const lia = designData.snapshot.liabilities.find((l) => l.id === body.liabilityId) ?? designData.snapshot.liabilities[0]!;
  const cash = designData.snapshot.cash.find((c) => c.id === (body.cashId || lia.cashId));
  const amount = Number(body.amount) || 0;
  const interest = Number(body.interest) || 0;
  return {
    date: String(body.date ?? '2026-09-22'),
    liabilityId: lia.id,
    liabilityName: lia.institution,
    cashId: cash?.id ?? '',
    cashInstitution: cash?.institution ?? '',
    currency: lia.currency,
    amount,
    interest,
    principal: amount - interest,
    balanceBefore: lia.balance,
    balanceAfter: lia.balance - (amount - interest),
    cashBefore: cash?.amount ?? 0,
    cashAfter: (cash?.amount ?? 0) - amount,
    warning: '',
    note: String(body.note ?? ''),
  };
}

test.beforeEach(async ({ page }) => {
  errors = collectPageErrors(page);
  api = await mockApi(page, designData, {
    overrides: {
      'POST /api/repayments/preview': (route, request) =>
        fulfillJson(route, repaymentPreview((request.postDataJSON() ?? {}) as Record<string, unknown>)),
    },
  });
  await page.clock.setFixedTime(DESIGN_NOW);
});

test.afterEach(() => {
  expect(api.unmocked, '有請求沒被 mock 到').toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

for (const [label, size] of [['桌機', DESKTOP], ['手機', MOBILE]] as const) {
  test(`${label}：今日損益分別計算原有與今日買進的剩餘部位`, async ({ page }) => {
    const core = compute({
      version: 1, cash: [], liabilities: [], targets: { stock: 100, cash: 0 },
      stocks: [{ id: 'mixed', symbol: '2345', name: '智邦', market: 'TSE', dividends: 0,
        lots: [{ id: 'old', shares: 100, cost: 80, broker: '', note: '' },
          { id: 'today', shares: 20, cost: 112, broker: '', note: '' }] }],
    }, { '2345': {
      symbol: '2345', name: '智邦', price: 110, previousClose: 100, change: 10,
      changePercent: 10, openPrice: 100, highPrice: 110, lowPrice: 100,
      isClose: false, date: '2026-09-22', source: 'sinopac', sourceLabel: '永豐金',
    } }, { TWD: 1 }, 1, 20,
    [{ stockId: 'mixed', lotId: 'today', side: 'buy', shares: 50, price: 112 }]);
    api = await mockApi(page, { ...designData, snapshot: { ...designData.snapshot, ...core, liabilities: [] } });
    await openView(page, 'invest/holdings', size);
    if (label === '桌機') {
      const row = page.locator('.ht-row', { hasText: '2345' });
      await expect(row.locator('.c-day')).toHaveText('+NT$960(+7.84%)');
      await expect(row.locator('.c-pl')).toContainText('+NT$2,960');
      await expect(page.locator('.t-day')).toHaveText('+NT$960(+7.84%)');
      await page.getByRole('columnheader', { name: '今日損益' }).getByRole('button').click();
      await expect(page.getByRole('columnheader', { name: '今日損益 ↓' })).toHaveAttribute('aria-sort', 'descending');
    } else {
      const row = page.locator('.mh-row', { hasText: '2345' });
      await expect(row.locator('.mh-day')).toHaveText('今日損益 +NT$960 +7.84%');
      await expect(row.locator('.pl')).toContainText('+2,960');
    }
  });

  test(`${label}：現價低於買進成本，即使今日上漲仍顯示持倉虧損`, async ({ page }) => {
    const core = compute({
      version: 1, cash: [], liabilities: [], targets: { stock: 100, cash: 0 },
      stocks: [{ id: 'cost-case', symbol: '2345', name: '智邦', market: 'TSE', dividends: 300,
        lots: [{ id: 'cost-lot', shares: 10, cost: 1897.7, broker: 'sinopac', note: '' }] }],
    }, { '2345': {
      symbol: '2345', name: '智邦', price: 1895, previousClose: 1775, change: 120,
      changePercent: 6.76, openPrice: 1800, highPrice: 1895, lowPrice: 1800,
      isClose: false, date: '2026-09-22', source: 'sinopac', sourceLabel: '永豐金',
    } }, { TWD: 1 });
    api = await mockApi(page, { ...designData, snapshot: { ...designData.snapshot, ...core, liabilities: [] } });
    await openView(page, 'invest/holdings', size);
    if (label === '桌機') {
      const row = page.locator('.ht-row', { hasText: '2345' });
      await expect(row.locator('.c-pl')).toHaveText('−NT$27(−0.14%)');
      await expect(row.locator('.c-pl')).toHaveClass(/down/);
      await expect(row.locator('.day-candle-pct')).toHaveText('+6.76%');
      await expect(row.locator('.c-day')).toHaveText('+NT$1,200(+6.76%)');
      await row.click();
    } else {
      const row = page.locator('.mh-row', { hasText: '2345' });
      await expect(row).toHaveAttribute('aria-label', /未實現損益 −NT\$27（−0\.14%）/);
      await expect(row.locator('.mh-day')).toContainText('今日損益 +NT$1,200');
      await row.click();
    }
    await expect(page.getByRole('dialog').locator('.sd-num')).toContainText('未實現損益 −NT$27 (−0.14%)');
  });
}

/** 雲端唯讀（`capabilities.edit = false`）。後註冊的 mock 優先，蓋掉 beforeEach 那份 */
const READ_ONLY = {
  ...designData,
  snapshot: { ...designData.snapshot, capabilities: { brokerActions: false, edit: false, remoteSync: false } },
};

async function openView(page: Page, view: string, size: { width: number; height: number }, extra: Record<string, string> = {}) {
  await page.setViewportSize(size);
  await page.addInitScript(
    ([v, more]) => {
      localStorage.setItem('mywallet.view', v);
      for (const [k, val] of Object.entries(more)) localStorage.setItem(k, val);
    },
    [view, extra] as const,
  );
  await page.goto('/', { waitUntil: 'networkidle' });
}

/** 整頁不捲：內容欄與文件都沒有溢出 */
async function expectNoPageScroll(page: Page) {
  const m = await page.evaluate(() => {
    const main = document.querySelector('.wb-main') ?? document.querySelector('.m-content');
    return {
      doc: document.documentElement.scrollHeight - window.innerHeight,
      docX: document.documentElement.scrollWidth - window.innerWidth,
      main: main ? main.scrollHeight - main.clientHeight : 0,
    };
  });
  expect(m.doc, JSON.stringify(m)).toBeLessThanOrEqual(1);
  expect(m.docX, JSON.stringify(m)).toBeLessThanOrEqual(1);
  expect(m.main, JSON.stringify(m)).toBeLessThanOrEqual(1);
}

const hero = (page: Page) => page.locator('.ov-hero');

test.describe('桌機 1440×900', () => {
  test('全部：hero、KPI 卡、即將發生、一屏放得下', async ({ page }) => {
    await openView(page, 'overview/all', DESKTOP);
    await expect(hero(page).locator('.ov-big')).toHaveText('NT$1,856,643');
    await expect(hero(page).locator('[data-kpi="day"]')).toContainText('+NT$5,580');
    await expect(hero(page).locator('[data-kpi="range"]')).toContainText('90 天 +8.45%');
    await expect(hero(page).locator('.ov-hero-nums')).toContainText('負債 −NT$38,957');
    await expect(hero(page).locator('.ov-kpi dd')).toHaveText(['+NT$23,200', '+NT$28,200', 'NT$1,372,400', '+NT$20,220', '+3.6pp']);

    const aside = page.getByRole('region', { name: '即將發生' });
    await expect(aside.locator('.name')).toHaveText(['信用卡', '2330 股利', '2412 股利', '薪資']);
    await expect(aside.locator('.wb-aside-item').first()).toHaveClass(/warn/);
    await expect(aside.locator('.wb-aside-item').first()).toContainText('10/05 · 13 天後');

    await expect(page.locator('.ht-row')).toHaveCount(7);
    await expect(page.getByRole('columnheader')).toHaveText(['股票', '股數', '均價', '現價', '單日漲跌', '市值', '佔總資產', '未實現損益', '今日損益']);
    await expect(page.locator('.ht-row', { hasText: '2330' }).locator('.c-avg')).toHaveText('NT$1,080');
    const marketHeaderOffset = await page.locator('.ht').evaluate((table) => {
      const header = table.querySelector('.ht-head .th:nth-child(6)')!;
      const value = table.querySelector('.ht-row .c-mv')!;
      const rightEdge = (element: Element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getBoundingClientRect().right;
      };
      return Math.abs(rightEdge(header) - rightEdge(value));
    });
    expect(marketHeaderOffset).toBeLessThanOrEqual(1);
    await expect(page.locator('.ht-total')).toContainText('成本 NT$1,372,400');
    await expect(page.locator('.ht-total .t-pl')).toHaveText('+NT$23,200(+1.69%)');
    expect(await page.locator('.ht').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expectNoPageScroll(page);
  });

  test('走勢卡：線貼齊卡片左右兩邊；滑過看讀數', async ({ page }) => {
    await openView(page, 'overview/all', DESKTOP);
    const plot = page.locator('.ov-trend.card .ov-plot');
    const box = (await plot.boundingBox())!;
    const card = (await page.locator('.ov-trend.card').boundingBox())!;
    // 圖 = 卡片內寬（左右各 1px 框 ＋ 16px padding），不是 ~92%
    expect(Math.abs(box.width - (card.width - 34))).toBeLessThanOrEqual(1);
    const line = (await page.locator('.ov-trend.card path.main').boundingBox())!;
    expect(line.x - box.x).toBeLessThanOrEqual(2);
    expect(box.x + box.width - (line.x + line.width)).toBeLessThanOrEqual(2);

    await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2);
    const tip = page.getByRole('status');
    await expect(tip).toContainText('2026-09-22');
    await expect(tip).toContainText('淨資產');
    await expect(tip).toContainText('NT$1,856,643');
    await page.mouse.move(box.x + box.width / 2, box.y - 60);
    await expect(tip).toHaveCount(0);
  });

  test('區間：1Y 換資料與 hero；切到淨值走勢還是 1Y', async ({ page }) => {
    await openView(page, 'overview/all', DESKTOP);
    await page.getByRole('group', { name: '走勢區間' }).getByRole('button', { name: '1Y' }).click();
    await expect(hero(page).locator('[data-kpi="range"]')).toContainText('+NT$296,643');
    await expect(hero(page).locator('[data-kpi="range"]')).toContainText('1 年 +19.02%');
    expect(api.requests).toContain('GET /api/history?days=365');
    await expect(page.locator('.ov-ticks span').first()).toHaveText('2025-09');

    await page.getByRole('navigation', { name: '總覽分頁' }).getByRole('button', { name: '淨值走勢' }).click();
    await expect(page.getByRole('group', { name: '走勢區間' }).getByRole('button', { name: '1Y' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.locator('.ov-trend-delta')).toHaveText('+NT$296,643 +19.02%');
    await expect(page.locator('.ov-legend')).toContainText('成本基準');
    await expect(page.locator('.ov-legend')).toContainText('最大回撤');
    // 虛線跟淨資產比（成本基準 − 負債）：未實現是正的，虛線在淨資產線下面
    await expect(page.locator('.ov-legend-last')).toHaveText('成本基準 NT$1,833,443 · 淨值 NT$1,856,643');
    const lastY = (sel: string) =>
      page.locator(sel).evaluate((el) => Number(/,([\d.]+)$/.exec(el.getAttribute('d') ?? '')?.[1]));
    expect(await lastY('.ov-trend.full path.main')).toBeLessThan(await lastY('.ov-trend.full path.cost'));
    await expectNoPageScroll(page);

    await page.getByRole('group', { name: '走勢區間' }).getByRole('button', { name: 'ALL' }).click();
    await expect(page.locator('.ov-ticks span')).toHaveText(['2023', '2024', '2025', '2026']);
    // 前兩年還沒有淨資產：多一條總資產脈絡線
    await expect(page.locator('.ov-legend')).toContainText('總資產');
    await expect(hero(page).locator('[data-kpi="range"]')).toContainText('全部 總資產');
  });

  test('看明細 → 去投資 › 持股', async ({ page }) => {
    await openView(page, 'overview/all', DESKTOP);
    await page.getByRole('button', { name: '看明細 →' }).click();
    await expect(page.getByRole('navigation', { name: '投資分頁' }).locator('[aria-current="page"]')).toContainText('持股');
  });

  test('⋯：記一筆還款（帶好信用卡）、調整目標配置', async ({ page }) => {
    await openView(page, 'overview/all', DESKTOP);
    await hero(page).getByRole('button', { name: '更多動作' }).click();
    await expect(page.getByRole('menuitem')).toHaveText(['記一筆還款 · 信用卡', '調整目標配置']);
    await page.getByRole('menuitem', { name: '記一筆還款 · 信用卡' }).click();
    const dialog = page.getByRole('dialog', { name: '記一筆還款' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel(/實付金額/)).toHaveValue('28,457');
    await page.keyboard.press('Escape');

    await hero(page).getByRole('button', { name: '更多動作' }).click();
    await page.getByRole('menuitem', { name: '調整目標配置' }).click();
    await expect(page.getByRole('dialog', { name: '目標配置' })).toBeVisible();
  });

  test('持股：8 欄、點一列開個股明細視窗（卡片太矮，不就地展開）、到投資分頁', async ({ page }) => {
    await openView(page, 'overview/holdings', DESKTOP);
    await expect(page.getByRole('columnheader')).toHaveText(['股票', '股數', '均價', '現價', '單日漲跌', '市值', '佔總資產', '未實現損益', '今日損益']);
    const row = page.locator('.ht-row', { hasText: '2330' });
    await expect(row.locator('.c-avg')).toHaveText('NT$1,080');
    await expect(row.locator('.day-candle svg rect')).toHaveCount(1);
    await expect(row.locator('.day-candle-pct')).toHaveText('+0.68%');
    const overflow = await page.locator('.ht').evaluate((table) => ({
      table: table.scrollWidth - table.clientWidth,
      rows: [...table.querySelectorAll('.ht-head, .ht-row, .ht-total')]
        .map((element) => element.scrollWidth - element.clientWidth),
    }));
    expect(overflow.table, JSON.stringify(overflow)).toBeLessThanOrEqual(1);
    expect(Math.max(...overflow.rows), JSON.stringify(overflow)).toBeLessThanOrEqual(1);
    await row.click();
    const detail = page.getByRole('dialog', { name: '2330 台積電' });
    await expect(detail).toBeVisible();
    await expect(detail).toContainText('批次明細');
    await expect(page.locator('.ht-detail')).toHaveCount(0);
    await detail.getByRole('button', { name: '關閉' }).click();
    await expect(detail).toHaveCount(0);
    await expect(row).toBeFocused();
    await expectNoPageScroll(page);
    await page.getByRole('button', { name: '到投資分頁 →' }).click();
    await expect(page.getByRole('navigation', { name: '投資分頁' }).locator('[aria-current="page"]')).toContainText('持股');
  });

  test('目標偏離：需調整、再平衡建議、合計賣出；⋯ 的再平衡試算去投資 › 目標配置', async ({ page }) => {
    await openView(page, 'overview/drift', DESKTOP);
    await expect(page.getByRole('region', { name: '目標偏離' })).toContainText('需調整');
    await expect(page.getByRole('region', { name: '目標偏離' })).toContainText('超配 +3.6pp · 賣出 NT$68,680');
    await expect(page.getByRole('region', { name: '再平衡建議' })).toContainText('合計賣出');
    await expectNoPageScroll(page);

    await hero(page).getByRole('button', { name: '更多動作' }).click();
    await expect(page.getByRole('menuitem')).toHaveText(['調整目標配置', '再平衡試算 → 目標配置']);
    await page.getByRole('menuitem', { name: '再平衡試算 → 目標配置' }).click();
    await expect(page.getByRole('navigation', { name: '投資分頁' }).locator('[aria-current="page"]')).toContainText(
      '目標配置',
    );
  });

  test('目標偏離：再平衡建議的列高跟著表格密度', async ({ page }) => {
    const pads: string[] = [];
    for (const density of ['compact', 'standard', 'comfortable']) {
      await openView(page, 'overview/drift', DESKTOP, { 'mywallet.density': density });
      const row = page.getByRole('region', { name: '再平衡建議' }).locator('.rb-row').first();
      pads.push(await row.evaluate((el) => getComputedStyle(el).paddingTop));
      await expectNoPageScroll(page);
    }
    expect(pads).toEqual(['7px', '10px', '15px']);
  });

  test('唯讀（雲端不能改）：hero 沒有 ⋯；持股沒有編輯', async ({ page }) => {
    api = await mockApi(page, READ_ONLY);
    await openView(page, 'overview/all', DESKTOP);
    await expect(hero(page).locator('.ov-big')).toHaveText('NT$1,856,643');
    await expect(hero(page).getByRole('button', { name: '更多動作' })).toHaveCount(0);
    await page.locator('.ht-row', { hasText: '2330' }).click();
    await expect(page.getByRole('heading', { name: '批次明細' })).toBeVisible();
    await expect(page.getByRole('button', { name: '編輯持股' })).toHaveCount(0);
  });

  test('現金流：本月三條、淨流入、分類佔比、相較上月', async ({ page }) => {
    await openView(page, 'overview/cashflow', DESKTOP);
    const flow = page.getByRole('region', { name: '本月現金流' });
    await expect(flow.locator('.ov-fbar .v')).toHaveText(['NT$68,000', 'NT$41,280', 'NT$6,500']);
    await expect(flow.locator('.ov-flow-foot .v')).toHaveText('+NT$20,220');
    const cats = page.getByRole('region', { name: '分類佔比' });
    await expect(cats.locator('.wb-cat .n')).toHaveText(['居住', '生活', '餐飲', '交通', '其他', '訂閱']);
    await expect(cats.locator('.ov-flow-foot')).toContainText('相較 8 月');
    await expect(cats.locator('.ov-flow-foot .v')).toHaveText('−NT$3,140');
    await expectNoPageScroll(page);
  });

  test('表格密度：緊密的列比寬鬆的矮', async ({ page }) => {
    const heights: number[] = [];
    for (const density of ['compact', 'comfortable']) {
      await openView(page, 'overview/all', DESKTOP, { 'mywallet.density': density });
      const row = page.locator('.ht-row', { hasText: '2330' });
      const padding = await row.evaluate((el) => getComputedStyle(el).paddingTop);
      expect(padding).toBe(density === 'compact' ? '4px' : '12px');
      heights.push((await row.boundingBox())!.height);
      await expectNoPageScroll(page);
    }
    expect(heights[0]!).toBeLessThan(heights[1]!);
  });
});

test.describe('手機 390×844', () => {
  test('今天：四列；點待繳開記一筆還款；點持股開個股明細；看全部去投資', async ({ page }) => {
    await openView(page, 'overview/today', MOBILE);
    const today = page.getByRole('region', { name: '今天' });
    await expect(today.locator('.ov-trow .k')).toHaveText(['待繳 · 信用卡 10/05', '待領股息 · 2 筆', '本月淨流入', '目標偏離']);
    await expect(today.locator('.ov-trow .v')).toHaveText(['NT$28,457', 'NT$7,500', '+NT$20,220', '+3.6pp']);
    await expectNoPageScroll(page);

    await today.getByRole('button', { name: /待繳/ }).click();
    await expect(page.getByRole('dialog', { name: '記一筆還款' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    const holdings = page.getByRole('region', { name: '持股' });
    await expect(holdings.locator('.ov-mh-row')).toHaveCount(4);
    await expect(holdings.locator('.ov-mh-row').first().locator('.avg')).toHaveText('均價 NT$1,080');
    await expect(holdings.locator('.ov-mh-row').first().locator('.day-candle-pct')).toHaveText('+0.68%');
    expect(await holdings.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(await holdings.locator('.ov-mh-row').evaluateAll((rows) => Math.max(...rows.map((row) => row.scrollWidth - row.clientWidth)))).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 320, height: 844 });
    expect(await holdings.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.setViewportSize(MOBILE);
    await holdings.getByRole('button', { name: /^2603 長榮 明細/ }).click();
    await expect(page.getByRole('dialog', { name: '2603 長榮' })).toBeVisible();
    await page.keyboard.press('Escape');

    await holdings.getByRole('button', { name: '看全部' }).click();
    await expect(page.getByRole('navigation', { name: '主選單' }).locator('[aria-current="page"]')).toContainText('投資');
  });

  test('結構：圖例四列、帳戶分佈；點帳戶去資金 › 帳戶', async ({ page }) => {
    await openView(page, 'overview/structure', MOBILE);
    await expect(page.locator('.ov-lrows .lr .v')).toHaveText(['NT$1,395,600', 'NT$500,000', '−NT$38,957', 'NT$1,856,643']);
    await expectNoPageScroll(page);
    await page.getByRole('region', { name: '帳戶分佈' }).getByRole('button', { name: /國泰世華/ }).click();
    await expect(page.getByRole('button', { name: /國泰世華/ })).toHaveAttribute('aria-pressed', 'true');
  });

  test('走勢：區間鈕換資料與摘要', async ({ page }) => {
    await openView(page, 'overview/trend', MOBILE);
    const sum = page.getByRole('region', { name: '區間摘要' });
    await expect(sum.locator('.ov-trow').first()).toContainText('90 天變化');
    // 「投入成本」底下多一行「怎麼算的」—— 手機沒有 hover，那句話以前只在 title 裡
    await expect(sum.locator('.ov-trow .k')).toHaveText([
      '90 天變化',
      '報酬率',
      '投入成本以成交價計，不含現金與手續費',
    ]);
    await expect(sum.locator('.ov-trow .v')).toHaveText(['+NT$144,643', '+8.45%', 'NT$1,372,400']);
    await page.getByRole('group', { name: '走勢區間' }).getByRole('button', { name: '1Y' }).click();
    await expect(sum.locator('.ov-trow').first()).toContainText('1 年變化');
    await expect(sum.locator('.ov-trow .v').first()).toHaveText('+NT$296,643');
    await expectNoPageScroll(page);
  });

  test('⋯：記一筆還款、調整目標配置', async ({ page }) => {
    await openView(page, 'overview/today', MOBILE);
    await page.getByRole('button', { name: '更多動作' }).click();
    await expect(page.getByRole('menuitem')).toHaveText(['記一筆還款 · 信用卡', '調整目標配置']);
  });

  test('唯讀：沒有 ⋯；點待繳去資金 › 負債，不開記帳表單', async ({ page }) => {
    api = await mockApi(page, READ_ONLY);
    await openView(page, 'overview/today', MOBILE);
    const today = page.getByRole('region', { name: '今天' });
    await expect(today.locator('.ov-trow .k').first()).toHaveText('待繳 · 信用卡 10/05');
    await expect(page.getByRole('button', { name: '更多動作' })).toHaveCount(0);
    await today.getByRole('button', { name: /待繳/ }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: '主選單' }).locator('[aria-current="page"]')).toContainText('資金');
  });
});
