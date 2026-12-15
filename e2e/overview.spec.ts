/**
 * 總覽群組（2026-12 改版）：首頁、AI 健檢；桌機 1440×900 與手機 390×844。
 * 餵設計稿資料集，時間固定在 2026-09-22 12:00 台北。
 */
import { expect, test, type Page } from '@playwright/test';
import { DESIGN_NOW, DESIGN_TIMEZONE, designData } from './fixtures/design-data';
import { collectPageErrors, fulfillJson, mockApi, type MockApi } from './fixtures/mock-api';
import type { RepaymentPreview, Snapshot } from '../src/types';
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

const PREVIEW = {
  'POST /api/repayments/preview': (route: Parameters<typeof fulfillJson>[0], request: { postDataJSON: () => unknown }) =>
    fulfillJson(route, repaymentPreview((request.postDataJSON() ?? {}) as Record<string, unknown>)),
};

test.beforeEach(async ({ page }) => {
  errors = collectPageErrors(page);
  api = await mockApi(page, designData, { overrides: PREVIEW });
  await page.clock.setFixedTime(DESIGN_NOW);
});

test.afterEach(() => {
  expect(api.unmocked, '有請求沒被 mock 到').toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

for (const [label, size] of [['桌機', DESKTOP], ['手機', MOBILE]] as const) {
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
      await expect(page.getByRole('columnheader', { name: '今日損益' })).toHaveCount(0);
      await row.click();
    } else {
      const row = page.locator('.mh-row', { hasText: '2345' });
      await expect(row).toHaveAttribute('aria-label', /未實現損益 −NT\$27（−0\.14%）/);
      await row.click();
    }
    await expect(page.getByRole('dialog').locator('.sd-num')).toContainText('未實現損益 −NT$27 (−0.14%)');
    await expect(page.getByRole('dialog').locator('.sd-num .day')).toHaveCount(0);
  });
}

/** 雲端唯讀（`capabilities.edit = false`）。後註冊的 mock 優先，蓋掉 beforeEach 那份 */
const READ_ONLY = {
  ...designData,
  snapshot: { ...designData.snapshot, capabilities: { brokerActions: false, edit: false, remoteSync: false } },
};

/** 券商沒登入 ＋ 信用卡本期未繳：待辦有急件 */
function brokenSnapshot(): Snapshot {
  const s = structuredClone(designData.snapshot);
  s.connection = { ...s.connection, activeProvider: null, logged_in: false, message: '登入逾時' };
  s.connection.providers.sinopac = { ...s.connection.providers.sinopac, sdk_installed: true, logged_in: false };
  s.liabilities[0] = { ...s.liabilities[0]!, due: { ...s.liabilities[0]!.due, pending: true } };
  return s;
}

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

/** 沒有橫向溢出（首頁整頁往下捲是刻意的，直向不檢查） */
async function expectNoHorizontalScroll(page: Page) {
  const m = await page.evaluate(() => {
    const main = document.querySelector('.wb-main') ?? document.querySelector('.m-content');
    return {
      docX: document.documentElement.scrollWidth - window.innerWidth,
      mainX: main ? main.scrollWidth - main.clientWidth : 0,
    };
  });
  expect(m.docX, JSON.stringify(m)).toBeLessThanOrEqual(1);
  expect(m.mainX, JSON.stringify(m)).toBeLessThanOrEqual(1);
}

const hero = (page: Page) => page.getByRole('region', { name: '淨資產' });
const todo = (page: Page) => page.getByRole('region', { name: /^待辦/ });

test.describe('桌機 1440×900', () => {
  test('首頁：淨資產與變化、走勢、資產組成、待辦、三個數字；持股表在第一屏開始', async ({ page }) => {
    await openView(page, 'overview/home', DESKTOP);
    await expect(hero(page).locator('.oh-big')).toHaveText('NT$1,856,643');
    await expect(hero(page).locator('[data-kpi="day"]')).toHaveText('今日+NT$5,580+0.40%');
    await expect(hero(page).locator('[data-kpi="range"]')).toHaveText('90 天+NT$144,643+8.45%');
    // 沒有 eyebrow 小標題、沒有舊的右側「即將發生」欄
    await expect(page.locator('.wb-eyebrow')).toHaveCount(0);
    await expect(page.getByRole('region', { name: '即將發生' })).toHaveCount(0);
    await expect(page.locator('.app-ctx')).toHaveCount(0);

    await expect(page.locator('.ov-yaxis span')).toHaveText(['175萬', '180萬', '185萬']);
    const comp = page.getByRole('region', { name: '資產組成' });
    await expect(comp.getByRole('img', { name: '資產組成：台股 73.6%、現金 26.4%' })).toBeVisible();
    await expect(comp.locator('.oh-comp-side')).toContainText('負債 −NT$38,957');

    await expect(todo(page).locator('.td-t b')).toHaveText(['信用卡 繳款', '薪資', '目標配置偏離']);
    await expect(todo(page).locator('.td-count')).toHaveText('3');
    await expect(page.locator('.oh-stat dd')).toHaveText(['+NT$23,200', 'NT$5,000', '+NT$20,220']);
    // 側欄「總覽」旁的數字＝待辦項數
    await expect(page.getByRole('navigation', { name: '主導覽' }).getByLabel('3 件待辦')).toBeVisible();

    // 右欄在 1440 寬時是 336px，跟左欄並排
    await expect(page.locator('.oh-side .oh-comp')).toBeVisible();
    await expect(page.locator('.oh-main .oh-stats')).toBeVisible();
    const side = (await page.locator('.oh-side').boundingBox())!;
    expect(Math.round(side.width)).toBe(336);
    expect(side.y).toBeLessThan(220);

    // 持股表在第一屏就開始（表頭在 900px 以內）
    await expect(page.locator('.ht-row')).toHaveCount(7);
    await expect(page.getByRole('columnheader')).toHaveText(['股票', '股數', '均價', '現價', '單日漲跌', '市值', '佔總資產', '未實現損益']);
    const head = (await page.locator('.oh-hold .ht-head').boundingBox())!;
    expect(head.y + head.height).toBeLessThan(DESKTOP.height);
    await expect(page.locator('.ht-total .t-pl')).toHaveText('+NT$23,200(+1.69%)');
    await expectNoHorizontalScroll(page);
  });

  test('走勢：滑過看讀數，離開收起', async ({ page }) => {
    await openView(page, 'overview/home', DESKTOP);
    const plot = page.locator('.ov-trend.hero .ov-plot');
    const box = (await plot.boundingBox())!;
    const line = (await page.locator('.ov-trend.hero path.main').boundingBox())!;
    expect(line.x - box.x).toBeLessThanOrEqual(2);
    expect(box.x + box.width - (line.x + line.width)).toBeLessThanOrEqual(2);

    await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2);
    const tip = page.locator('.ov-tip');
    await expect(tip).toContainText('2026-09-22');
    await expect(tip).toContainText('淨資產');
    await expect(tip).toContainText('NT$1,856,643');
    await page.mouse.move(box.x + box.width / 2, box.y - 80);
    await expect(tip).toHaveCount(0);
  });

  test('區間：1Y 換資料、淨資產旁的區間變化跟著換', async ({ page }) => {
    await openView(page, 'overview/home', DESKTOP);
    await hero(page).getByRole('group', { name: '走勢區間' }).getByRole('button', { name: '1Y' }).click();
    await expect(hero(page).locator('[data-kpi="range"]')).toHaveText('1 年+NT$296,643+19.02%');
    expect(api.requests).toContain('GET /api/history?days=365');
    await expect(page.locator('.ov-ticks span').first()).toHaveText('2025-09');
    await hero(page).getByRole('button', { name: 'ALL' }).click();
    await expect(page.locator('.ov-ticks span')).toHaveText(['2023', '2024', '2025', '2026']);
    await expect(hero(page).locator('[data-kpi="range"]')).toContainText('全部 總資產');
  });

  test('待辦：點卡費開記一筆還款（帶好金額）、點偏離去投資 › 配置', async ({ page }) => {
    await openView(page, 'overview/home', DESKTOP);
    await todo(page).getByRole('button', { name: /信用卡 繳款/ }).click();
    const dialog = page.getByRole('dialog', { name: '記一筆還款' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel(/實付金額/)).toHaveValue('28,457');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await todo(page).getByRole('button', { name: /目標配置偏離/ }).click();
    await expect(page.getByRole('navigation', { name: '投資分頁' }).locator('[aria-current="page"]')).toContainText('配置');
  });

  test('待辦：券商沒登入 → 帶底色的第一項與按鈕；超過 5 項時「全部」展開', async ({ page }) => {
    const snap = brokenSnapshot();
    // 再兩筆本期未繳的負債，湊出超過 5 項
    const extra = (id: string, institution: string) => ({ ...snap.liabilities[0]!, id, institution });
    snap.liabilities.push(extra('lia-extra-1', '房貸'), extra('lia-extra-2', '車貸'));
    api = await mockApi(page, { ...designData, snapshot: snap }, { overrides: PREVIEW });
    await openView(page, 'overview/home', DESKTOP);
    const act = todo(page).locator('.td-item.is-act');
    await expect(act).toHaveCount(1);
    await expect(act).toContainText('券商行情未登入');
    // 按鈕是實心主色（跟著主題換色，不寫死色碼）
    const { btn, accent } = await act.locator('.td-btn').evaluate((el) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--accent)';
      document.body.append(probe);
      const accent = getComputedStyle(probe).color;
      probe.remove();
      return { btn: getComputedStyle(el).backgroundColor, accent };
    });
    expect(btn).toBe(accent);
    await expect(todo(page).locator('.td-item')).toHaveCount(5);
    await todo(page).getByRole('button', { name: '全部 6' }).click();
    await expect(todo(page).locator('.td-item')).toHaveCount(6);
    await expect(todo(page).locator('.td-item').nth(1)).toContainText('信用卡 待繳');
    // 設定是整頁（不是對話框）：直接停在券商連線
    await act.getByRole('button', { name: '前往登入' }).click();
    const settingsMain = page.getByRole('main', { name: '設定內容' });
    await expect(settingsMain).toBeVisible();
    await expect(
      settingsMain.getByRole('navigation', { name: '設定分類' }).getByRole('button', { name: '券商連線' }),
    ).toHaveAttribute('aria-current', 'page');
  });

  test('待辦：集保需要重新登入（有現金帳戶綁集保才問狀態）', async ({ page }) => {
    const snap = structuredClone(designData.snapshot);
    snap.cashLinks = {
      [snap.cash[0]!.id]: { source: 'tdcc', key: 'k', label: '集保', state: 'active', lastSyncedAt: null, lastAppliedAmount: 0 },
    };
    api = await mockApi(page, { ...designData, snapshot: snap }, {
      overrides: {
        ...PREVIEW,
        'GET /api/tdcc/status': (route) =>
          fulfillJson(route, {
            status: 'needs_action', configured: true, hasSession: false, secretStoreAvailable: true, cryptoAvailable: true,
            awaitingOtp: false, otpChannel: null, otpExpiresAt: null, otpResendAvailableAt: null,
            lastSyncAt: null, lastErrorCode: 'TDCC_NEEDS_VERIFICATION', lastError: '登入失效', lastErrorAt: null,
          }),
      },
    });
    await openView(page, 'overview/home', DESKTOP);
    const act = todo(page).locator('.td-item.is-act');
    await expect(act).toContainText('集保 e 存摺需要重新登入');
    await expect(act).toContainText('登入失效');
    await expect(page.getByRole('navigation', { name: '主導覽' }).getByLabel('4 件待辦')).toBeVisible();
  });

  test('全部持股 → 投資 › 持股；點一列開個股明細', async ({ page }) => {
    await openView(page, 'overview/home', DESKTOP);
    await page.locator('.ht-row', { hasText: '2330' }).click();
    await expect(page.getByRole('dialog', { name: '2330 台積電' })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '全部持股' }).click();
    await expect(page.getByRole('navigation', { name: '投資分頁' }).locator('[aria-current="page"]')).toContainText('持股');
  });

  test('⋯：記一筆還款（帶好信用卡）、調整目標配置', async ({ page }) => {
    await openView(page, 'overview/home', DESKTOP);
    await hero(page).getByRole('button', { name: '更多動作' }).click();
    await expect(page.getByRole('menuitem')).toHaveText(['記一筆還款 · 信用卡', '調整目標配置']);
    await page.getByRole('menuitem', { name: '調整目標配置' }).click();
    await expect(page.getByRole('dialog', { name: '目標配置' })).toBeVisible();
  });

  test('隱藏總資產：淨資產、待辦金額、三個數字、走勢刻度一起收起來', async ({ page }) => {
    await openView(page, 'overview/home', DESKTOP);
    await page.getByRole('button', { name: '隱藏總資產' }).click();
    await expect(hero(page).locator('.oh-big')).toHaveText(/••••••/);
    await expect(todo(page).locator('.td-v').first()).toHaveText(/••••••/);
    await expect(page.locator('.oh-stat dd').first()).toHaveText(/••••••/);
    await expect(page.locator('.ov-yaxis')).toHaveCount(0);
  });

  test('深色模式：底色、待辦急件底色跟著換', async ({ page }) => {
    api = await mockApi(page, { ...designData, snapshot: brokenSnapshot() }, { overrides: PREVIEW });
    await openView(page, 'overview/home', DESKTOP, { 'mywallet.appearance': 'dark' });
    const bg = await page.locator('.td-item.is-act').evaluate((el) => getComputedStyle(el).backgroundColor);
    const body = await page.locator('.wb-main').evaluate((el) => getComputedStyle(el.closest('.wb') ?? document.body).backgroundColor);
    expect(bg).not.toBe('rgb(255, 255, 255)');
    expect(body).not.toBe('rgb(251, 251, 250)');
  });

  test('唯讀（雲端不能改）：沒有 ⋯；點卡費去帳戶 › 負債，不開表單', async ({ page }) => {
    api = await mockApi(page, READ_ONLY);
    await openView(page, 'overview/home', DESKTOP);
    await expect(hero(page).locator('.oh-big')).toHaveText('NT$1,856,643');
    await expect(hero(page).getByRole('button', { name: '更多動作' })).toHaveCount(0);
    await todo(page).getByRole('button', { name: /信用卡 繳款/ }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: '帳戶分頁' }).locator('[aria-current="page"]')).toContainText('負債');
  });

  test('舊路徑 overview/holdings 自動導到投資 › 持股', async ({ page }) => {
    await openView(page, 'overview/holdings', DESKTOP);
    await expect(page.getByRole('navigation', { name: '投資分頁' }).locator('[aria-current="page"]')).toContainText('持股');
  });

  test('表格密度：緊密的列比寬鬆的矮', async ({ page }) => {
    const heights: number[] = [];
    for (const density of ['compact', 'comfortable']) {
      await openView(page, 'overview/home', DESKTOP, { 'mywallet.density': density });
      const row = page.locator('.ht-row', { hasText: '2330' });
      heights.push((await row.boundingBox())!.height);
    }
    expect(heights[0]!).toBeLessThan(heights[1]!);
  });

  test('AI 健檢：沒有淨資產區塊，直接是健檢內容', async ({ page }) => {
    await openView(page, 'overview/ai', DESKTOP);
    await expect(page.getByRole('button', { name: '開始分析' })).toBeVisible();
    await expect(page.locator('.oh-hero')).toHaveCount(0);
    await expect(page.locator('.ov-ai .ai-eyebrow')).toBeHidden();
    await expectNoHorizontalScroll(page);
  });
});

test.describe('手機 390×844', () => {
  test('首頁：走勢 → 資產組成 → 待辦 → 三個數字 → 持股；不橫向溢出', async ({ page }) => {
    await openView(page, 'overview/home', MOBILE);
    await expect(page.locator('.m-hero').getByRole('button', { name: '隱藏總資產' })).toHaveCount(1);
    const order = await page.locator('.oh-m > *').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? e.className));
    expect(order).toEqual(['走勢', '資產組成', 'td', 'oh-stats', '持股']);
    await expect(page.getByRole('region', { name: '資產配置分析' })).toHaveCount(0);
    await expect(todo(page).locator('.td-item')).toHaveCount(3);
    const holdings = page.getByRole('region', { name: '持股' });
    await expect(holdings.locator('.ov-mh-row')).toHaveCount(5);
    await expect(holdings.locator('.ov-mh-row').first().locator('.avg')).toHaveText('均價 NT$1,080');
    await expectNoHorizontalScroll(page);
    await page.setViewportSize({ width: 320, height: 844 });
    await expectNoHorizontalScroll(page);
    expect(await holdings.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  });

  test('待辦：點卡費開記一筆還款；持股：點列開個股明細、全部持股去投資', async ({ page }) => {
    await openView(page, 'overview/home', MOBILE);
    await todo(page).getByRole('button', { name: /信用卡 繳款/ }).click();
    await expect(page.getByRole('dialog', { name: '記一筆還款' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    const holdings = page.getByRole('region', { name: '持股' });
    await holdings.getByRole('button', { name: /^2603 長榮 明細/ }).click();
    await expect(page.getByRole('dialog', { name: '2603 長榮' })).toBeVisible();
    await page.keyboard.press('Escape');
    await holdings.getByRole('button', { name: '全部持股' }).click();
    await expect(page.getByRole('navigation', { name: '主選單' }).locator('[aria-current="page"]')).toContainText('投資');
  });

  test('急件：按鈕整寬、點擊範圍至少 40px', async ({ page }) => {
    api = await mockApi(page, { ...designData, snapshot: brokenSnapshot() }, { overrides: PREVIEW });
    await openView(page, 'overview/home', MOBILE);
    const btn = todo(page).locator('.td-item.is-act .td-btn');
    const box = (await btn.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(40);
    expect(box.width).toBeGreaterThan(300);
  });

  test('走勢：區間鈕換資料', async ({ page }) => {
    await openView(page, 'overview/home', MOBILE);
    const trend = page.getByRole('region', { name: '走勢' });
    await trend.getByRole('button', { name: '1Y' }).click();
    expect(await trend.getByRole('button', { name: '1Y' }).getAttribute('aria-pressed')).toBe('true');
    await expect(trend.locator('.ov-ticks span').first()).toHaveText('2025-09');
    expect(api.requests).toContain('GET /api/history?days=365');
  });

  test('⋯：記一筆還款、調整目標配置', async ({ page }) => {
    await openView(page, 'overview/home', MOBILE);
    await page.getByRole('button', { name: '更多動作' }).click();
    await expect(page.getByRole('menuitem')).toHaveText(['記一筆還款 · 信用卡', '調整目標配置']);
  });

  test('唯讀：沒有 ⋯；點卡費去帳戶，不開記帳表單', async ({ page }) => {
    api = await mockApi(page, READ_ONLY);
    await openView(page, 'overview/home', MOBILE);
    await expect(page.getByRole('button', { name: '更多動作' })).toHaveCount(0);
    await todo(page).getByRole('button', { name: /信用卡 繳款/ }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: '主選單' }).locator('[aria-current="page"]')).toContainText('帳戶');
  });

  test('AI 健檢：直接是健檢內容，開始分析鈕整寬', async ({ page }) => {
    await openView(page, 'overview/ai', MOBILE);
    const run = page.getByRole('button', { name: '開始分析' });
    await expect(run).toBeVisible();
    expect((await run.boundingBox())!.width).toBeGreaterThan(300);
    await expectNoHorizontalScroll(page);
  });
});
