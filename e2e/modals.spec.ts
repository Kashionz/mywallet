/**
 * 階段 4：記一筆與設定以外的每一個 Modal，從它真正的入口打開（桌機 1440×900、手機
 * 390×844），看外殼（寬度／底部彈出）與每個控制項都有名字，再做一次代表性的儲存，
 * 斷言**送出去的內容**跟重畫之前一模一樣（欄位、型別、version）。
 *
 * 要順便存截圖：`SHOTS_DIR=/some/dir E2E_PORT=1443 npx playwright test e2e/modals.spec.ts`
 *
 * 餵設計稿資料集，時間固定在 2026-09-22 台北。寫入端點全部用 overrides 接住。
 */
import path from 'node:path';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import type { ApiData, RouteHandler } from './fixtures/mock-api';
import { collectPageErrors, fulfillJson, mockApi, type MockApi } from './fixtures/mock-api';
import { DESIGN_IDS, DESIGN_NOW, DESIGN_TIMEZONE, designData } from './fixtures/design-data';
import type { SyncPlan } from '../src/types';

test.use({
  locale: 'zh-TW',
  timezoneId: DESIGN_TIMEZONE,
  contextOptions: { reducedMotion: 'reduce' },
});

const SHOTS_DIR = process.env.SHOTS_DIR ? path.resolve(process.env.SHOTS_DIR) : '';
const SIZES = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
} as const;
type SizeName = keyof typeof SIZES;

const TODAY = '2026-09-22';
const VERSION = designData.snapshot.version;
const snap = designData.snapshot;

type Body = Record<string, unknown>;

let api: MockApi;
let errors: string[];
let writes: { key: string; body: Body }[];

const bodyOf = (route: Route): Body => JSON.parse(route.request().postData() ?? '{}') as Body;
const keyOf = (route: Route) => `${route.request().method()} ${new URL(route.request().url()).pathname}`;

/** 記下寫入的內容，再回一個合法的回應 */
const capture =
  (response: (body: Body) => unknown): RouteHandler =>
  async (route) => {
    const body = bodyOf(route);
    writes.push({ key: keyOf(route), body });
    await fulfillJson(route, response(body));
  };

const PLAN: SyncPlan = {
  ok: true,
  provider: 'sinopac',
  providerLabel: '永豐',
  items: [
    { symbol: '2330', name: '台積電', action: 'update', local: { shares: 500, avgCost: 1150 }, broker: { shares: 600, avgCost: 1160 }, otherShares: 0, untaggedShares: 0, dividends: 3500 },
    { symbol: '2317', name: '鴻海', action: 'add', local: null, broker: { shares: 1000, avgCost: 180 }, otherShares: 0, untaggedShares: 0, dividends: null },
    { symbol: '0050', name: '元大台灣50', action: 'same', local: { shares: 800, avgCost: 188 }, broker: { shares: 800, avgCost: 188 }, otherShares: 0, untaggedShares: 0, dividends: null },
    { symbol: '2882', name: '國泰金', action: 'untagged', local: { shares: 2000, avgCost: 60 }, broker: { shares: 2000, avgCost: 60 }, otherShares: 0, untaggedShares: 2000, dividends: null },
    { symbol: '3008', name: '大立光', action: 'local-only', local: { shares: 20, avgCost: 2500 }, broker: null, otherShares: 0, untaggedShares: 0, dividends: null, removesStock: true, stockDividends: 0 },
  ],
  counts: {},
  actionable: ['2330', '2317'],
  recommended: ['2330', '2317'],
  removable: ['3008'],
  needsTagging: ['2882'],
  balance: { ok: true, currency: 'TWD', amount: 58_600 },
};

/** 所有寫入端點與試算。回應只要「合法」就好 —— 這支 spec 斷言的是送出去的內容 */
const WRITES: Record<string, RouteHandler> = {
  'PUT /api/stocks/:id': capture(() => snap),
  'POST /api/stocks/:id/split': capture(() => snap),
  'POST /api/stocks': capture(() => snap),
  'POST /api/cash': capture(() => snap),
  'POST /api/targets': capture(() => snap),
  'GET /api/sync/sinopac/plan': (route) => fulfillJson(route, PLAN),
  'POST /api/sync/sinopac/apply': capture(() => ({
    ...snap,
    syncResult: {
      applied: ['2330', '2317'],
      count: 2,
      skipped: [],
      removed: [{ symbol: '3008', name: '大立光', shares: 20, avgCost: 2500, removedStock: true }],
      removedCount: 1,
    },
  })),
  'POST /api/fx-transfers/preview': async (route) => {
    const b = bodyOf(route);
    const from = snap.cash.find((c) => c.id === b.fromCashId)!;
    const to = snap.cash.find((c) => c.id === b.toCashId)!;
    await fulfillJson(route, {
      ...b,
      fromCurrency: from.currency,
      toCurrency: to.currency,
      rate: Number(b.toAmount) / Number(b.fromAmount),
      isFx: from.currency !== to.currency,
      fromBalance: from.amount,
      toBalance: to.amount,
      warning: '',
    });
  },
  'POST /api/fx-transfers': capture(() => snap),
  'POST /api/liabilities': capture(() => snap),
  'POST /api/repayments/preview': async (route) => {
    const b = bodyOf(route);
    const l = snap.liabilities.find((x) => x.id === b.liabilityId)!;
    const c = snap.cash.find((x) => x.id === b.cashId);
    await fulfillJson(route, {
      date: TODAY,
      liabilityId: l.id,
      liabilityName: l.institution,
      cashId: b.cashId,
      cashInstitution: c?.institution ?? '',
      currency: 'TWD',
      amount: b.amount,
      interest: 0,
      principal: b.amount,
      balanceBefore: l.balance,
      balanceAfter: l.balance - Number(b.amount),
      cashBefore: c?.amount ?? 0,
      cashAfter: (c?.amount ?? 0) - Number(b.amount),
      warning: '',
      note: '',
    });
  },
  'POST /api/repayments': capture(() => snap),
  'POST /api/dividend-rewards': capture((b) => ({ reward: { id: 'dvr-new', ts: 1, symbol: '2412', name: '中華電', ...b } })),
  'POST /api/dividend-rewards/:id/claim': capture(() => snap),
  'POST /api/recurring-incomes': capture((b) => ({ rule: { id: 'rin-new', ts: 1, ...b } })),
  'POST /api/recurring-expenses': capture((b) => ({ rule: { id: 'rex-new', ts: 1, ...b } })),
  'POST /api/recurring-incomes/:id/periods/:period/receive': capture(() => ({ occurrence: {} })),
  'POST /api/recurring-expenses/:id/periods/:period/pay': capture(() => ({ occurrence: {} })),
  'PUT /api/income-occurrences/:id': capture(() => ({ occurrence: {} })),
  'PUT /api/expense-occurrences/:id': capture(() => ({ occurrence: {} })),
  'POST /api/expense-categories': capture((b) => ({ categories: [...designData.expenses!.categories, b.name] })),
};

/** 薪資 9 月還沒確認、房租 9 月還沒付 → 固定收支頁有兩筆待確認 */
function withDue(): ApiData {
  const data = structuredClone(designData);
  const salary = data.incomes!.rules[0]!;
  data.incomes!.occurrences = data.incomes!.occurrences.filter((o) => o.period !== '2026-09');
  data.incomes!.due = [{ recurringIncomeId: salary.id, period: '2026-09', dueDate: '2026-09-05', state: 'overdue' }];
  const rent = data.recurringExpenses!.rules.find((r) => r.name === '房租')!;
  data.recurringExpenses!.occurrences = data.recurringExpenses!.occurrences.filter(
    (o) => !(o.recurringExpenseId === rent.id && o.period === '2026-09'),
  );
  data.recurringExpenses!.due = [
    { recurringExpenseId: rent.id, period: '2026-09', dueDate: '2026-09-01', state: 'overdue' },
  ];
  return data;
}

async function start(page: Page, view: string, size: SizeName, data: ApiData = designData) {
  errors = collectPageErrors(page);
  writes = [];
  api = await mockApi(page, data, { overrides: WRITES });
  await page.clock.setFixedTime(DESIGN_NOW);
  await page.setViewportSize(SIZES[size]);
  await page.addInitScript((v) => localStorage.setItem('mywallet.view', v), view);
  await page.goto('/', { waitUntil: 'networkidle' });
}

test.afterEach(() => {
  expect(api.unmocked, '有請求沒被 mock 到').toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

const menu = async (page: Page, item: string) => {
  await page.getByRole('button', { name: '更多動作' }).first().click();
  await page.getByRole('menuitem', { name: item }).click();
};

const chip = (dlg: Locator, group: string, name: string) =>
  dlg.getByRole('radiogroup', { name: group }).getByRole('radio', { name, exact: true });

/** 外殼：桌機是置中、指定寬度的卡片；手機是底部彈出（撐滿寬）。操作列在畫面內 */
async function expectShell(page: Page, dlg: Locator, size: SizeName, width: number) {
  await expect(dlg).toBeVisible();
  const box = (await dlg.boundingBox())!;
  if (size === 'desktop') {
    expect(Math.round(box.width)).toBe(width);
    expect(Math.round(box.x + box.width / 2)).toBe(SIZES.desktop.width / 2);
    await expect(dlg).not.toHaveClass(/modal--sheet/);
  } else {
    await expect(dlg).toHaveClass(/modal--sheet/);
    expect(Math.round(box.width)).toBe(SIZES.mobile.width);
  }
  const foot = (await dlg.locator('.modal-actions').boundingBox())!;
  expect(foot.y + foot.height).toBeLessThanOrEqual(SIZES[size].height + 1);
  await expect(page.getByRole('dialog')).toHaveCount(1);
}

/**
 * 破壞性的鈕用 `--danger`，而且**不是** `--up`／`--down` —— 漲跌慣例是可以換的
 * （綠漲紅跌時 `--up` 是綠的、`--down` 是紅的），刪除不該跟著換顏色。
 */
async function expectDangerToned(page: Page, button: Locator, prop: 'color' | 'backgroundColor') {
  const danger = await page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--danger)';
    document.body.append(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  });
  const read = () => button.evaluate((el, p) => getComputedStyle(el)[p as 'color'], prop);
  expect(await read()).toBe(danger);

  // 預設（紅漲綠跌）的 --up 剛好也是紅的，光比色看不出是哪一個變數。把 --up／--down
  // 換成哨兵色再看一次：跟著換就是套錯了（使用者可以在設定裡切成綠漲紅跌）。
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--up', 'rgb(1, 2, 3)');
    document.documentElement.style.setProperty('--down', 'rgb(4, 5, 6)');
  });
  expect(await read()).toBe(danger);
  await page.evaluate(() => {
    document.documentElement.style.removeProperty('--up');
    document.documentElement.style.removeProperty('--down');
  });
}

/** 對話框裡看得到的每個控制項都有無障礙名稱 */
async function expectNamedControls(dlg: Locator) {
  for (const el of await dlg.locator('input:visible, select:visible, textarea:visible, button:visible').all()) {
    await expect(el).toHaveAccessibleName(/\S/);
  }
}

async function shoot(page: Page, name: string) {
  if (!SHOTS_DIR) return;
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
}

const saved = async (dlg: Locator, key: string | RegExp, n = 1) => {
  await expect.poll(() => writes.filter((w) => (typeof key === 'string' ? w.key === key : key.test(w.key))).length).toBe(n);
  await expect(dlg).toHaveCount(0);
  return writes.filter((w) => (typeof key === 'string' ? w.key === key : key.test(w.key))).at(-1)!.body;
};

for (const size of ['desktop', 'mobile'] as const) {
  const mobile = size === 'mobile';

  test.describe(`${size} ${SIZES[size].width}×${SIZES[size].height}`, () => {
    test('持股：編輯批次 → PUT /api/stocks/:id（整份批次、version）', async ({ page }) => {
      await start(page, 'invest/holdings', size);
      if (mobile) {
        await page.locator('.mh-row', { hasText: '2330' }).click();
        await page.getByRole('dialog', { name: '2330 台積電' }).getByRole('button', { name: '編輯持股' }).click();
      } else {
        await page.locator('.ht-row', { hasText: '2330' }).click();
        await page.getByRole('button', { name: '編輯持股' }).click();
      }
      const dlg = page.getByRole('dialog', { name: '編輯持股' });
      await expectShell(page, dlg, size, 560);
      await expectNamedControls(dlg);
      const row = snap.stocks.find((s) => s.symbol === '2330')!;
      await expect(dlg.getByRole('group', { name: /^第 \d 批$/ })).toHaveCount(row.lots.length);
      // 數字欄右對齊、等寬
      const cost = dlg.getByLabel('第 1 批 成本價');
      await expect(cost).toHaveCSS('text-align', 'right');
      await expect(cost).toHaveCSS('font-variant-numeric', 'tabular-nums');
      // 成本價跟這個視窗其他數字欄一樣有千分位；打了沒千分位的離開時會補上
      await expect(dlg.getByLabel('第 1 批 成本價')).toHaveValue('1,062.5');
      // 券商顯示名稱（永豐），不是內部代碼（sinopac）；未標記的仍是空的
      await expect(dlg.getByLabel('第 2 批 券商')).toHaveValue('永豐');
      await expect(dlg.getByLabel('第 1 批 券商')).toHaveValue('');

      await dlg.getByLabel('第 2 批 成本價').fill('1160');
      await dlg.getByLabel('第 2 批 成本價').blur();
      await expect(dlg.getByLabel('第 2 批 成本價')).toHaveValue('1,160');
      await dlg.getByRole('button', { name: '＋ 加一批' }).click();
      const n = row.lots.length + 1;
      // 新的一批是空的；股數只有一格，離開時補千分位
      await expect(dlg.getByLabel(`第 ${n} 批 股數`)).toHaveValue('');
      await dlg.getByLabel(`第 ${n} 批 股數`).fill('1000');
      await dlg.getByLabel(`第 ${n} 批 股數`).blur();
      await expect(dlg.getByLabel(`第 ${n} 批 股數`)).toHaveValue('1,000');
      await dlg.getByLabel(`第 ${n} 批 成本價`).fill('1,200');
      await dlg.getByLabel(`第 ${n} 批 券商`).fill('元大');
      await shoot(page, `${size}-stock`);
      await dlg.getByRole('button', { name: '儲存' }).click();

      const body = await saved(dlg, `PUT /api/stocks/${row.id}`);
      expect(body).toEqual({
        symbol: '2330',
        name: row.name,
        market: row.market,
        dividends: row.dividends,
        lots: [
          // 券商送的是顯示名稱，後端 brokers.ALIASES 會正規化回代碼
          // （同一個視窗下面那批打「元大」也是這樣）
          ...row.lots.map((l, i) => ({
            shares: l.shares,
            cost: i === 1 ? 1160 : l.cost,
            broker: l.broker === 'sinopac' ? '永豐' : (l.broker ?? ''),
            dca: false,
          })),
          { shares: 1000, cost: 1200, broker: '元大', dca: false },
        ],
        version: VERSION,
      });
    });

    test('持股：拆股 → POST /api/stocks/:id/split（只送比例、version），回到個股明細', async ({ page }) => {
      await start(page, 'invest/holdings', size);
      const row = snap.stocks.find((s) => s.symbol === '2330')!;
      const detail = page.getByRole('dialog', { name: '2330 台積電' });
      await page.locator(mobile ? '.mh-row' : '.ht-row', { hasText: '2330' }).click();
      await detail.getByRole('button', { name: '拆股／合股' }).click();
      const dlg = page.getByRole('dialog', { name: '拆股／合股 · 2330' });
      await expectShell(page, dlg, size, 440);
      await expectNamedControls(dlg);
      await expect(dlg.getByLabel('拆股前（股）')).toHaveValue('1');
      await expect(dlg.getByLabel('拆股後（股）')).toBeFocused();

      // 比例相同：前端擋下，不送出
      await dlg.getByLabel('拆股後（股）').fill('1');
      await dlg.getByRole('button', { name: '套用' }).click();
      await expect(dlg.getByRole('alert')).toHaveText('拆股前後股數相同，不需要調整');
      expect(writes).toHaveLength(0);

      await dlg.getByLabel('拆股後（股）').fill('8');
      await shoot(page, `${size}-split`);
      await dlg.getByRole('button', { name: '套用' }).click();
      const body = await saved(dlg, `POST /api/stocks/${row.id}/split`);
      expect(body).toEqual({ ratioFrom: 1, ratioTo: 8, version: VERSION });
      // 套用後回到同一檔的個股明細
      await expect(detail).toBeVisible();
      // 殼層提示在 modal 開著時暫緩，關掉明細才出現
      await detail.getByRole('button', { name: '關閉' }).click();
      await expect(detail).toHaveCount(0);
      await expect(page.getByText('2330 已依 1 → 8 調整', { exact: false })).toBeVisible();
    });

    test('現金帳戶：新增帳戶（桌機：摘要列主鈕；手機：⋯）→ POST /api/cash', async ({ page }) => {
      await start(page, 'funds/accounts', size);
      // 桌機：沒有可同步的銀行時，新增帳戶就是摘要列的主鈕（能同步時才收進 ⋯）
      if (mobile) await menu(page, '新增帳戶');
      else await page.getByRole('region', { name: '現金總額' }).getByRole('button', { name: '新增帳戶' }).click();
      const dlg = page.getByRole('dialog', { name: '新增帳戶' });
      await expectShell(page, dlg, size, 440);
      await expect(dlg.getByLabel('帳戶名稱')).toBeFocused();
      await expectNamedControls(dlg);
      await dlg.getByLabel('帳戶名稱').fill('郵局');
      await dlg.getByLabel('餘額').fill('12345');
      await dlg.getByLabel('備註（選填）').fill('儲金 7788');
      await dlg.getByLabel('餘額').blur();
      await expect(dlg.getByLabel('餘額')).toHaveValue('12,345');
      await shoot(page, `${size}-cash`);
      await dlg.getByRole('button', { name: '儲存' }).click();
      expect(await saved(dlg, 'POST /api/cash')).toEqual({
        institution: '郵局',
        currency: 'TWD',
        amount: 12345,
        note: '儲金 7788',
        version: VERSION,
      });
    });

    test('目標配置：常用比例 chips → POST /api/targets', async ({ page }) => {
      await start(page, 'invest/targets', size);
      if (mobile) await menu(page, '調整目標');
      else await page.getByRole('button', { name: '調整目標' }).click();
      const dlg = page.getByRole('dialog', { name: '目標配置' });
      await expectShell(page, dlg, size, 440);
      await expectNamedControls(dlg);
      await expect(chip(dlg, '常用比例', '70 / 30')).toHaveAttribute('aria-checked', 'true');
      await chip(dlg, '常用比例', '60 / 40').click();
      await expect(dlg.getByLabel('台股（%）')).toHaveValue('60');
      await expect(dlg.locator('.fm-summary')).toContainText('60.0 / 40.0');
      // 「關閉建議」是破壞性的：--danger，不跟著漲跌慣例走（綠漲紅跌時也不能變綠）
      await expectDangerToned(page, dlg.getByRole('button', { name: '關閉建議' }), 'color');
      await shoot(page, `${size}-targets`);
      await dlg.getByRole('button', { name: '儲存' }).click();
      // 四類都送（沒填的 0）：雲端整份替換
      expect(await saved(dlg, 'POST /api/targets')).toEqual({ stock: 60, usStock: 0, crypto: 0, cash: 40, version: VERSION });
    });

    test('同步庫存：未標記不能勾、移除走 removeSymbols 且先確認 → POST /api/sync/sinopac/apply', async ({ page }) => {
      await start(page, 'invest/holdings', size);
      if (mobile) await menu(page, '同步庫存');
      else await page.getByRole('button', { name: '同步庫存' }).click();
      const dlg = page.getByRole('dialog', { name: '同步庫存', exact: true });
      await expect(dlg.getByRole('checkbox', { name: '同步 台積電' })).not.toBeChecked();
      await expectShell(page, dlg, size, 620);
      await expectNamedControls(dlg);
      await expect(dlg.getByRole('checkbox', { name: '同步 鴻海' })).not.toBeChecked();
      await expect(dlg.getByRole('button', { name: '套用 0 檔' })).toBeDisabled();
      await dlg.getByRole('checkbox', { name: '同步 台積電' }).check();
      await dlg.getByRole('checkbox', { name: '同步 鴻海' }).check();
      await expect(dlg.getByRole('checkbox', { name: /國泰金/ })).toHaveCount(0);
      const remove = dlg.getByRole('checkbox', { name: '移除 大立光' });
      await expect(remove).not.toBeChecked();
      await remove.check();
      await shoot(page, `${size}-sync`);
      await dlg.getByRole('button', { name: '套用 3 檔' }).click();

      const confirm = page.getByRole('alertdialog', { name: /移除 1 檔的 永豐部位/ });
      await expect(confirm).toContainText('大立光（3008）');
      expect(writes).toEqual([]);
      await confirm.getByRole('button', { name: '確定移除' }).click();
      await expect.poll(() => writes.length).toBe(1);
      expect(writes[0]).toEqual({
        key: 'POST /api/sync/sinopac/apply',
        body: { symbols: ['2330', '2317'], importDividends: false, removeSymbols: ['3008'] },
      });
      await expect(dlg).toContainText('已同步 2 檔、移除 1 檔的部位');
      // 重讀後清空勾選、套用鈕停用，確認框關閉後焦點回到可操作的取消鈕。
      await expect(confirm).toHaveCount(0);
      await expect(dlg.getByRole('button', { name: '套用 0 檔' })).toBeDisabled();
      await expect(dlg.getByRole('button', { name: '取消' })).toBeFocused();
    });

    test('換匯／轉帳：⋯ → 帳戶 chips、後端試算 → POST /api/fx-transfers', async ({ page }) => {
      await start(page, 'funds/accounts', size);
      await menu(page, '換匯／轉帳');
      const dlg = page.getByRole('dialog', { name: '記一筆換匯／轉帳' });
      await expectShell(page, dlg, size, 560);
      await chip(dlg, '轉出帳戶', '台新銀行').click();
      await chip(dlg, '轉入帳戶', '永豐證券').click();
      await expect(chip(dlg, '轉出帳戶', '永豐證券')).toBeDisabled();
      await dlg.getByLabel(/轉出金額/).fill('20000');
      await dlg.getByLabel(/轉入金額/).fill('20000');
      await dlg.getByLabel('備註').fill('補交割款');
      await expect(dlg.locator('.fm-summary')).toContainText('轉出後餘額');
      await expect(dlg.locator('.fm-summary')).toContainText('248,400 TWD');
      await expectNamedControls(dlg);
      await shoot(page, `${size}-fx`);
      await dlg.getByRole('button', { name: '記錄' }).click();
      expect(await saved(dlg, 'POST /api/fx-transfers')).toEqual({
        date: TODAY,
        fromCashId: DESIGN_IDS.cash.taishin,
        toCashId: DESIGN_IDS.cash.sinopac,
        fromAmount: 20000,
        toAmount: 20000,
        note: '補交割款',
        version: VERSION,
      });
    });

    test('換匯：「粗估」填進去的數字有千分位（跟旁邊的轉出金額同一種寫法）', async ({ page }) => {
      const data = structuredClone(designData);
      data.snapshot.cash = [
        ...data.snapshot.cash,
        {
          id: 'cash-jpy',
          institution: '日圓帳戶',
          currency: 'JPY',
          amount: 500_000,
          rate: 0.20837,
          twdValue: 104_185,
          note: '',
        },
      ];
      await start(page, 'funds/accounts', size, data);
      await menu(page, '換匯／轉帳');
      const dlg = page.getByRole('dialog', { name: '記一筆換匯／轉帳' });
      await chip(dlg, '轉出帳戶', '台新銀行 TWD').click();
      await chip(dlg, '轉入帳戶', '日圓帳戶 JPY').click();
      await dlg.getByLabel(/轉出金額/).fill('10000');
      await dlg.getByLabel(/轉出金額/).blur();
      await expect(dlg.getByLabel(/轉出金額/)).toHaveValue('10,000');
      // 粗估鈕在欄名旁邊，按了焦點不會進輸入框 —— 所以補千分位不能只靠 onBlur
      await dlg.getByRole('button', { name: '用目前匯率粗估轉入' }).click();
      await expect(dlg.getByLabel(/轉入金額/)).toHaveValue(/^\d{1,3}(,\d{3})+(\.\d+)?$/);
    });

    test('負債：⋯ 新增債務，年利率推月付 → POST /api/liabilities', async ({ page }) => {
      await start(page, 'funds/liabilities', size);
      // 桌機是 hero 的主鈕；手機在 ⋯
      if (mobile) await menu(page, '新增債務');
      else await page.getByRole('button', { name: '新增債務' }).click();
      const dlg = page.getByRole('dialog', { name: '新增債務' });
      await expectShell(page, dlg, size, 560);
      await chip(dlg, '種類', '貸款').click();
      await dlg.getByLabel('名稱').fill('車貸');
      await dlg.getByLabel('剩餘本金').fill('300000');
      await dlg.getByLabel('剩餘期數（月）').fill('36');
      await dlg.getByLabel('年利率 %').fill('2.5');
      const monthly = dlg.getByLabel('月付金');
      // 互推算出來的金額跟手打的、帶進來的同一種寫法（補千分位）
      await expect(monthly).toHaveValue(/^\d{1,3}(,\d{3})+(\.\d+)?$/);
      await expect(dlg.getByText(/改一邊會重算另一邊/)).toBeVisible();
      await dlg.getByLabel('繳款日').fill('15');
      await chip(dlg, '扣款帳戶', '國泰世華').click();
      await dlg.getByRole('button', { name: /更多/ }).click();
      await dlg.getByLabel('備註（選填）').fill('36 期');
      await expectNamedControls(dlg);
      await shoot(page, `${size}-liability`);
      const pmt = Number((await monthly.inputValue()).replace(/,/g, ''));
      // 300,000、2.5%、36 期的本息平均攤還 ≈ 8,658.6
      expect(pmt).toBeCloseTo(8658.6, 0);
      await dlg.getByRole('button', { name: '儲存' }).click();
      expect(await saved(dlg, 'POST /api/liabilities')).toEqual({
        kind: 'loan',
        institution: '車貸',
        currency: 'TWD',
        balance: 300000,
        rate: 2.5,
        monthlyPayment: pmt,
        termMonths: 36,
        dueDay: 15,
        cashId: DESIGN_IDS.cash.cathay,
        dueAckDate: '',
        note: '36 期',
        version: VERSION,
      });
    });

    test('還款：新增還款帶好信用卡 → 換扣款帳戶 → POST /api/repayments', async ({ page }) => {
      // 桌機的新增還款在還款紀錄頁；手機在負債頁的 ⋯
      await start(page, mobile ? 'funds/liabilities' : 'funds/repayments', size);
      if (mobile) await menu(page, '新增還款');
      else await page.getByRole('button', { name: '新增還款' }).click();
      const dlg = page.getByRole('dialog', { name: '記一筆還款' });
      await expectShell(page, dlg, size, 560);
      await expect(chip(dlg, '負債', '信用卡')).toHaveAttribute('aria-checked', 'true');
      await expect(chip(dlg, '扣款帳戶', '台新銀行')).toHaveAttribute('aria-checked', 'true');
      await expect(dlg.getByLabel(/實付金額/)).toHaveValue('28,457');
      await chip(dlg, '扣款帳戶', '國泰世華').click();
      await expect(dlg.locator('.fm-summary')).toContainText('113,543 TWD');
      await dlg.getByRole('button', { name: /更多/ }).click();
      await dlg.getByLabel('備註').fill('九月卡費');
      await expectNamedControls(dlg);
      await shoot(page, `${size}-repayment`);
      await dlg.getByRole('button', { name: '記錄' }).click();
      expect(await saved(dlg, 'POST /api/repayments')).toEqual({
        date: TODAY,
        liabilityId: DESIGN_IDS.card,
        cashId: DESIGN_IDS.cash.cathay,
        amount: 28457,
        interest: 0,
        note: '九月卡費',
        version: VERSION,
      });
    });

    test('新增待領：登記股利 → POST /api/dividend-rewards', async ({ page }) => {
      await start(page, 'invest/dividends', size);
      if (mobile) await menu(page, '登記股利');
      else await page.getByRole('button', { name: '登記股利' }).click();
      const dlg = page.getByRole('dialog', { name: '新增待領' });
      await expectShell(page, dlg, size, 440);
      await dlg.getByLabel('股票').selectOption(DESIGN_IDS.stock['2412']);
      await dlg.getByLabel('金額（TWD）').fill('4000');
      await expect(dlg.locator('.fm-summary')).toContainText('NT$4,000');
      await expectNamedControls(dlg);
      await shoot(page, `${size}-dividend-reward`);
      await dlg.getByRole('button', { name: '加入待領' }).click();
      expect(await saved(dlg, 'POST /api/dividend-rewards')).toEqual({
        stockId: DESIGN_IDS.stock['2412'],
        amount: 4000,
        note: '',
      });
    });

    test('領取待領：入帳帳戶 chips → POST /api/dividend-rewards/:id/claim', async ({ page }) => {
      await start(page, 'invest/dividends', size);
      let reward = designData.dividendRewards!.rewards.find((r) => r.symbol === '2412')!;
      if (mobile) {
        reward = designData.dividendRewards!.rewards.find((r) => r.symbol === '2330')!;
        await page.getByRole('button', { name: /2330 台積電 待領/ }).click();
        await page.getByRole('dialog', { name: '2330 台積電 股息' }).getByRole('button', { name: '領取' }).click();
      } else {
        const row = page.locator('.iv-dt-row', { hasText: '2412' });
        await row.hover();
        await row.getByRole('button', { name: '領取' }).click();
      }
      const dlg = page.getByRole('dialog', { name: `領取「${reward.name}」` });
      await expectShell(page, dlg, size, 440);
      await expect(chip(dlg, '入帳現金帳戶', '台新銀行')).toHaveAttribute('aria-checked', 'true');
      await chip(dlg, '入帳現金帳戶', '國泰世華').click();
      await expect(dlg.locator('.fm-summary')).toContainText(
        `NT$142,000 → NT$${(142_000 + reward.amount).toLocaleString('en-US')}`,
      );
      await expectNamedControls(dlg);
      await shoot(page, `${size}-dividend-claim`);
      await dlg.getByRole('button', { name: '領取' }).click();
      expect(await saved(dlg, `POST /api/dividend-rewards/${reward.id}/claim`)).toEqual({
        cashId: DESIGN_IDS.cash.cathay,
        version: VERSION,
      });
    });

    test('固定收入：確認收到（手機：編輯收入紀錄）→ 送出日期／金額／備註', async ({ page }) => {
      const salary = designData.incomes!.rules[0]!;
      if (mobile) {
        await start(page, 'flow/ledger', size);
        await page.getByRole('group', { name: '篩選收支' }).getByRole('button', { name: '收入' }).click();
        await page.locator('.fl-m-row').first().click();
        await page.getByRole('button', { name: '編輯', exact: true }).click();
      } else {
        await start(page, 'flow/recurring', size, withDue());
        await page
          .getByRole('rowgroup', { name: '待確認' })
          .getByRole('row')
          .filter({ hasText: '薪資' })
          .getByRole('button', { name: '確認', exact: true })
          .click();
      }
      const dlg = page.getByRole('dialog', { name: mobile ? '編輯收入紀錄' : '確認 2026-09 收入' });
      await expectShell(page, dlg, size, 440);
      await expect(dlg.getByLabel('實際金額')).toHaveValue('68,000');
      await dlg.getByLabel('實際金額').fill('68,500');
      await dlg.getByRole('button', { name: /更多/ }).click();
      await dlg.getByLabel('備註').fill('含加班費');
      await expectNamedControls(dlg);
      await shoot(page, `${size}-income-receive`);
      await dlg.getByRole('button', { name: '確認收到' }).click();
      if (mobile) {
        const occ = designData.incomes!.occurrences.find((o) => o.period === '2026-09')!;
        expect(await saved(dlg, `PUT /api/income-occurrences/${occ.id}`)).toEqual({
          receivedDate: occ.receivedDate,
          amount: 68500,
          note: '含加班費',
        });
      } else {
        expect(await saved(dlg, `POST /api/recurring-incomes/${salary.id}/periods/2026-09/receive`)).toEqual({
          receivedDate: TODAY,
          amount: 68500,
          note: '含加班費',
        });
      }
    });

    test('固定支出：確認支付（手機：編輯固定支出紀錄）→ 送出日期／金額／對象', async ({ page }) => {
      const rent = designData.recurringExpenses!.rules.find((r) => r.name === '房租')!;
      if (mobile) {
        await start(page, 'flow/ledger', size);
        await page.getByRole('group', { name: '篩選收支' }).getByRole('button', { name: '支出' }).click();
        await page.locator('.fl-m-row', { hasText: 'Netflix' }).first().click();
        await page.getByRole('button', { name: '編輯', exact: true }).click();
      } else {
        await start(page, 'flow/recurring', size, withDue());
        await page
          .getByRole('rowgroup', { name: '待確認' })
          .getByRole('row')
          .filter({ hasText: '房租' })
          .getByRole('button', { name: '確認', exact: true })
          .click();
      }
      const dlg = page.getByRole('dialog', { name: mobile ? '編輯固定支出紀錄' : '確認 2026-09 支出' });
      await expectShell(page, dlg, size, 440);
      await expect(dlg.getByLabel('收款對象')).toHaveValue(mobile ? 'Netflix' : rent.merchant);
      // 收款對象收在「更多」裡；收合時摘要看得到帶進來的對象
      const more = dlg.getByRole('button', { name: /更多/ });
      await expect(more).toContainText(`收款對象 ${mobile ? 'Netflix' : rent.merchant}`);
      await more.click();
      await dlg.getByLabel('收款對象').fill('新房東');
      await expectNamedControls(dlg);
      await shoot(page, `${size}-expense-pay`);
      await dlg.getByRole('button', { name: '確認支付' }).click();
      if (mobile) {
        const occ = designData.recurringExpenses!.occurrences.find((o) => o.itemName === 'Netflix' && o.period === '2026-09')!;
        expect(await saved(dlg, `PUT /api/expense-occurrences/${occ.id}`)).toEqual({
          paidDate: occ.paidDate,
          amount: occ.amount,
          merchant: '新房東',
          note: occ.note,
        });
      } else {
        expect(await saved(dlg, `POST /api/recurring-expenses/${rent.id}/periods/2026-09/pay`)).toEqual({
          paidDate: TODAY,
          amount: 18000,
          merchant: '新房東',
          note: '',
        });
      }
    });

    test('新增固定收入：分類 chips、幣別在金額欄內 → POST /api/recurring-incomes', async ({ page }) => {
      await start(page, 'flow/ledger', size);
      await menu(page, '新增固定收入');
      const dlg = page.getByRole('dialog', { name: '新增固定收入' });
      await expectShell(page, dlg, size, 560);
      await expect(dlg.getByLabel('名稱')).toBeFocused();
      await dlg.getByLabel('名稱').fill('房租收入');
      await chip(dlg, '分類', '租金').click();
      await dlg.getByLabel('每月預期金額').fill('12000');
      await dlg.getByLabel('每月入帳日').fill('10');
      await expect(dlg.getByRole('checkbox', { name: '無期限' })).toBeChecked();
      await expectNamedControls(dlg);
      await shoot(page, `${size}-income-rule`);
      await dlg.getByRole('button', { name: '儲存' }).click();
      expect(await saved(dlg, 'POST /api/recurring-incomes')).toEqual({
        name: '房租收入',
        category: '租金',
        currency: 'TWD',
        expectedAmount: 12000,
        dayOfMonth: 10,
        startMonth: '2026-09',
        endMonth: '',
        active: true,
        note: '',
      });
    });

    test('新增固定支出：自由分類、結束月份 → POST /api/recurring-expenses', async ({ page }) => {
      await start(page, 'flow/ledger', size);
      await menu(page, '新增固定支出');
      const dlg = page.getByRole('dialog', { name: '新增固定支出' });
      await expectShell(page, dlg, size, 560);
      await dlg.getByLabel('支出名稱').fill('管理費');
      await dlg.getByLabel('分類').fill('居住');
      // 收款對象收在「更多」裡
      await dlg.getByRole('button', { name: /更多/ }).click();
      await dlg.getByLabel('收款對象').fill('管委會');
      await dlg.getByLabel('每月預期金額').fill('2000');
      await dlg.getByLabel('每月付款日').fill('1');
      await dlg.getByLabel('幣別').selectOption('USD');
      await dlg.getByRole('checkbox', { name: '無期限' }).uncheck();
      await dlg.getByLabel('結束月份年份').selectOption('2027');
      await dlg.getByLabel('結束月份月份').selectOption('08');
      await expectNamedControls(dlg);
      await shoot(page, `${size}-expense-rule`);
      await dlg.getByRole('button', { name: '儲存' }).click();
      expect(await saved(dlg, 'POST /api/recurring-expenses')).toEqual({
        name: '管理費',
        category: '居住',
        merchant: '管委會',
        currency: 'USD',
        expectedAmount: 2000,
        dayOfMonth: 1,
        startMonth: '2026-09',
        endMonth: '2027-08',
        active: true,
        note: '',
      });
    });

    test('管理分類：新增 → POST /api/expense-categories；只有「完成」', async ({ page }) => {
      await start(page, mobile ? 'flow/categories' : 'flow/ledger', size);
      await page.getByRole('button', { name: '管理分類' }).click();
      const dlg = page.getByRole('dialog', { name: '管理分類' });
      await expectShell(page, dlg, size, 440);
      await expect(dlg.getByRole('list', { name: '目前的分類' }).getByRole('listitem')).toHaveCount(
        designData.expenses!.categories.length,
      );
      await expectNamedControls(dlg);
      // 就地確認的「刪除」是 --danger 實底（不是 --up／--down：綠漲紅跌時 --up 是綠的）
      await dlg.getByRole('button', { name: '刪除分類 餐飲' }).click();
      await expectDangerToned(page, dlg.getByRole('button', { name: '刪除', exact: true }), 'backgroundColor');
      await dlg.getByRole('button', { name: '取消' }).click();
      await dlg.getByRole('textbox', { name: '新增分類' }).fill('攝影器材');
      await shoot(page, `${size}-categories`);
      await dlg.getByRole('button', { name: '新增', exact: true }).click();
      await expect.poll(() => writes).toEqual([{ key: 'POST /api/expense-categories', body: { name: '攝影器材' } }]);
      await expect(dlg.getByRole('textbox', { name: '新增分類' })).toHaveValue('');
      // 視窗裡只有操作列的「完成」是主要樣式（2026-12 改版：淡主色底 --btn-tint）；內文的「新增」
      // 是次要樣式，而且兩顆共用 .btn 的尺寸（不是頁面用的 .pill）
      await page.mouse.move(0, 0);
      const fills = await dlg.locator('.btn, .pill').evaluateAll((els) =>
        els.map((el) => ({ text: (el.textContent ?? '').trim(), bg: getComputedStyle(el).backgroundColor })),
      );
      const rgb = await varColor(page, '--btn-tint');
      expect(fills.filter((f) => f.bg === rgb).map((f) => f.text)).toEqual(['完成']);
      await expect(dlg.locator('.pill')).toHaveCount(0);
      await dlg.getByRole('button', { name: '完成' }).click();
      await expect(dlg).toHaveCount(0);
    });

    test('外殼：遮罩點擊關閉、卡片內點擊不關、Esc 關閉後焦點回到開啟鈕', async ({ page }) => {
      await start(page, mobile ? 'funds/liabilities' : 'funds/repayments', size);
      const opener = mobile
        ? page.getByRole('button', { name: '更多動作' }).first()
        : page.getByRole('button', { name: '新增還款' });
      await opener.click();
      if (mobile) await page.getByRole('menuitem', { name: '新增還款' }).click();
      const dlg = page.getByRole('dialog', { name: '記一筆還款' });
      await expect(dlg).toBeVisible();

      // 卡片內點擊不關
      await dlg.getByRole('heading', { name: '記一筆還款' }).click();
      await expect(dlg).toBeVisible();
      // 遮罩點擊關閉（手機的遮罩在卡片上方）
      await page.locator('.overlay').click({ position: { x: 5, y: 5 } });
      await expect(dlg).toHaveCount(0);

      await opener.click();
      if (mobile) await page.getByRole('menuitem', { name: '新增還款' }).click();
      await expect(dlg).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dlg).toHaveCount(0);
      await expect(opener).toBeFocused();
      expect(writes).toEqual([]);
    });

    test('外殼：有說明的視窗，aria-describedby 指到那行說明', async ({ page }) => {
      await start(page, mobile ? 'funds/liabilities' : 'funds/repayments', size);
      const opener = mobile
        ? page.getByRole('button', { name: '更多動作' }).first()
        : page.getByRole('button', { name: '新增還款' });
      await opener.click();
      if (mobile) await page.getByRole('menuitem', { name: '新增還款' }).click();
      const dlg = page.getByRole('dialog', { name: '記一筆還款' });
      const described = await dlg.evaluate((el) => {
        const id = el.getAttribute('aria-describedby');
        return id ? (document.getElementById(id)?.textContent ?? null) : null;
      });
      expect(described).toContain('扣現金帳戶並減負債餘額');
    });

    test('再平衡試算：金額欄右對齊等寬、套用建議；「完成」關閉（沒有寫入）', async ({ page }) => {
      await start(page, 'invest/targets', size);
      await menu(page, '再平衡試算');
      const dlg = page.getByRole('dialog', { name: '再平衡試算' });
      await expectShell(page, dlg, size, 480);
      const input = dlg.getByLabel('台股買賣金額');
      // 還沒填時 placeholder 就講建議多少；套用後帶進去的字跟它一樣（含千分位）
      const hint = ((await input.getAttribute('placeholder')) ?? '').replace(/^建議\s*/, '');
      await dlg.getByRole('button', { name: '套用建議' }).click();
      await expect(input).toHaveValue(hint);
      await expect(input).toHaveCSS('text-align', 'right');
      await expect(dlg).toContainText('調整之後各類都落在目標');
      await expectNamedControls(dlg);
      await shoot(page, `${size}-rebalance-sim`);
      await dlg.getByRole('button', { name: '完成' }).click();
      await expect(dlg).toHaveCount(0);
      expect(writes).toEqual([]);
    });
  });
}

/**
 * 階段 4 三條 track 合併之後的檢討：試算失敗要講出來、備註不該重送試算、
 * 提示塊的顏色走 token、灰字要讀得到。桌機一次就夠（跟版面無關）。
 */
test.describe('階段 4 檢討修掉的坑', () => {
  test('還款：試算端點掛掉時說「試算失敗」，不是叫你去填已經填好的欄位', async ({ page }) => {
    errors = collectPageErrors(page, [/status of 500/]);
    writes = [];
    api = await mockApi(page, designData, {
      overrides: {
        ...WRITES,
        'POST /api/repayments/preview': (route: Route) => route.fulfill({ status: 500, body: 'boom' }),
      },
    });
    await page.clock.setFixedTime(DESIGN_NOW);
    await page.setViewportSize(SIZES.desktop);
    await page.addInitScript(() => localStorage.setItem('mywallet.view', 'funds/repayments'));
    await page.goto('/', { waitUntil: 'networkidle' });

    await page.getByRole('button', { name: '新增還款' }).click();
    const dlg = page.getByRole('dialog', { name: '記一筆還款' });
    await chip(dlg, '負債', '學貸').click();
    await expect(dlg.locator('.fm-summary')).toContainText('試算失敗');
    await expect(dlg.locator('.fm-summary')).not.toContainText('選好負債、填好金額後試算');
  });

  test('還款：打備註不會再送一次試算（備註不影響任何數字）', async ({ page }) => {
    let previews = 0;
    errors = collectPageErrors(page);
    writes = [];
    api = await mockApi(page, designData, {
      overrides: {
        ...WRITES,
        'POST /api/repayments/preview': async (route: Route) => {
          previews += 1;
          await WRITES['POST /api/repayments/preview']!(route, route.request());
        },
      },
    });
    await page.clock.setFixedTime(DESIGN_NOW);
    await page.setViewportSize(SIZES.desktop);
    await page.addInitScript(() => localStorage.setItem('mywallet.view', 'funds/repayments'));
    await page.goto('/', { waitUntil: 'networkidle' });

    await page.getByRole('button', { name: '新增還款' }).click();
    const dlg = page.getByRole('dialog', { name: '記一筆還款' });
    await chip(dlg, '負債', '學貸').click();
    await expect(dlg.locator('.fm-summary')).toContainText('扣款後帳戶餘額');
    const before = previews;
    await dlg.getByRole('button', { name: /更多/ }).click();
    await dlg.getByLabel('備註').fill('九月份');
    await page.waitForTimeout(600);
    expect(previews).toBe(before);
  });

  test('提示塊與灰字：顏色走 token（換主題跟著換），小字讀得到', async ({ page }) => {
    errors = collectPageErrors(page, [/status of 400/]);
    writes = [];
    api = await mockApi(page, designData, {
      overrides: {
        ...WRITES,
        'POST /api/expenses': (route: Route) =>
          route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ detail: '後端拒絕' }) }),
      },
    });
    await page.clock.setFixedTime(DESIGN_NOW);
    await page.setViewportSize(SIZES.desktop);
    await page.addInitScript(() => localStorage.setItem('mywallet.view', 'flow/ledger'));
    await page.goto('/', { waitUntil: 'networkidle' });

    await page.locator('.wb-main').getByRole('button', { name: '記一筆' }).first().click();
    const dlg = page.getByRole('dialog', { name: '記一筆' });
    await dlg.getByRole('button', { name: '儲存' }).click();

    // 錯誤紅只有一種：--danger（以前欄位用 --danger、.notice.err 用另一個寫死的紅）
    const danger = await varColor(page, '--danger');
    const fieldErr = await dlg.locator('.fm-error').first().evaluate((el) => getComputedStyle(el).color);
    expect(fieldErr).toBe(danger);

    await dlg.getByLabel('項目').fill('測試');
    await dlg.getByLabel('金額').fill('100');
    await dlg.getByRole('button', { name: '儲存' }).click();
    const banner = dlg.locator('.notice.err');
    await expect(banner).toContainText('後端拒絕');
    expect(await banner.evaluate((el) => getComputedStyle(el).color)).toBe(danger);
    // 提示塊的圓角照設計稿的「小卡／提示塊 12px」
    expect(await banner.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe('12px');

    // 「更多」那一列的灰要讀得到：2026-12 改版用 --ink-3（白底約 5:1，過 AA）；
    // 不能是 --ink-4（在這個底色上連 3:1 都不到）
    const summary = await dlg
      .locator('.fm-more-summary')
      .first()
      .evaluate((el) => getComputedStyle(el).color);
    expect(summary).toBe(await varColor(page, '--ink-3'));
    expect(summary).not.toBe(await varColor(page, '--ink-4'));
  });
});

/** token 的值可能是 color-mix()，要掛到元素上才解得出 rgb() */
const varColor = (page: Page, name: string) =>
  page.evaluate((n) => {
    const el = document.createElement('span');
    el.style.color = `var(${n})`;
    document.body.append(el);
    const v = getComputedStyle(el).color;
    el.remove();
    return v;
  }, name);
