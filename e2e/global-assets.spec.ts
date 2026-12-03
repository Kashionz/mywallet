/**
 * 美股與加密貨幣（桌機 1440×900、手機 390×844）：持股表的「佔總資產」欄與 USD 價格、
 * 四類的目標配置（目標條、建議、調整目標視窗）、新增持股選美股。
 *
 * 資料：設計稿的台股／現金，加一檔 AAPL（美股）與 0.5 BTC（加密貨幣），用
 * `backend-logic.compute`（`portfolio.compute` 的逐行移植）算出 snapshot ——
 * 數字跟後端同一條公式，不是手填的。
 *
 * 順便存截圖：`SHOTS_DIR=/some/dir E2E_PORT=1442 npx playwright test e2e/global-assets.spec.ts`
 */
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { compute, feeTable, quoteKey, type Quote, type RawPortfolio } from './fixtures/backend-logic';
import { DESIGN_NOW, DESIGN_TIMEZONE, DESIGN_TODAY, designData } from './fixtures/design-data';
import { collectPageErrors, fulfillJson, mockApi, type MockApi } from './fixtures/mock-api';
import type { Snapshot } from '../src/types';

const SHOTS_DIR = process.env.SHOTS_DIR ? path.resolve(process.env.SHOTS_DIR) : '';

test.use({
  locale: 'zh-TW',
  timezoneId: DESIGN_TIMEZONE,
  contextOptions: { reducedMotion: 'reduce' },
});

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const USD = 32;

/** 設計稿的持股反推回 raw（批次原樣帶著）＋ 美股、加密貨幣 */
function globalSnapshot(): Snapshot {
  const base = designData.snapshot;
  const raw: RawPortfolio = {
    version: 1,
    stocks: [
      ...base.stocks.map((s) => ({
        id: s.id,
        symbol: s.symbol,
        name: s.name,
        market: s.market,
        dividends: s.dividends,
        lots: s.lots.map((l) => ({ id: l.id ?? '', shares: l.shares, cost: l.cost, broker: l.broker ?? '', note: l.note ?? '' })),
      })),
      {
        id: 'stk-aapl',
        symbol: 'AAPL',
        name: 'Apple',
        market: 'US',
        dividends: 0,
        lots: [{ id: 'lot-aapl', shares: 60, cost: 250, broker: '', note: '' }],
      },
      {
        id: 'stk-btc',
        symbol: 'BTC',
        name: '比特幣',
        market: 'CRYPTO',
        dividends: 0,
        lots: [{ id: 'lot-btc', shares: 0.5, cost: 60_000, broker: '', note: '' }],
      },
    ],
    cash: base.cash.map((c) => ({ id: c.id, institution: c.institution, currency: c.currency, amount: c.amount, note: c.note })),
    liabilities: [],
    targets: { stock: 50, usStock: 20, crypto: 5, cash: 25 },
  };

  const quote = (symbol: string, price: number, change: number, source: string, label: string): Quote => ({
    symbol,
    name: null,
    price,
    previousClose: price - change,
    change,
    changePercent: null,
    openPrice: null,
    highPrice: null,
    lowPrice: null,
    isClose: true,
    date: DESIGN_TODAY,
    source,
    sourceLabel: label,
  });
  const quotes: Record<string, Quote> = {};
  for (const s of base.stocks) {
    quotes[s.symbol] = quote(s.symbol, s.price, s.change ?? 0, 'sinopac', '永豐金');
  }
  quotes[quoteKey('AAPL', 'US')] = quote('AAPL', 337.02, 2.5, 'yahoo', 'Yahoo Finance');
  quotes[quoteKey('BTC', 'CRYPTO')] = quote('BTC', 83_718, -1200, 'binance', 'Binance');

  const rates = { ...base.fx.rates, USD };
  const core = compute(raw, quotes, rates, feeTable({ twDiscount: base.fees.discount, twMinFee: base.fees.minFee }));
  return {
    ...base,
    ...core,
    sparklines: { ...base.sparklines, BTC: [80_500, 81_200, 80_900, 82_100, 82_800, 82_400, 83_718] },
    liabilities: base.liabilities,
    fx: { ...base.fx, rates },
    // compute 的負債是空的（這裡只測資產），淨資產跟著總資產
    totals: { ...core.totals, liabilities: 0, netWorth: core.totals.total },
  } as Snapshot;
}

const data = () => ({ ...designData, snapshot: globalSnapshot() });

let api: MockApi;
let errors: string[];

test.beforeEach(async ({ page }) => {
  errors = collectPageErrors(page);
  await page.clock.setFixedTime(DESIGN_NOW);
});

test.afterEach(() => {
  expect(api.unmocked, '有請求沒被 mock 到').toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

async function openView(page: Page, view: string, size: { width: number; height: number }, overrides = {}) {
  api = await mockApi(page, data(), { overrides });
  await page.setViewportSize(size);
  await page.addInitScript((v) => localStorage.setItem('mywallet.view', v), view);
  await page.goto('/', { waitUntil: 'networkidle' });
}

async function shoot(page: Page, name: string) {
  if (!SHOTS_DIR) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`), animations: 'disabled' });
}

test.describe('桌機', () => {
  test('持股表：佔總資產一欄；美股、加密貨幣的價格是 USD、數量可以有小數', async ({ page }) => {
    await openView(page, 'invest/holdings', DESKTOP);
    const snap = globalSnapshot();
    const headers = await page.getByRole('columnheader').allTextContents();
    expect(headers.map((h) => h.replace(/[ ↑↓]/g, ''))).toContain('佔總資產');

    const aapl = page.locator('.ht-row', { hasText: 'AAPL' });
    await expect(aapl.locator('.c-price')).toHaveText('US$337.02');
    // 均價含買進手續費：mock 報價沒帶類型 → 以個股 0.08% 估（250 × 1.0008）
    await expect(aapl.locator('.c-avg')).toHaveText('US$250.20');
    const aaplRow = snap.stocks.find((s) => s.symbol === 'AAPL')!;
    expect(aaplRow.marketValue).toBeCloseTo(60 * 337.02 * USD, 2);
    await expect(aapl.locator('.c-share')).toHaveText(`${aaplRow.assetPct!.toFixed(1)}%`);

    const btc = page.locator('.ht-row', { hasText: 'BTC' });
    await expect(btc.locator('.c-qty')).toHaveText('0.5');
    await expect(btc.locator('.c-price')).toHaveText('US$83,718');
    await expect(btc.locator('.c-avg')).toHaveText('US$60,000');
    await expect(btc.locator('.c-mv')).toContainText('NT$');
    await expect(btc.locator('.c-pl')).toContainText('NT$');
    await expect(btc.locator('.day-candle svg rect')).toHaveCount(1);
    await expect(btc.locator('.day-candle-pct')).toHaveText('−1.41%');
    await expect(aapl.locator('.day-candle-pct')).toHaveText('+0.75%');
    await expect(page.locator('.ht-row .heat')).toHaveCount(0);
    const clipped = await page.locator('.ht').evaluate((table) =>
      [...table.querySelectorAll('.c-pl .value, .c-pl .pp, .c-mv, .t-mv, .ht-head .th:nth-child(8), .t-cost')]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.textContent),
    );
    expect(clipped).toEqual([]);
    await page.setViewportSize({ width: 1320, height: 900 });
    expect(await page.locator('.ht').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const narrowClipped = await page.locator('.ht').evaluate((table) =>
      [...table.querySelectorAll('.c-pl .value, .c-pl .pp, .c-mv, .t-mv, .ht-head .th:nth-child(8), .t-cost')]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.textContent),
    );
    expect(narrowClipped).toEqual([]);
    const candleMarketGap = await btc.evaluate((row) => {
      const change = row.querySelector('.day-candle-pct')!;
      const marketValue = row.querySelector('.c-mv')!;
      const text = document.createRange();
      text.selectNodeContents(marketValue);
      return text.getBoundingClientRect().left - change.getBoundingClientRect().right;
    });
    expect(candleMarketGap).toBeLessThanOrEqual(36);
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
    await shoot(page, 'global-holdings-1320');
    await page.setViewportSize(DESKTOP);

    // 各檔 ＋ 現金 = 100%（合計列是全部持股佔總資產）
    const total = snap.totals.stockMarketValue / snap.totals.total;
    await expect(page.locator('.ht-total .t-share')).toHaveText(`${(total * 100).toFixed(1)}%`);

    // 個股明細彈窗：匯率、市場、手續費不估算
    await btc.click();
    const detail = page.getByRole('dialog', { name: 'BTC 比特幣' });
    await expect(page.locator('.ht-detail')).toHaveCount(0);
    await expect(detail).toContainText('加密貨幣');
    await expect(detail).toContainText('1 USD = 32.000 TWD');
    await expect(detail).toContainText('不估算');
    await shoot(page, 'global-holdings');
    await detail.getByRole('button', { name: '關閉' }).click();
    await expect(detail).toHaveCount(0);
    await page.getByRole('columnheader', { name: '未實現損益' }).getByRole('button').click();
    const sortedPlHeader = page.getByRole('columnheader', { name: '未實現損益 ↓' });
    expect(await sortedPlHeader.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  });

  test('目標配置：四條目標條、多類的建議句子、依類別分段的逐檔建議', async ({ page }) => {
    await openView(page, 'invest/targets', DESKTOP);
    // 主數字是偏離最大的加密貨幣，摘要列的標籤講出來
    await expect(page.locator('.ps-label')).toHaveText('加密貨幣超配');
    await expect(page.locator('.ps-stat').first()).toContainText('建議賣出加密貨幣');
    await expect(page.locator('.ps-stat').nth(1)).toContainText('50 / 20 / 5 / 25');
    await expect(page.locator('.ps-stat').nth(1)).toContainText('台股 / 海外股 / 加密貨幣 / 現金 目標');
    // 四類都有了：沒有「加入類別」
    await expect(page.locator('.tgb-add')).toHaveCount(0);
    const bars = page.locator('.tgb-name');
    await expect(bars).toHaveText(['台股', '海外股', '加密貨幣', '現金']);
    // 每一類的差額寫在各自那一列；不再有重複金額的建議句
    await expect(page.getByRole('group', { name: '加密貨幣' })).toContainText('建議賣出');

    const list = page.getByRole('region', { name: '再平衡建議' });
    await expect(list.locator('.rb-group')).not.toHaveCount(0);
    await expect(list.locator('.rb-row', { hasText: 'BTC' })).toContainText('賣出');
    await shoot(page, 'global-targets');
  });

  test('調整目標：四格，送出四個鍵', async ({ page }) => {
    let body: Record<string, unknown> | null = null;
    await openView(page, 'invest/targets', DESKTOP, {
      'POST /api/targets': async (route: Parameters<typeof fulfillJson>[0]) => {
        body = route.request().postDataJSON();
        await fulfillJson(route, globalSnapshot());
      },
    });
    await page.locator('.ps-actions').getByRole('button', { name: '調整目標' }).click();
    const dlg = page.getByRole('dialog', { name: '目標配置' });
    await expect(dlg.getByLabel('海外股（%）')).toHaveValue('20');
    await expect(dlg.getByLabel('加密貨幣（%）')).toHaveValue('5');
    // 設了海外股／加密貨幣：沒有只管台股／現金的常用比例
    await expect(dlg.getByRole('radiogroup', { name: '常用比例' })).toHaveCount(0);
    await dlg.getByLabel('加密貨幣（%）').fill('10');
    await dlg.getByLabel('現金（%）').fill('20');
    await expect(dlg.locator('.fm-summary')).toContainText('50.0 / 20.0 / 10.0 / 20.0');
    await shoot(page, 'global-targets-modal');
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg).toHaveCount(0);
    expect(body).toMatchObject({ stock: 50, usStock: 20, crypto: 10, cash: 20 });
  });

  test('新增持股選美股：一個股數欄（可小數）、成本價是 USD', async ({ page }) => {
    let body: Record<string, unknown> | null = null;
    await openView(page, 'invest/holdings', DESKTOP, {
      'POST /api/stocks': async (route: Parameters<typeof fulfillJson>[0]) => {
        body = route.request().postDataJSON();
        await fulfillJson(route, globalSnapshot());
      },
    });
    await page.locator('.ps-actions').getByRole('button', { name: '新增持股' }).click();
    const dlg = page.getByRole('dialog', { name: '新增持股' });
    await dlg.getByRole('radiogroup', { name: '市場' }).getByRole('radio', { name: '美股' }).click();
    await dlg.getByLabel('股票代碼').fill('nvda');
    await dlg.getByLabel('第 1 批 股數').fill('2.5');
    await dlg.getByLabel('第 1 批 成本價').fill('120');
    await expect(dlg.locator('.mf-lot-cols')).toContainText('成本價（USD）');
    await expect(dlg.locator('.fm-summary')).toContainText('USD 300.00');
    await shoot(page, 'global-stock-modal');
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg).toHaveCount(0);
    expect(body).toMatchObject({ symbol: 'NVDA', market: 'US', lots: [{ shares: 2.5, cost: 120, broker: '' }] });
  });

  for (const size of [DESKTOP, MOBILE]) {
    test(`同步庫存整合幣安現貨：${size.width} 寬新幣種填入買入成本才會套用，切換來源後可正常關閉`, async ({ page }) => {
      let body: Record<string, unknown> | null = null;
      const plan = {
        ok: true,
        items: [{ symbol: 'SOL', name: 'SOL', action: 'add', localShares: 0, remoteShares: 2.5,
          otherShares: 0, untaggedShares: 0, avgCost: null, removesStock: false, stockDividends: 0 }],
        actionable: ['SOL'], removable: [],
      };
      await openView(page, 'invest/holdings', size, {
        'GET /api/sync/sinopac/plan': (route: Parameters<typeof fulfillJson>[0]) => fulfillJson(route, {
          ok: true, provider: 'sinopac', providerLabel: '永豐', items: [], counts: {}, actionable: [], removable: [], needsTagging: [],
        }),
        'GET /api/binance/status': (route: Parameters<typeof fulfillJson>[0]) => fulfillJson(route, { configured: true }),
        'GET /api/binance/plan': (route: Parameters<typeof fulfillJson>[0]) => fulfillJson(route, plan),
        'POST /api/binance/apply': async (route: Parameters<typeof fulfillJson>[0]) => {
          body = route.request().postDataJSON();
          await fulfillJson(route, globalSnapshot());
        },
      });
      await page.getByRole('button', { name: '更多動作' }).click();
      await expect(page.getByRole('menuitem', { name: '同步幣安現貨' })).toHaveCount(0);
      if (size === MOBILE) await page.getByRole('menuitem', { name: '同步庫存', exact: true }).click();
      else {
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: '同步庫存', exact: true }).click();
      }
      const dlg = page.getByRole('dialog', { name: '同步庫存', exact: true });
      await expect(dlg.getByRole('radio', { name: '永豐', exact: true })).toHaveAttribute('aria-checked', 'true');
      expect(api.requests.some((request) => request.includes('/api/binance/'))).toBe(false);
      await dlg.getByRole('radio', { name: '幣安現貨' }).click();
      await expect(dlg.getByRole('radio', { name: '幣安現貨' })).toHaveAttribute('aria-checked', 'true');
      await expect(dlg.getByRole('checkbox', { name: '同步 SOL' })).not.toBeChecked();
      await expect(dlg.getByRole('button', { name: '套用 0 種' })).toBeDisabled();
      await expect(dlg.getByRole('button', { name: '重新比對' })).toHaveCount(0);
      await expect(dlg.getByRole('button', { name: '更換 API Key' })).toHaveCount(0);
      await dlg.getByRole('checkbox', { name: '同步 SOL' }).check();
      await dlg.getByRole('button', { name: '套用 1 種' }).click();
      await expect(dlg).toContainText('請填寫 SOL 的買入成本');
      expect(body).toBeNull();
      await dlg.getByRole('spinbutton', { name: 'SOL 買入成本' }).fill('75');
      await dlg.getByRole('button', { name: '套用 1 種' }).click();
      await expect.poll(() => body).toMatchObject({ symbols: ['SOL'], costs: { SOL: 75 }, removeSymbols: [] });
      await expect(dlg.getByRole('status')).toHaveText('已同步 1 種，移除 0 種幣安批次。');
      await expect(dlg.getByRole('button', { name: '套用 0 種' })).toBeDisabled();
      await expect(dlg.getByRole('checkbox', { name: '同步 SOL' })).not.toBeChecked();
      await dlg.getByRole('radio', { name: '永豐', exact: true }).click();
      await expect(dlg).toContainText('本地持倉與券商庫存一致');
      await expect(dlg.getByRole('radio', { name: '永豐', exact: true })).toHaveAttribute('aria-checked', 'true');
      expect(await dlg.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      await page.keyboard.press('Escape');
      await expect(dlg).toHaveCount(0);
      await expect(size === MOBILE ? page.getByRole('button', { name: '更多動作' }) : page.getByRole('button', { name: '同步庫存', exact: true })).toBeFocused();
    });
  }

  test('同步庫存：唯讀環境不提供幣安來源，也不查詢幣安', async ({ page }) => {
    await openView(page, 'invest/holdings', DESKTOP, {
      'GET /api/snapshot': (route: Parameters<typeof fulfillJson>[0]) => fulfillJson(route, {
        ...globalSnapshot(), capabilities: { brokerActions: true, edit: false, remoteSync: false },
      }),
      'GET /api/sync/sinopac/plan': (route: Parameters<typeof fulfillJson>[0]) => fulfillJson(route, {
        ok: true, provider: 'sinopac', providerLabel: '永豐', items: [], counts: {}, actionable: [], removable: [], needsTagging: [],
      }),
    });
    await page.getByRole('button', { name: '同步庫存', exact: true }).click();
    const dlg = page.getByRole('dialog', { name: '同步庫存', exact: true });
    await expect(dlg.getByRole('radio', { name: '永豐', exact: true })).toBeVisible();
    await expect(dlg.getByRole('radio', { name: '幣安現貨' })).toHaveCount(0);
    expect(api.requests.some((request) => request.includes('/api/binance/'))).toBe(false);
  });

  test('幣安未設定：同步庫存可直接前往設定，金鑰不在同步視窗輸入', async ({ page }) => {
    await openView(page, 'invest/holdings', DESKTOP, {
      'GET /api/sync/sinopac/plan': (route: Parameters<typeof fulfillJson>[0]) => fulfillJson(route, {
        ok: true, provider: 'sinopac', providerLabel: '永豐', items: [], counts: {}, actionable: [], removable: [], needsTagging: [],
      }),
      'GET /api/binance/status': (route: Parameters<typeof fulfillJson>[0]) => fulfillJson(route, { configured: false }),
    });
    await page.getByRole('button', { name: '同步庫存', exact: true }).click();
    const sync = page.getByRole('dialog', { name: '同步庫存', exact: true });
    await sync.getByRole('radio', { name: '幣安現貨' }).click();
    await expect(sync.getByLabel('API Key', { exact: true })).toHaveCount(0);
    await sync.getByRole('button', { name: '前往幣安設定' }).click();
    // 設定是整頁（不是 modal）：同步視窗收掉，設定頁停在幣安那一類
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('main', { name: '設定內容' })).toBeVisible();
    await expect(
      page.getByRole('navigation', { name: '設定分類' }).getByRole('button', { name: '幣安' }),
    ).toHaveAttribute('aria-current', 'page');
    const settings = page.locator('.stp-body');
    await expect(settings.getByLabel('API Key', { exact: true })).toBeVisible();
    await expect(settings).toContainText('尚未設定');
    expect(api.requests.some((request) => request.includes('/api/binance/plan'))).toBe(false);
  });
});

test.describe('再平衡試算', () => {
  for (const [name, size] of [['桌機', DESKTOP], ['手機', MOBILE]] as const) {
    test(`${name}：每個股票類別一個金額欄，套用建議後各類都回到目標、現金補差額`, async ({ page }) => {
      await openView(page, 'invest/targets', size);
      await page.getByRole('button', { name: '更多動作' }).click();
      await page.getByRole('menuitem', { name: '再平衡試算' }).click();
      const dlg = page.getByRole('dialog', { name: '再平衡試算' });
      for (const label of ['台股買賣金額', '海外股買賣金額', '加密貨幣買賣金額']) await expect(dlg.getByLabel(label)).toBeVisible();
      await expect(dlg).toContainText('目前偏離最大的是加密貨幣');
      await dlg.getByRole('button', { name: '套用建議' }).click();
      await expect(dlg.getByLabel('加密貨幣買賣金額')).toHaveValue(/^−/);
      await expect(dlg).toContainText('調整之後各類都落在目標');
      const rows = dlg.getByRole('table', { name: '試算結果' }).getByRole('row');
      await expect(rows).toHaveCount(5);
      await shoot(page, `global-sim-${size === DESKTOP ? 'desktop' : 'mobile'}`);
      // 只買海外股、不賣別的：現金不夠 → 講出來
      await dlg.getByRole('button', { name: '清除' }).click();
      await dlg.getByLabel('海外股買賣金額').fill('5,000,000');
      await expect(dlg.locator('.iv-sim-notice')).toHaveText('現金不夠付這麼多買進。');
    });
  }
});

test.describe('手機', () => {
  test('加密貨幣持股：列表標台幣、明細標出美元單價與台幣市值', async ({ page }) => {
    await openView(page, 'invest/holdings', MOBILE);
    const holdings = page.getByRole('region', { name: '持股' });
    await expect(holdings.locator('.mh-head')).toContainText('市值');
    await expect(holdings.locator('.mh-head')).toContainText('未實現損益');
    await holdings.locator('.mh-row', { hasText: 'BTC' }).click();
    const detail = page.getByRole('dialog', { name: /BTC/ });
    await expect(detail.locator('.sd-num .mv')).toContainText('NT$');
    await expect(detail.locator('.sd-facts')).toContainText('US$60,000');
    await expect(detail.locator('.sd-facts')).toContainText('US$83,718');
    await expect(detail.getByRole('region', { name: '近期價格走勢' })).toHaveCount(0);
    await shoot(page, 'global-crypto-detail-mobile');
  });

  test('投資 › 目標：四條目標條', async ({ page }) => {
    await openView(page, 'invest/targets', MOBILE);
    await expect(page.locator('.iv-mg .tgb-name')).toHaveText(['台股', '海外股', '加密貨幣', '現金']);
    await expect(page.locator('.iv-mg-title')).toContainText('50 / 20 / 5 / 25');
    await shoot(page, 'global-targets-mobile');
  });
});
