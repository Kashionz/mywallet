/**
 * 記一筆（交易／消費）Modal：各入口、分頁切換保留草稿、後端試算的手續費與「修改」、
 * 多批賣出、消費的送出內容、編輯既有消費、唯讀時沒有入口、關閉方式與焦點回到開啟鈕。
 *
 * 餵設計稿資料集，時間固定在 2026-09-22 台北。寫入端點全部用 overrides 接住，
 * 斷言「送出去的內容」而不只是「有打到」。費用試算照後端 trade_logic.costs 的公式
 * （0.1425%、最低 20、證交稅 0.3%／ETF 0.1%）在這裡回 —— 前端本身不算。
 */
import { expect, test, type Page, type Route } from '@playwright/test';
import type { ApiData } from './fixtures/mock-api';
import { collectPageErrors, fulfillJson, mockApi, type MockApi } from './fixtures/mock-api';
import { DESIGN_IDS, DESIGN_NOW, DESIGN_TIMEZONE, designData } from './fixtures/design-data';
import { EXPENSE_DEFAULT_CATEGORIES } from './fixtures/backend-logic';

test.use({
  locale: 'zh-TW',
  timezoneId: DESIGN_TIMEZONE,
  contextOptions: { reducedMotion: 'reduce' },
});

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

type Body = Record<string, unknown>;

let api: MockApi;
let errors: string[];
/** 寫入端點：`'POST /api/trades'` → 送出的 body */
let writes: { key: string; body: Body }[];
let previews: Body[];

const bodyOf = (route: Route): Body => JSON.parse(route.request().postData() ?? '{}') as Body;
const keyOf = (route: Route) => `${route.request().method()} ${new URL(route.request().url()).pathname}`;

/** trade_logic.costs 的鏡像（discount 1、最低 20） */
function preview(route: Route) {
  const body = bodyOf(route);
  previews.push(body);
  const shares = Number(body.shares);
  const price = Number(body.price);
  const amount = shares * price;
  const sell = body.side === 'sell';
  const etf = String(body.symbol).startsWith('00');
  const r = (n: number) => Math.round(n * 100) / 100;
  const fee = r(body.fee == null ? Math.max(20, amount * 0.001425) : Number(body.fee));
  const tax = sell ? r(body.tax == null ? amount * (etf ? 0.001 : 0.003) : Number(body.tax)) : 0;
  return fulfillJson(route, {
    side: body.side,
    symbol: body.symbol,
    shares,
    price,
    amount: r(amount),
    fee,
    tax,
    net: r(sell ? amount - fee - tax : amount + fee),
    isEtf: etf,
    feeRate: amount ? r((fee / amount) * 100) : 0,
    costBasis: null,
    realized: null,
    realizedPct: null,
    lotShares: null,
    warning: '',
  });
}

const record =
  (response: (body: Body) => unknown) =>
  async (route: Route) => {
    const body = bodyOf(route);
    writes.push({ key: keyOf(route), body });
    await fulfillJson(route, response(body));
  };

async function start(
  page: Page,
  view: string,
  size: { width: number; height: number },
  opts: {
    data?: ApiData;
    overrides?: Record<string, (route: Route) => Promise<void> | void>;
    /** 刻意製造的錯誤回應（例如 400）會在 console 留一行，不算 spec 的失敗 */
    ignoreErrors?: RegExp[];
  } = {},
) {
  errors = collectPageErrors(page, opts.ignoreErrors);
  writes = [];
  previews = [];
  api = await mockApi(page, opts.data ?? designData, {
    overrides: {
      'POST /api/trades/preview': preview,
      'POST /api/trades': record((body) => ({
        ...designData.snapshot,
        tradeResult: {
          trade: { symbol: body.symbol },
          lotClosed: false,
          stockRemoved: false,
          lostDividends: 0,
          cashDelta: 0,
        },
      })),
      'POST /api/expenses': record((body) => ({ expense: { id: 'exp-new', ts: 1, ...body } })),
      'PUT /api/expenses/:id': record((body) => ({ expense: { id: 'exp-x', ts: 1, ...body } })),
      'POST /api/expense-categories': record((body) => ({
        categories: [...(designData.expenses?.categories ?? []), body.name],
      })),
      ...opts.overrides,
    },
  });
  await page.clock.setFixedTime(DESIGN_NOW);
  await page.setViewportSize(size);
  await page.addInitScript((v) => localStorage.setItem('mywallet.view', v), view);
  await page.goto('/', { waitUntil: 'networkidle' });
}

test.afterEach(() => {
  expect(api.unmocked, '有請求沒被 mock 到').toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

const railRecord = (page: Page) =>
  page.getByRole('navigation', { name: '主導覽' }).getByRole('button', { name: '記一筆' });
const recordDialog = (page: Page) => page.getByRole('dialog', { name: '記一筆' });

test.describe('桌機', () => {
  test('窄軌 ＋：開在交易分頁；Esc 關閉、焦點回到 ＋', async ({ page }) => {
    await start(page, 'overview/all', DESKTOP);
    await railRecord(page).click();
    const dlg = recordDialog(page);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole('tab', { name: '交易' })).toHaveAttribute('aria-selected', 'true');
    await expect(dlg.getByRole('combobox', { name: '股票' })).toBeFocused();
    // 桌機是置中的 560px 卡片、底部沒有彈出把手
    const box = (await dlg.boundingBox())!;
    expect(Math.round(box.width)).toBe(560);
    expect(Math.round(box.x + box.width / 2)).toBe(DESKTOP.width / 2);

    await page.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);
    await expect(railRecord(page)).toBeFocused();
  });

  test('遮罩點擊關閉；卡片內點擊不關；焦點回到「新增交易」', async ({ page }) => {
    await start(page, 'invest/trades', DESKTOP);
    const opener = page.getByRole('button', { name: '新增交易' });
    await opener.click();
    const dlg = recordDialog(page);
    await expect(dlg).toBeVisible();
    await dlg.getByRole('heading', { name: '記一筆' }).click();
    await dlg.locator('.modal-body').click({ position: { x: 5, y: 5 } });
    await expect(dlg).toBeVisible();
    await page.mouse.click(30, 450);
    await expect(dlg).toHaveCount(0);
    await expect(opener).toBeFocused();
  });

  test('買進：手續費是後端試算、可「修改」；儲存送出的內容、提示、刷新交易紀錄', async ({ page }) => {
    await start(page, 'invest/trades', DESKTOP);
    await railRecord(page).click();
    const dlg = recordDialog(page);
    await dlg.getByRole('combobox', { name: '股票' }).fill('23');
    await dlg.getByRole('option', { name: /2330/ }).click();
    await expect(dlg.getByRole('combobox', { name: '股票' })).toHaveValue('2330');
    await expect(dlg.getByText('現價 NT$1,180')).toBeVisible();
    await expect(dlg.getByLabel('成交價')).toHaveValue('1,180');
    await dlg.getByLabel('股數', { exact: true }).fill('100');

    const fee = dlg.getByLabel('手續費', { exact: true });
    await expect(fee).toHaveValue('168');
    await expect(fee).toHaveAttribute('readonly', '');
    await expect(dlg.getByText('−NT$118,168')).toBeVisible();
    expect(previews.at(-1)).toMatchObject({ side: 'buy', symbol: '2330', shares: 100, price: 1180, fee: null });

    await dlg.getByRole('button', { name: '修改手續費' }).click();
    await expect(fee).toBeFocused();
    await fee.fill('150');
    await expect(dlg.getByText('−NT$118,150')).toBeVisible();
    expect(previews.at(-1)).toMatchObject({ fee: 150 });

    await dlg.getByRole('radio', { name: '永豐' }).click();
    const tradesBefore = api.requests.filter((r) => r.startsWith('GET /api/trades')).length;
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg).toHaveCount(0);
    expect(writes.map((w) => w.key)).toEqual(['POST /api/trades']);
    expect(writes[0]!.body).toMatchObject({
      side: 'buy',
      date: '2026-09-22',
      symbol: '2330',
      shares: 100,
      price: 1180,
      fee: 150,
      tax: null,
      broker: 'sinopac',
      version: designData.snapshot.version,
    });
    await expect(page.locator('.wb-toast')).toHaveText('已記錄交易');
    expect(api.requests.filter((r) => r.startsWith('GET /api/trades')).length).toBeGreaterThan(tradesBefore);
  });

  test('賣出多批：全部賣出 → 各批分配送出；整檔移除時講出累計股利', async ({ page }) => {
    await start(page, 'invest/holdings', DESKTOP, {
      overrides: {
        'POST /api/trades': record((body) => ({
          ...designData.snapshot,
          tradeResult: {
            trade: { symbol: body.symbol },
            trades: [{}, {}],
            lotClosed: true,
            stockRemoved: true,
            lostDividends: 1200,
            cashDelta: 0,
          },
        })),
      },
    });
    await railRecord(page).click();
    const dlg = recordDialog(page);
    await dlg.getByRole('radio', { name: '賣出' }).click();
    await expect(dlg.getByRole('radio', { name: '賣出' })).toHaveAttribute('aria-checked', 'true');
    await dlg.getByRole('combobox', { name: '股票' }).fill('2330');
    await dlg.getByRole('option', { name: /2330/ }).click();
    await expect(dlg.getByText('從哪些批次賣出')).toBeVisible();
    await dlg.getByRole('button', { name: '全部賣出' }).click();
    await expect(dlg.getByLabel('股數', { exact: true })).toHaveValue('500');
    await expect(dlg.getByText('已分配 500 股 ／ 總股數 500 股')).toBeVisible();
    // 賣出多了證交稅那格
    await expect(dlg.getByLabel('證交稅', { exact: true })).toHaveValue('1,770');
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg).toHaveCount(0);
    expect(writes[0]!.body).toMatchObject({
      side: 'sell',
      symbol: '2330',
      shares: 500,
      broker: '',
      lotAllocations: [
        { lotId: DESIGN_IDS.lot.tsmcOld, shares: 400 },
        { lotId: DESIGN_IDS.lot.tsmcNew, shares: 100 },
      ],
    });
    await expect(page.getByText(/累計已領股利 NT\$1,200 也跟著消失/).first()).toBeVisible();
  });

  test('分頁切換保留各自的草稿；消費送出分類／對象／幣別，並刷新流水', async ({ page }) => {
    await start(page, 'flow/ledger', DESKTOP);
    await railRecord(page).click();
    const dlg = recordDialog(page);
    // 收支群組點窄軌 ＋ 智慧預設開在「收支」分頁
    await expect(dlg.getByRole('tab', { name: '收支' })).toHaveAttribute('aria-selected', 'true');
    await dlg.getByRole('tab', { name: '交易' }).click();
    await dlg.getByLabel('股數', { exact: true }).fill('300');
    await dlg.getByRole('tab', { name: '收支' }).click();
    await expect(dlg.getByRole('tab', { name: '收支' })).toHaveAttribute('aria-selected', 'true');
    await dlg.getByLabel('金額').fill('320');
    await dlg.getByLabel('項目').fill('晚餐 · 拉麵');
    await dlg.getByRole('tab', { name: '交易' }).click();
    await expect(dlg.getByLabel('股數', { exact: true })).toHaveValue('300');
    await dlg.getByRole('tab', { name: '收支' }).click();
    await expect(dlg.getByLabel('項目')).toHaveValue('晚餐 · 拉麵');

    await dlg.getByLabel('幣別').selectOption('JPY');
    await dlg.getByRole('radiogroup', { name: '分類' }).getByRole('radio', { name: '交通' }).click();
    const merchants = dlg.getByRole('radiogroup', { name: '對象' }).getByRole('radio');
    await expect(merchants).toHaveCount(4);
    const first = (await merchants.first().textContent())!;
    await merchants.first().click();
    await dlg.getByRole('button', { name: /更多/ }).click();
    // 交易分頁（藏著）也有一格備註：限定在消費分頁裡找
    await dlg.getByRole('tabpanel', { name: '收支' }).getByLabel('備註').fill('朋友請客一半');

    const before = api.requests.filter((r) => r.startsWith('GET /api/expenses')).length;
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg).toHaveCount(0);
    expect(writes).toEqual([
      {
        key: 'POST /api/expenses',
        body: {
          kind: 'expense',
          date: '2026-09-22',
          title: '晚餐 · 拉麵',
          category: '交通',
          merchant: first,
          currency: 'JPY',
          amount: 320,
          note: '朋友請客一半',
        },
      },
    ]);
    await expect(page.locator('.wb-toast')).toHaveText('已新增支出；現金餘額未變更');
    expect(api.requests.filter((r) => r.startsWith('GET /api/expenses')).length).toBeGreaterThan(before);
  });

  test('收支 › 流水「記一筆」開在消費分頁；編輯既有消費走 PUT', async ({ page }) => {
    await start(page, 'flow/ledger', DESKTOP);
    await page.getByRole('button', { name: '記一筆' }).last().click();
    const dlg = recordDialog(page);
    await expect(dlg.getByRole('tab', { name: '收支' })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);

    const lunch = page.locator('.fl-body .fl-row').filter({ has: page.locator('.t', { hasText: /^午餐$/ }) });
    await lunch.hover();
    await lunch.getByRole('button', { name: '編輯 午餐' }).click();
    const edit = page.getByRole('dialog', { name: '編輯消費' });
    await expect(edit).toBeVisible();
    await expect(edit.getByRole('tablist')).toHaveCount(0);
    await expect(edit.getByLabel('金額')).toHaveValue('180');
    await edit.getByLabel('金額').fill('1250');
    await edit.getByRole('button', { name: '儲存' }).click();
    await expect(edit).toHaveCount(0);
    const id = designData.expenses!.expenses.find((e) => e.title === '午餐')!.id;
    expect(writes).toEqual([
      {
        key: `PUT /api/expenses/${id}`,
        body: expect.objectContaining({ title: '午餐', category: '餐飲', merchant: '自助餐', amount: 1250, currency: 'TWD' }),
      },
    ]);
    await expect(page.locator('.wb-toast')).toHaveText('已更新支出');
  });

  test('資金 › 帳戶「記一筆」：帶入這個台幣帳戶（「更多」自動展開）', async ({ page }) => {
    await start(page, 'funds/accounts', DESKTOP);
    await page.locator('.wb-main').getByRole('button', { name: '記一筆' }).click();
    const dlg = recordDialog(page);
    await expect(dlg.getByRole('button', { name: /更多/ })).toHaveAttribute('aria-expanded', 'true');
    await expect(
      dlg.getByRole('radiogroup', { name: '實付從現金帳戶扣款' }).getByRole('radio', { name: '台新銀行' }),
    ).toHaveAttribute('aria-checked', 'true');
    await dlg.getByRole('combobox', { name: '股票' }).fill('2412');
    await dlg.getByRole('option', { name: /2412/ }).click();
    await dlg.getByLabel('股數', { exact: true }).fill('1000');
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg).toHaveCount(0);
    expect(writes[0]!.body).toMatchObject({ symbol: '2412', shares: 1000, cashId: DESIGN_IDS.cash.taishin });
  });

  test('2026-12 版面：日期收在「更多」、彙總塊在最後；改日期後摘要講出來；扣款後餘額寫在彙總塊', async ({ page }) => {
    await start(page, 'funds/accounts', DESKTOP);
    await page.locator('.wb-main').getByRole('button', { name: '記一筆' }).click();
    const dlg = recordDialog(page);
    const form = dlg.getByRole('form', { name: '交易' });
    // 一欄一個問題：買賣別獨佔一列，日期不跟它並排（收在「更多」，預設今天）
    const more = form.getByRole('button', { name: /更多/ });
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    const date = form.getByLabel('日期');
    await expect(date).toHaveValue('2026-09-22');
    await expect(form.locator('.fm-more-body').getByLabel('日期')).toHaveCount(1);
    // 彙總塊是表單最後一塊，在操作列正上方
    const order = await form.evaluate((el) =>
      Array.from(el.children)
        .filter((c) => !(c as HTMLElement).hidden && c.tagName !== 'DATALIST')
        .map((c) => c.className.split(' ')[0]),
    );
    expect(order.at(-1)).toBe('fm-summary');

    await dlg.getByRole('combobox', { name: '股票' }).fill('2412');
    await dlg.getByRole('option', { name: /2412/ }).click();
    await dlg.getByLabel('股數', { exact: true }).fill('1000');
    const summary = form.locator('.fm-summary');
    await expect(summary).toContainText('預估實付');
    // 台新銀行 268,400 − 實付（後端試算的淨額）
    await expect(summary).toContainText('台新銀行 扣款後');

    // 回頭補記：改了日期，收起來的摘要也講出那一天
    await date.fill('2026-09-18');
    await more.click();
    await expect(more).toContainText('2026/09/18');
    await more.click();
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg).toHaveCount(0);
    expect(writes[0]!.body).toMatchObject({ symbol: '2412', shares: 1000, date: '2026-09-18', cashId: DESIGN_IDS.cash.taishin });
  });

  test('2026-12 版面：錯誤講發生什麼、怎麼修（多批分配不合）', async ({ page }) => {
    await start(page, 'invest/holdings', DESKTOP);
    await railRecord(page).click();
    const dlg = recordDialog(page);
    await dlg.getByRole('radio', { name: '賣出' }).click();
    await dlg.getByRole('combobox', { name: '股票' }).fill('2330');
    await dlg.getByRole('option', { name: /2330/ }).click();
    await dlg.getByLabel('股數', { exact: true }).fill('300');
    await dlg.getByLabel(/的分配股數/).first().fill('100');
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg.getByRole('alert').filter({ hasText: '各批合計' })).toHaveText(
      '各批合計 100 股，跟上方股數 300 股不同，請調整其中一邊',
    );
    expect(writes).toEqual([]);
  });

  test('409：提示並重拉 snapshot，視窗留著（不自動重送）', async ({ page }) => {
    await start(page, 'invest/trades', DESKTOP, {
      overrides: {
        'POST /api/trades': async (route) => {
          writes.push({ key: keyOf(route), body: bodyOf(route) });
          await fulfillJson(route, { detail: '資料已被其他裝置更新' }, 409);
        },
      },
    });
    await railRecord(page).click();
    const dlg = recordDialog(page);
    await dlg.getByRole('combobox', { name: '股票' }).fill('2330');
    await dlg.getByLabel('股數', { exact: true }).fill('1');
    await dlg.getByLabel('成交價').fill('1000');
    const snapsBefore = api.requests.filter((r) => r.startsWith('GET /api/snapshot')).length;
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(page.locator('.wb-toast')).toContainText('資料已被其他裝置更新');
    await expect.poll(() => api.requests.filter((r) => r.startsWith('GET /api/snapshot')).length).toBeGreaterThan(snapsBefore);
    expect(writes).toHaveLength(1);
    await expect(dlg).toBeVisible();
    // 409 是預期中的回應，瀏覽器照樣會在 console 記一筆 —— 只放過這一個
    errors.splice(0, errors.length, ...errors.filter((e) => !/status of 409/.test(e)));
  });

  test('唯讀（edit:false）：窄軌沒有 ＋', async ({ page }) => {
    const data = structuredClone(designData);
    data.snapshot.capabilities = { ...data.snapshot.capabilities!, edit: false };
    await start(page, 'overview/all', DESKTOP, { data });
    await expect(page.getByRole('navigation', { name: '主導覽' }).getByRole('button', { name: /帳號選單/ })).toBeVisible();
    await expect(railRecord(page)).toHaveCount(0);
  });
});

test.describe('手機', () => {
  // 手機殼層沒有記一筆的入口（2026-12 起手機只拿來看資產）；還開得到的只剩個股明細的加碼／賣出
  test('個股明細「記錄加碼」→ 記一筆（底部彈出、交易分頁）；點遮罩關閉、焦點回到那一列', async ({ page }) => {
    await start(page, 'invest/holdings', MOBILE);
    const row = page.getByRole('button', { name: '2330 台積電 明細' });
    await row.click();
    await page.getByRole('dialog', { name: '2330 台積電' }).getByRole('button', { name: '記錄加碼' }).click();
    const dlg = recordDialog(page);
    await expect(dlg).toBeVisible();
    await expect(dlg).toHaveClass(/modal--sheet/);
    await expect(dlg.getByRole('tab', { name: '交易' })).toHaveAttribute('aria-selected', 'true');
    const box = (await dlg.boundingBox())!;
    expect(Math.round(box.y + box.height)).toBe(MOBILE.height);
    // 卡片內點擊不關；上方的遮罩點了關
    await dlg.getByRole('heading', { name: '記一筆' }).click();
    await expect(dlg).toBeVisible();
    await page.mouse.click(195, 40);
    await expect(dlg).toHaveCount(0);
    await expect(row).toBeFocused();
  });

  test('個股明細「記錄賣出」→ 記一筆帶好賣出、代號與那一批', async ({ page }) => {
    await start(page, 'invest/holdings', MOBILE);
    await page.getByRole('button', { name: '2603 長榮 明細' }).click();
    await page.getByRole('dialog', { name: '2603 長榮' }).getByRole('button', { name: '記錄賣出', exact: true }).click();
    const dlg = recordDialog(page);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole('radio', { name: '賣出' })).toHaveAttribute('aria-checked', 'true');
    await expect(dlg.getByRole('combobox', { name: '股票' })).toHaveValue('2603');
    await expect(dlg.getByText(/批次 · 永豐/)).toBeVisible();
    await expect(dlg.getByLabel('股數', { exact: true })).toBeFocused();
    await dlg.getByRole('button', { name: '這批全賣' }).click();
    await expect(dlg.getByLabel('股數', { exact: true })).toHaveValue('1,000');
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg).toHaveCount(0);
    expect(writes[0]!.body).toMatchObject({ side: 'sell', symbol: '2603', shares: 1000, lotId: DESIGN_IDS.lot.evergreen });
  });

  test('殼層沒有記一筆（可以改資料時也沒有）；唯讀時個股明細也沒有加碼／賣出', async ({ page }) => {
    await start(page, 'overview/today', MOBILE);
    await expect(page.getByRole('navigation').first()).toBeVisible();
    await expect(page.getByRole('button', { name: '記一筆' })).toHaveCount(0);

    const data = structuredClone(designData);
    data.snapshot.capabilities = { ...data.snapshot.capabilities!, edit: false };
    await start(page, 'invest/holdings', MOBILE, { data });
    await expect(page.getByRole('button', { name: '記一筆' })).toHaveCount(0);
    await page.getByRole('button', { name: '2330 台積電 明細' }).click();
    const sheet = page.getByRole('dialog', { name: '2330 台積電' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('button', { name: /^記錄(加碼|賣出)$/ })).toHaveCount(0);
  });

  test('個股明細「加碼」→ 買進、帶好代號與現價；Esc 關閉後焦點回到那一列', async ({ page }) => {
    await start(page, 'invest/holdings', MOBILE);
    const row = page.getByRole('button', { name: '2603 長榮 明細' });
    await row.click();
    await page.getByRole('dialog', { name: '2603 長榮' }).getByRole('button', { name: '加碼' }).click();
    const dlg = recordDialog(page);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole('radio', { name: '買進' })).toHaveAttribute('aria-checked', 'true');
    await expect(dlg.getByRole('combobox', { name: '股票' })).toHaveValue('2603');
    await expect(dlg.getByLabel('成交價')).not.toHaveValue('');
    await expect(dlg.getByLabel('股數', { exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);
    await expect(row).toBeFocused();
    expect(writes).toEqual([]);
  });

  test('底部彈出：多批賣出內容很長時，操作列仍在畫面內、內容區自己捲', async ({ page }) => {
    await start(page, 'invest/holdings', MOBILE);
    await page.getByRole('button', { name: '2330 台積電 明細' }).click();
    await page.getByRole('dialog', { name: '2330 台積電' }).getByRole('button', { name: '記錄賣出' }).click();
    const dlg = recordDialog(page);
    await expect(dlg.getByRole('radio', { name: '賣出' })).toHaveAttribute('aria-checked', 'true');
    await expect(dlg.getByRole('combobox', { name: '股票' })).toHaveValue('2330');
    await dlg.getByRole('button', { name: '全部賣出' }).click();
    await dlg.getByRole('button', { name: /更多/ }).click();
    const box = (await dlg.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    const saveBox = (await dlg.getByRole('button', { name: '儲存' }).boundingBox())!;
    expect(saveBox.y + saveBox.height).toBeLessThanOrEqual(MOBILE.height);
    // 最底下的備註捲得到、打得進去
    const note = dlg.getByRole('tabpanel', { name: '交易' }).getByLabel('備註');
    await note.scrollIntoViewIfNeeded();
    await expect(note).toBeInViewport();
    await note.fill('手機記的');
    await expect(dlg.getByRole('button', { name: '儲存' })).toBeInViewport();
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg).toHaveCount(0);
    expect(writes[0]!.body).toMatchObject({ side: 'sell', symbol: '2330', shares: 500, note: '手機記的' });
  });
});

/**
 * 舊版 TradeModal／ExpenseModal 的每一項功能都還在（位置換了，功能沒少）：
 * 單批賣出、證交稅手填、實收撥入現金帳戶、備註、新代碼的名稱、常用張數、
 * 手動券商；消費的清單外分類、自由輸入對象、外幣、編輯。一律斷言送出去的內容。
 */
test.describe('舊功能都還在（桌機）', () => {
  test('賣出單批：這批全賣、證交稅「修改」、實收撥入帳戶、備註；提示講出現金撥入', async ({ page }) => {
    await start(page, 'invest/holdings', DESKTOP, {
      overrides: {
        'POST /api/trades': record((body) => ({
          ...designData.snapshot,
          tradeResult: {
            trade: { symbol: body.symbol },
            lotClosed: true,
            stockRemoved: false,
            lostDividends: 0,
            cashDelta: 235_000,
          },
        })),
      },
    });
    await railRecord(page).click();
    const dlg = recordDialog(page);
    await dlg.getByRole('radio', { name: '賣出' }).click();
    await dlg.getByRole('combobox', { name: '股票' }).fill('2603');
    await dlg.getByRole('option', { name: /2603/ }).click();
    await expect(dlg.getByText(/批次 · 永豐/)).toBeVisible();
    // 單批：不出現多批分配
    await expect(dlg.getByText('從哪些批次賣出')).toHaveCount(0);
    await dlg.getByRole('button', { name: '這批全賣' }).click();
    await expect(dlg.getByLabel('股數', { exact: true })).toHaveValue('1,000');

    const tax = dlg.getByLabel('證交稅', { exact: true });
    await expect(tax).toHaveAttribute('readonly', '');
    await dlg.getByRole('button', { name: '修改證交稅' }).click();
    await expect(tax).toBeFocused();
    await tax.fill('500');
    await expect.poll(() => previews.at(-1)).toMatchObject({ side: 'sell', symbol: '2603', tax: 500, fee: null });

    await dlg.getByRole('button', { name: /更多/ }).click();
    await dlg.getByRole('radiogroup', { name: '實收撥入現金帳戶' }).getByRole('radio', { name: '永豐證券' }).click();
    await dlg.getByRole('tabpanel', { name: '交易' }).getByLabel('備註').fill('停利出場');
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg).toHaveCount(0);
    expect(writes.map((w) => w.key)).toEqual(['POST /api/trades']);
    expect(writes[0]!.body).toMatchObject({
      side: 'sell',
      symbol: '2603',
      shares: 1000,
      lotId: DESIGN_IDS.lot.evergreen,
      fee: null,
      tax: 500,
      cashId: DESIGN_IDS.cash.sinopac,
      note: '停利出場',
      broker: '',
    });
    expect(writes[0]!.body).not.toHaveProperty('lotAllocations');
    await expect(page.getByText(/有批次已全部賣出並移除。已將實收 NT\$235,000 撥入選定的現金帳戶/).first()).toBeVisible();
  });

  test('買進新代碼：名稱、常用張數、手動券商都送出去；不問市場', async ({ page }) => {
    await start(page, 'overview/all', DESKTOP);
    await railRecord(page).click();
    const dlg = recordDialog(page);
    // 名稱只在新代碼時出現
    await expect(dlg.getByLabel('名稱（新代碼才需要）')).toHaveCount(0);
    await dlg.getByRole('combobox', { name: '股票' }).fill('6488');
    await expect(dlg.getByText('新代碼', { exact: true })).toBeVisible();
    await dlg.getByLabel('名稱（新代碼才需要）').fill('環球晶');
    await expect(dlg.getByLabel('市場')).toHaveCount(0);

    await dlg.getByRole('button', { name: /更多/ }).click();
    await dlg.getByRole('button', { name: '1 張', exact: true }).click();
    await expect(dlg.getByLabel('股數', { exact: true })).toHaveValue('1,000');
    await dlg.getByRole('button', { name: '+1 張', exact: true }).click();
    await expect(dlg.getByLabel('股數', { exact: true })).toHaveValue('2,000');
    await expect(dlg.getByText('2 張', { exact: true })).toBeVisible();
    await dlg.getByLabel('成交價').fill('480');

    await dlg.getByRole('radiogroup', { name: '券商' }).getByRole('radio', { name: '手動' }).click();
    const manual = dlg.getByLabel('券商名稱');
    await expect(manual).toBeFocused();
    await manual.fill('元大');
    await expect.poll(() => previews.at(-1)).toMatchObject({ side: 'buy', symbol: '6488', shares: 2000, price: 480 });
    await expect(dlg.getByText('−NT$961,368')).toBeVisible();
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg).toHaveCount(0);
    expect(writes[0]!.body).toMatchObject({
      side: 'buy',
      symbol: '6488',
      name: '環球晶',
      market: 'TSE',
      shares: 2000,
      price: 480,
      broker: '元大',
      fee: null,
      tax: null,
      note: '',
    });
    expect(writes[0]!.body.cashId).toBeUndefined();
  });

  test('消費：「＋」清單外分類、自由輸入對象、外幣、千分位小數金額', async ({ page }) => {
    await start(page, 'flow/ledger', DESKTOP);
    await page.locator('.wb-main').getByRole('button', { name: '記一筆' }).first().click();
    const dlg = recordDialog(page);
    await expect(dlg.getByRole('tab', { name: '收支' })).toHaveAttribute('aria-selected', 'true');
    await dlg.getByLabel('金額').fill('1250.5');
    await dlg.getByLabel('項目').click();
    await expect(dlg.getByLabel('金額')).toHaveValue('1,250.5');
    await dlg.getByLabel('項目').fill('貓砂');
    await dlg.getByRole('button', { name: '其他分類' }).click();
    const custom = dlg.getByRole('textbox', { name: '新分類名稱' });
    await expect(custom).toBeFocused();
    await custom.fill('寵物');
    // 清單外分類時，清單裡沒有一顆是選中的
    await expect(dlg.getByRole('radiogroup', { name: '分類' }).getByRole('radio', { checked: true })).toHaveCount(0);
    await dlg.getByRole('textbox', { name: '其他對象' }).fill('動物醫院');
    await dlg.getByLabel('幣別').selectOption('USD');
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg).toHaveCount(0);
    // 「＋」新打的分類先加進分類清單，再記這一筆
    expect(writes).toEqual([
      { key: 'POST /api/expense-categories', body: { name: '寵物' } },
      {
        key: 'POST /api/expenses',
        body: { kind: 'expense', date: '2026-09-22', title: '貓砂', category: '寵物', merchant: '動物醫院', currency: 'USD', amount: 1250.5, note: '' },
      },
    ]);
  });

  test('收支：可以記一筆賣掉東西的收入', async ({ page }) => {
    await start(page, 'flow/ledger', DESKTOP);
    await page.locator('.wb-main').getByRole('button', { name: '記一筆' }).first().click();
    const dlg = recordDialog(page);
    await dlg.getByRole('radio', { name: '收入' }).click();
    await expect(dlg.getByRole('radio', { name: '物品出售' })).toHaveAttribute('aria-checked', 'true');
    await expect(dlg.getByRole('radio', { name: '餐飲' })).toHaveCount(0);
    await dlg.getByLabel('項目').fill('舊筆電');
    await dlg.getByLabel('金額').fill('8000');
    await dlg.getByRole('textbox', { name: '其他對象' }).fill('拍賣');
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg).toHaveCount(0);
    expect(writes).toEqual([
      {
        key: 'POST /api/expenses',
        body: {
          kind: 'income',
          date: '2026-09-22',
          title: '舊筆電',
          category: '物品出售',
          merchant: '拍賣',
          currency: 'TWD',
          amount: 8000,
          note: '',
        },
      },
    ]);
    await expect(page.locator('.wb-toast')).toHaveText('已新增收入；現金餘額未變更');
  });

  test('編輯消費：改幣別、清單外分類、備註都走 PUT', async ({ page }) => {
    await start(page, 'flow/ledger', DESKTOP);
    const lunch = page.locator('.fl-body .fl-row').filter({ has: page.locator('.t', { hasText: /^午餐$/ }) });
    await lunch.hover();
    await lunch.getByRole('button', { name: '編輯 午餐' }).click();
    const edit = page.getByRole('dialog', { name: '編輯消費' });
    await expect(edit.getByRole('radiogroup', { name: '分類' }).getByRole('radio', { name: '餐飲' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await edit.getByLabel('幣別').selectOption('JPY');
    await edit.getByRole('button', { name: '其他分類' }).click();
    await edit.getByRole('textbox', { name: '新分類名稱' }).fill('外食');
    // 這筆有備註：「更多」一打開就是展開的，備註帶著原本的值
    await expect(edit.getByRole('button', { name: /更多/ })).toHaveAttribute('aria-expanded', 'true');
    await expect(edit.getByLabel('備註')).toHaveValue('台新 0021');
    await edit.getByLabel('備註').fill('出差');
    await edit.getByRole('button', { name: '儲存' }).click();
    await expect(edit).toHaveCount(0);
    const id = designData.expenses!.expenses.find((e) => e.title === '午餐')!.id;
    expect(writes).toEqual([
      { key: 'POST /api/expense-categories', body: { name: '外食' } },
      {
        key: `PUT /api/expenses/${id}`,
        body: expect.objectContaining({ title: '午餐', currency: 'JPY', category: '外食', note: '出差', amount: 180 }),
      },
    ]);
  });

  test('確認框：點遮罩不關、Esc 取消（不送出）、焦點回到刪除鈕', async ({ page }) => {
    await start(page, 'flow/ledger', DESKTOP, {
      overrides: { 'DELETE /api/expenses/:id': record(() => ({ ok: true })) },
    });
    const lunch = page.locator('.fl-body .fl-row').filter({ has: page.locator('.t', { hasText: /^午餐$/ }) });
    await lunch.hover();
    const del = lunch.getByRole('button', { name: '刪除 午餐' });
    await del.click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toBeVisible();
    await expect(confirm.getByRole('button', { name: '確定刪除' })).toBeVisible();
    await page.mouse.click(30, 450);
    await expect(confirm).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    await expect(del).toBeFocused();
    expect(writes).toEqual([]);
  });

  test('鍵盤與無障礙：分頁左右鍵、買賣別方向鍵；每個控制項都有名稱', async ({ page }) => {
    await start(page, 'invest/holdings', DESKTOP);
    await railRecord(page).click();
    const dlg = recordDialog(page);
    const tradeTab = dlg.getByRole('tab', { name: '交易' });
    await tradeTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(dlg.getByRole('tab', { name: '收支' })).toBeFocused();
    await expect(dlg.getByRole('tab', { name: '收支' })).toHaveAttribute('aria-selected', 'true');
    await expect(dlg.getByRole('tabpanel', { name: '收支' })).toBeVisible();
    await page.keyboard.press('ArrowLeft');
    await expect(tradeTab).toHaveAttribute('aria-selected', 'true');

    const buy = dlg.getByRole('radio', { name: '買進' });
    await buy.focus();
    await page.keyboard.press('ArrowRight');
    await expect(dlg.getByRole('radio', { name: '賣出' })).toBeFocused();
    await expect(dlg.getByRole('radio', { name: '賣出' })).toHaveAttribute('aria-checked', 'true');

    // 最長的狀態：賣出多批 ＋ 更多展開；再看新代碼與消費分頁
    await dlg.getByRole('combobox', { name: '股票' }).fill('2330');
    await dlg.getByRole('option', { name: /2330/ }).click();
    await expect(dlg.getByRole('combobox', { name: '股票' })).toHaveAccessibleDescription(/台積電.*現價 NT\$1,180/);
    await dlg.getByRole('button', { name: /更多/ }).click();
    const unnamed = /^\s*- (textbox|combobox|radio|radiogroup|button|tab|tablist|group|region|listbox|option)(?=\s*(:|\[|$))/m;
    expect(await dlg.ariaSnapshot()).not.toMatch(unnamed);
    await dlg.getByRole('radio', { name: '買進' }).click();
    await dlg.getByRole('combobox', { name: '股票' }).fill('6488');
    await expect(dlg.getByText('新代碼', { exact: true })).toBeVisible();
    expect(await dlg.ariaSnapshot()).not.toMatch(unnamed);
    await dlg.getByRole('tab', { name: '收支' }).click();
    await dlg.getByRole('button', { name: '其他分類' }).click();
    await dlg.getByRole('tabpanel', { name: '收支' }).getByRole('button', { name: /更多/ }).click();
    expect(await dlg.ariaSnapshot()).not.toMatch(unnamed);
  });
});

test.describe('階段 4 檢討修掉的坑', () => {
  test('消費：按了「＋」卻沒打字 —— 不會把選好的分類換掉，而且收得回去', async ({ page }) => {
    await start(page, 'flow/ledger', DESKTOP);
    await page.locator('.wb-main').getByRole('button', { name: '記一筆' }).first().click();
    const dlg = recordDialog(page);
    const group = dlg.getByRole('radiogroup', { name: '分類' });
    await group.getByRole('radio', { name: '交通' }).click();
    await expect(group.getByRole('radio', { checked: true })).toHaveText('交通');

    await dlg.getByRole('button', { name: '其他分類' }).click();
    await dlg.getByLabel('項目').fill('計程車');
    await dlg.getByLabel('金額').fill('250');
    await dlg.getByRole('button', { name: '儲存' }).click();

    // 沒送出去，而且理由掛在「分類」那一格上
    expect(writes).toEqual([]);
    await expect(dlg.getByText('請填新分類名稱，或點一顆分類')).toBeVisible();
    await expect(dlg.getByRole('radiogroup', { name: '分類' })).toHaveAttribute('aria-invalid', 'true');

    // 「＋」收得回去：看得到的 ×（不是只寫在 title 裡的「點任一個分類」）
    await dlg.getByRole('button', { name: '取消新分類' }).click();
    await expect(dlg.getByRole('button', { name: '其他分類' })).toBeVisible();
    await expect(group.getByRole('radio', { checked: true })).toHaveText('交通');

    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg).toHaveCount(0);
    expect(writes).toEqual([
      {
        key: 'POST /api/expenses',
        body: {
          kind: 'expense',
          date: '2026-09-22',
          title: '計程車',
          category: '交通',
          merchant: '',
          currency: 'TWD',
          amount: 250,
          note: '',
        },
      },
    ]);
  });

  test('消費：全新安裝的 20 個預設分類不會攤成六列 —— 桌機換成下拉，手機收成兩列圖示格', async ({ page }) => {
    for (const size of [DESKTOP, MOBILE]) {
      const data = structuredClone(designData);
      data.expenses!.categories = [...EXPENSE_DEFAULT_CATEGORIES];
      // 手機沒有收支頁、也沒有記一筆圓鈕：從個股明細的「記錄加碼」進來，切到收支
      await start(page, size === MOBILE ? 'invest/holdings' : 'flow/ledger', size, { data });
      if (size === MOBILE) {
        await page.getByRole('button', { name: '2330 台積電 明細' }).click();
        await page.getByRole('dialog', { name: '2330 台積電' }).getByRole('button', { name: '記錄加碼' }).click();
        await recordDialog(page).getByRole('tab', { name: '收支' }).click();
      } else {
        await page.locator('.wb-main').getByRole('button', { name: '記一筆' }).first().click();
      }
      const dlg = recordDialog(page);
      if (size === MOBILE) {
        const grid = dlg.getByRole('radiogroup', { name: '分類' });
        const rows = async () =>
          new Set(await grid.getByRole('radio').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)))).size;
        await expect.poll(rows).toBe(2);
        // 收起來的那幾個點「全部」就看得到；選完再收合，選中的那個仍然在畫面上
        await dlg.getByRole('button', { name: `全部 ${EXPENSE_DEFAULT_CATEGORIES.length}` }).click();
        await expect(grid.getByRole('radio')).toHaveCount(EXPENSE_DEFAULT_CATEGORIES.length);
        const last = EXPENSE_DEFAULT_CATEGORIES.at(-1)!;
        await grid.getByRole('radio', { name: last, exact: true }).click();
        await dlg.getByRole('button', { name: '收合' }).click();
        await expect.poll(rows).toBe(2);
        await expect(grid.getByRole('radio', { name: last, exact: true })).toHaveAttribute('aria-checked', 'true');
        // 自由輸入還在
        await dlg.getByRole('button', { name: '其他分類' }).click();
        await expect(dlg.getByRole('textbox', { name: '新分類名稱' })).toBeFocused();
        continue;
      }
      const category = dlg.getByLabel('分類');
      await expect(category).toHaveJSProperty('tagName', 'SELECT');
      await expect(dlg.getByRole('radiogroup', { name: '分類' })).toHaveCount(0);
      // 自由輸入還在（下拉最後一個選項）
      await category.selectOption({ label: '＋ 其他分類…' });
      await expect(dlg.getByRole('textbox', { name: '新分類名稱' })).toBeFocused();
    }
  });

  test('交易：現金帳戶多到排不下時換成下拉（跟還款、換匯同一個元件）', async ({ page }) => {
    const data = structuredClone(designData);
    const first = data.snapshot.cash[0]!;
    data.snapshot.cash = Array.from({ length: 10 }, (_, i) => ({
      ...first,
      id: `cash-many-${i}`,
      institution: `帳戶${i}`,
    }));
    await start(page, 'invest/holdings', DESKTOP, { data });
    await railRecord(page).click();
    const dlg = recordDialog(page);
    await dlg.getByRole('button', { name: /更多/ }).click();
    const field = dlg.getByLabel('實付從現金帳戶扣款');
    await expect(field).toHaveJSProperty('tagName', 'SELECT');
    await expect(dlg.getByRole('radiogroup', { name: '實付從現金帳戶扣款' })).toHaveCount(0);
    // 「不調整」仍是預設
    await expect(field).toHaveValue('');
  });

  test('交易：買進切賣出時不會把上一次的試算套上新的正負號', async ({ page }) => {
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let seen = 0;
    await start(page, 'invest/holdings', DESKTOP, {
      overrides: {
        'POST /api/trades/preview': async (route) => {
          seen += 1;
          if (seen > 1) await gate;
          await preview(route);
        },
      },
    });
    await railRecord(page).click();
    const dlg = recordDialog(page);
    await dlg.getByRole('combobox', { name: '股票' }).fill('2412');
    await dlg.getByRole('option', { name: /2412/ }).click();
    await dlg.getByLabel('股數').fill('1');
    const summary = dlg.locator('.fm-summary');
    await expect(summary.locator('.fm-summary-value')).not.toHaveText('—');
    const buyTotal = await summary.locator('.fm-summary-value').innerText();

    await dlg.getByRole('radio', { name: '賣出' }).click();
    // 新的試算還沒回來：不能把買進的數字翻個號留在畫面上
    await expect(summary.locator('.fm-summary-value')).toHaveText('—');
    await expect(summary).toContainText('試算中…');
    expect(buyTotal.replace(/[^\d]/g, '')).not.toBe('');
    release();
    await expect(summary.locator('.fm-summary-value')).not.toHaveText('—');
  });

  test('交易：送出中被 Esc 關掉，失敗訊息改由外層橫幅講出來', async ({ page }) => {
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    await start(page, 'invest/holdings', DESKTOP, {
      ignoreErrors: [/status of 400/],
      overrides: {
        'POST /api/trades': async (route) => {
          await gate;
          await route.fulfill({
            status: 400,
            contentType: 'application/json',
            body: JSON.stringify({ detail: '後端拒絕：餘額不足' }),
          });
        },
      },
    });
    await railRecord(page).click();
    const dlg = recordDialog(page);
    await dlg.getByRole('combobox', { name: '股票' }).fill('2330');
    await dlg.getByRole('option', { name: /2330/ }).click();
    await dlg.getByLabel('股數').fill('1000');
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg.getByRole('button', { name: '儲存中…' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);
    release();
    await expect(page.getByText('後端拒絕：餘額不足')).toBeVisible();
  });
});
