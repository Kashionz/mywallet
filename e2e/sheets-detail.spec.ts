/**
 * 手機的明細、試算與同步彈出：只有真的瀏覽器才量得到的那幾件事 ——
 * 點在哪裡算勾選、捲到哪裡、焦點在哪裡，以及寫入之後的結果有沒有講清楚。
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { DESIGN_NOW, DESIGN_TIMEZONE, designData } from './fixtures/design-data';
import { collectPageErrors, fulfillJson, mockApi, type MockApi, type RouteHandler } from './fixtures/mock-api';

test.use({ locale: 'zh-TW', timezoneId: DESIGN_TIMEZONE, contextOptions: { reducedMotion: 'reduce' } });

const item = (symbol: string, name: string, action: string, local: unknown, broker: unknown, x = {}) =>
  ({ symbol, name, action, local, broker, otherShares: 0, untaggedShares: 0, dividends: null, ...x });
const PLAN = {
  ok: true, provider: 'sinopac', providerLabel: '永豐', counts: {}, actionable: ['2330', '2317'], recommended: [], removable: ['3008'], needsTagging: [],
  items: [
    item('2330', '台積電', 'update', { shares: 1000, avgCost: 1150 }, { shares: 1200, avgCost: 1150 }),
    item('2317', '鴻海', 'add', null, { shares: 1000, avgCost: 180 }),
    item('3008', '大立光', 'local-only', { shares: 20, avgCost: 2500 }, null, { removesStock: true, stockDividends: 0 }),
  ],
};
const json = (body: unknown, status = 200): RouteHandler => (r) => fulfillJson(r, body, status);

let api: MockApi;
let errors: string[];

async function start(page: Page, view: string, overrides: Record<string, RouteHandler> = {}, { width = 390, height = 844, ignore = [] as RegExp[] } = {}) {
  errors = collectPageErrors(page, ignore);
  const data = { ...designData, snapshot: { ...designData.snapshot, cashLinks: {} } } as typeof designData;
  api = await mockApi(page, data, { overrides });
  await page.clock.setFixedTime(DESIGN_NOW);
  await page.setViewportSize({ width, height });
  await page.addInitScript((v) => localStorage.setItem('mywallet.view', v), view);
  await page.goto('/', { waitUntil: 'networkidle' });
}

test.afterEach(() => {
  expect(api.unmocked, '有請求沒被 mock 到').toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

const menu = async (page: Page, name: string) => {
  await page.getByRole('button', { name: '更多動作' }).first().click();
  await page.getByRole('menuitem', { name, exact: true }).click();
};
const openSync = async (page: Page) => {
  await menu(page, '同步庫存');
  return page.getByRole('dialog', { name: '同步庫存', exact: true });
};
/** 元素整個落在彈出的可視內容區裡（沒被操作列、標題列蓋住） */
const inView = (el: Locator) =>
  el.evaluate((node) => {
    const r = node.getBoundingClientRect();
    const b = node.closest('.modal-body')!.getBoundingClientRect();
    return r.top >= b.top - 1 && r.bottom <= b.bottom + 1;
  });

test.describe('手機個股明細', () => {
  const open = async (page: Page) => {
    await start(page, 'invest/holdings');
    await page.getByRole('button', { name: '2330 台積電 明細' }).click();
    return page.getByRole('dialog', { name: '2330 台積電' });
  };

  test('拆股取消後回到原本捲到的地方，焦點在剛才那一顆；重新打開從最上面開始', async ({ page }) => {
    const detail = await open(page);
    const body = detail.locator('.modal-body');
    await body.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const top = await body.evaluate((el) => el.scrollTop);
    expect(top).toBeGreaterThan(200);
    await detail.getByRole('button', { name: '拆股／合股' }).click();
    await page.getByRole('dialog', { name: '拆股／合股 · 2330' }).getByRole('button', { name: '取消' }).click();
    await expect(detail.getByRole('button', { name: '拆股／合股' })).toBeFocused();
    expect(Math.abs((await body.evaluate((el) => el.scrollTop)) - top)).toBeLessThanOrEqual(2);

    await page.keyboard.press('Escape');
    await expect(detail).toHaveCount(0);
    await page.getByRole('button', { name: '2330 台積電 明細' }).click();
    await expect(detail).toBeVisible();
    expect(await body.evaluate((el) => el.scrollTop)).toBe(0);
  });

  test('在最下緣展開賣出試算：內容自己捲進來，右邊的實收還在', async ({ page }) => {
    const detail = await open(page);
    const body = detail.locator('.modal-body');
    const fold = detail.locator('.mx-sd-sell');
    // 讓收合列剛好停在內容區的最下面
    await fold.evaluate((el) => {
      const b = el.closest('.modal-body')!;
      b.scrollTop += el.getBoundingClientRect().bottom - b.getBoundingClientRect().bottom + 16;
    });
    const before = await body.evaluate((el) => el.scrollTop);
    const toggle = detail.getByRole('button', { name: /^全部賣出試算/ });
    await toggle.click();
    await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(before + 80);
    await expect.poll(() => inView(fold)).toBe(true);
    await expect(toggle).toContainText('實收 NT$');
  });
});

test.describe('手機同步庫存', () => {
  test('更新的卡整張都能點；移除的卡只有勾選框能點', async ({ page }) => {
    await start(page, 'invest/holdings', { 'GET /api/sync/sinopac/plan': json(PLAN) });
    const dlg = await openSync(page);
    const update = dlg.getByRole('checkbox', { name: '同步 台積電' });
    const card = dlg.locator('.mx-diff', { hasText: '台積電' });
    await card.click({ position: { x: 200, y: 100 } });
    await expect(update).toBeChecked();
    await card.click({ position: { x: 150, y: 24 } });
    await expect(update).not.toBeChecked();

    const remove = dlg.getByRole('checkbox', { name: '移除 大立光' });
    const gone = dlg.locator('.mx-diff', { hasText: '大立光' });
    for (const position of [{ x: 70, y: 26 }, { x: 200, y: 100 }]) {
      await gone.click({ position });
      await expect(remove).not.toBeChecked();
    }
    await remove.click();
    await expect(remove).toBeChecked();
  });

  test('前後兩格同一個單位，差多少寫出來', async ({ page }) => {
    await start(page, 'invest/holdings', { 'GET /api/sync/sinopac/plan': json(PLAN) });
    const card = (await openSync(page)).locator('.mx-diff', { hasText: '台積電' });
    await expect(card).toContainText('1,000 股');
    await expect(card).toContainText('1,200 股');
    await expect(card).toContainText('差 +200 股');
    await expect(card).not.toContainText('1 張');
  });

  test('套用成功、重新比對失敗：結果還在、不能再套一次、可以重新查詢', async ({ page }) => {
    let writes = 0;
    await start(page, 'invest/holdings', {
      'GET /api/sync/sinopac/plan': (r) => (writes === 0 ? fulfillJson(r, PLAN) : fulfillJson(r, { detail: '永豐連線逾時' }, 502)),
      'POST /api/sync/sinopac/apply': (r) => { writes += 1; return fulfillJson(r, { ...designData.snapshot, syncResult: { count: 1, skipped: [] } }); },
    }, { ignore: [/502/] });
    const dlg = await openSync(page);
    await dlg.getByRole('checkbox', { name: '同步 台積電' }).check();
    await dlg.getByRole('button', { name: '套用 1 檔' }).click();
    await expect(dlg.getByRole('status')).toContainText('已同步 1 檔。重新讀取差異失敗：永豐連線逾時');
    await expect(dlg.getByRole('button', { name: /^套用/ })).toHaveCount(0);
    await expect(dlg.getByRole('checkbox')).toHaveCount(0);
    await expect(dlg.getByRole('button', { name: '重新查詢' })).toBeVisible();
    expect(writes).toBe(1);
    await dlg.getByRole('button', { name: '完成' }).click();
    await expect(dlg).toHaveCount(0);
  });

  test('券商查不到部位：不說「一致」', async ({ page }) => {
    await start(page, 'invest/holdings', { 'GET /api/sync/sinopac/plan': json({ ...PLAN, actionable: [], items: [PLAN.items[2]], brokerEmpty: true }) });
    const dlg = await openSync(page);
    await expect(dlg.getByRole('status')).toContainText('有 1 檔在券商查不到');
    await expect(dlg).not.toContainText('沒有需要同步的項目');
  });

  test('來源的方向鍵只移動焦點，按 Enter 才切換，切過去之後焦點還在', async ({ page }) => {
    await start(page, 'invest/holdings', {
      'GET /api/sync/sinopac/plan': json(PLAN),
      'GET /api/sync/fubon/plan': json({ ...PLAN, provider: 'fubon', providerLabel: '富邦', items: [], actionable: [], removable: [] }),
    });
    const dlg = await openSync(page);
    await expect(dlg.getByRole('checkbox', { name: '同步 台積電' })).toBeVisible();
    await dlg.getByRole('radio', { name: '永豐' }).focus();
    await page.keyboard.press('ArrowRight');
    const fubon = dlg.getByRole('radio', { name: '富邦' });
    await expect(fubon).toBeFocused();
    await expect(dlg.getByRole('radio', { name: '永豐' })).toBeChecked();
    expect(api.requests.some((r) => r.includes('/fubon/plan'))).toBe(false);
    await page.keyboard.press('Enter');
    await expect(fubon).toBeChecked();
    await expect(dlg).toContainText('沒有需要同步的項目');
    await expect(fubon).toBeFocused();
  });

  test('幣安：新增的幣種沒填成本，錯誤標在那一格、捲進畫面、直接可以打字', async ({ page }) => {
    const coin = (symbol: string, action: string) => ({ symbol, name: symbol, action, localShares: action === 'add' ? 0 : 1, remoteShares: 2, otherShares: 0, untaggedShares: 0, avgCost: null, removesStock: false, stockDividends: 0 });
    await start(page, 'invest/holdings', {
      'GET /api/sync/sinopac/plan': json(PLAN),
      'GET /api/binance/status': json({ configured: true }),
      'GET /api/binance/plan': json({ ok: true, actionable: ['BTC', 'ETH', 'SOL'], removable: [], items: [coin('BTC', 'update'), coin('ETH', 'update'), coin('SOL', 'add')] }),
    });
    const dlg = await openSync(page);
    await dlg.getByRole('radio', { name: '幣安現貨' }).click();
    await dlg.getByRole('checkbox', { name: '同步 SOL' }).check();
    await dlg.locator('.modal-body').evaluate((el) => { el.scrollTop = 0; });
    await dlg.getByRole('button', { name: '套用 1 種' }).click();
    const cost = dlg.getByRole('spinbutton', { name: 'SOL 買入成本' });
    await expect(cost).toBeFocused();
    await expect(cost).toHaveAttribute('aria-invalid', 'true');
    await expect(dlg.getByText('請填買入成本', { exact: true })).toBeVisible();
    expect(await inView(cost)).toBe(true);
    await cost.fill('75');
    await expect(cost).not.toHaveAttribute('aria-invalid', 'true');
  });
});

test('手機同步帳戶：忽略一個帳戶，已經勾好的留著；可以復原', async ({ page }) => {
  const row = (key: string, label: string, action: string, local: number | null) => ({
    key, label, currency: 'TWD', sourceAmount: 2000, available: null, asOf: null, cashId: local === null ? null : `cash-${key}`,
    institution: local === null ? null : label, localAmount: local, diff: local === null ? null : 2000 - local, localDrift: null, recentLedger: false, action, hint: '',
  });
  let ignored = false;
  const calls: unknown[] = [];
  const plan = () => ({
    ok: true, source: 'sinopac', sourceLabel: '永豐證券交割戶', counts: { unbound: ignored ? 0 : 1 }, actionable: ['a'], recommended: [], candidates: { u: [] }, notes: [],
    items: [row('u', '舊帳戶', ignored ? 'ignored' : 'unbound', null), row('a', '玉山活存', 'update', 1000)],
  });
  await start(page, 'funds/accounts', {
    'GET /api/cash-sync/sinopac/plan': (r) => fulfillJson(r, plan()),
    'POST /api/cash-sync/sinopac/ignore': (r) => {
      const body = r.request().postDataJSON() as { ignored: boolean };
      calls.push(body);
      ignored = body.ignored;
      return fulfillJson(r, { ok: true });
    },
  });
  await menu(page, '同步帳戶');
  const dlg = page.getByRole('dialog', { name: '同步帳戶' });
  await dlg.getByRole('checkbox', { name: '更新 玉山活存' }).check();
  await dlg.getByRole('button', { name: '忽略', exact: true }).click();
  await expect(dlg.getByRole('status')).toContainText('已忽略這個帳戶');
  await expect(dlg.getByRole('checkbox', { name: '更新 玉山活存' })).toBeChecked();
  await expect(dlg.getByRole('button', { name: '套用 1 個項目' })).toBeEnabled();
  await dlg.getByRole('button', { name: '復原' }).click();
  await expect(dlg.getByRole('button', { name: '忽略', exact: true })).toBeVisible();
  await expect(dlg.getByRole('checkbox', { name: '更新 玉山活存' })).toBeChecked();
  expect(calls).toHaveLength(2);
});

test.describe('手機的目標配置彈出（從總覽頁首的 ⋯ 打開）', () => {
  test('目標配置：點名稱就選起整格重打；關閉建議要先確認', async ({ page }) => {
    const sent: unknown[] = [];
    await start(page, 'overview/home', {
      'POST /api/targets': (r) => { sent.push(r.request().postDataJSON()); return fulfillJson(r, designData.snapshot); },
    });
    await menu(page, '調整目標配置');
    const dlg = page.getByRole('dialog', { name: '目標配置' });
    await dlg.locator('.mx-tg-row', { hasText: '台股' }).locator('b').first().click();
    const stock = dlg.getByLabel('台股（%）');
    await expect(stock).toBeFocused();
    await expect.poll(() => stock.evaluate((el: HTMLInputElement) => (el.selectionEnd ?? 0) - (el.selectionStart ?? 0))).toBe(2);
    await page.keyboard.type('60');
    await expect(stock).toHaveValue('60');

    await dlg.getByRole('button', { name: '關閉建議' }).click();
    const confirm = page.getByRole('alertdialog', { name: '關閉再平衡建議' });
    await confirm.getByRole('button', { name: '取消' }).click();
    await expect(confirm).toHaveCount(0);
    expect(sent).toEqual([]);
    await dlg.getByRole('button', { name: '關閉建議' }).click();
    await confirm.getByRole('button', { name: '關閉建議' }).click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toMatchObject({ stock: 0, usStock: 0, crypto: 0, cash: 0 });
    await expect(dlg).toHaveCount(0);
  });
});
