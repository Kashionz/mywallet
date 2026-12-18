/**
 * 階段 5：手機底部彈出（bottom sheet）與手機殼層的觸控細修。
 *
 * 分三塊：
 * 1. **外殼**（`Modal.tsx` ＋ `phase5:sheets`）：遮罩、面板、拖曳把手與拖著關掉、
 *    操作列的「取消 ＋ 主鈕」、16px 欄位、鍵盤推上來之後的高度。
 * 2. **每一個彈出都裝得進手機**：390×844 為主，另外用 360×640（小螢幕）與
 *    430×932（大螢幕）各掃一次 —— 沒有橫向捲動、操作列在畫面內、看得見的控制項
 *    都有名字而且點得到（≥ 40px）。
 * 3. **手機殼層**：tab bar／FAB 的安全區、內容不被它們蓋住、三個分頁各自記住捲動位置、
 *    沒有只剩 hover 才看得到的資訊。
 *
 * 最後一塊是**桌機沒有退步**：1440×900 仍是置中卡片、沒有把手、欄位比手機小（14px）。
 */
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import type { RouteHandler } from './fixtures/mock-api';
import { collectPageErrors, fulfillJson, mockApi, type MockApi } from './fixtures/mock-api';
import { DESIGN_NOW, DESIGN_TIMEZONE, designData } from './fixtures/design-data';
import type { SyncPlan } from '../src/types';

test.use({ locale: 'zh-TW', timezoneId: DESIGN_TIMEZONE, contextOptions: { reducedMotion: 'reduce' } });

const PHONE = { width: 390, height: 844 };
const SMALL = { width: 360, height: 640 };
const LARGE = { width: 430, height: 932 };
const DESKTOP = { width: 1440, height: 900 };

/** 點得到的最小尺寸 */
const TAP = 40;

const snap = designData.snapshot;
const bodyOf = (route: Route) => JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;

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

/** 只要回得「合法」就好 —— 這支 spec 斷言的是版面與可及性，不是送出去的內容 */
const OVERRIDES: Record<string, RouteHandler> = {
  'GET /api/sync/sinopac/plan': (r) => fulfillJson(r, PLAN),
  'POST /api/trades/preview': async (route) => {
    const b = bodyOf(route);
    const shares = Number(b.shares) || 0;
    const price = Number(b.price) || 0;
    const gross = shares * price;
    await fulfillJson(route, {
      symbol: b.symbol, name: '台積電', side: b.side, shares, price,
      amount: gross, fee: 168, feeRate: 0.1425, tax: 0, isEtf: false,
      total: b.side === 'buy' ? -(gross + 168) : gross - 168,
      realized: null, realizedPct: null, costBasis: null, warning: '',
    });
  },
  'POST /api/fx-transfers/preview': async (route) => {
    const b = bodyOf(route);
    const from = snap.cash.find((c) => c.id === b.fromCashId)!;
    const to = snap.cash.find((c) => c.id === b.toCashId)!;
    await fulfillJson(route, { ...b, fromCurrency: from.currency, toCurrency: to.currency, rate: 1, isFx: false, fromBalance: from.amount, toBalance: to.amount, warning: '' });
  },
  'POST /api/expenses': (r) => fulfillJson(r, { ok: true }),
  'POST /api/repayments/preview': async (route) => {
    const b = bodyOf(route);
    const l = snap.liabilities.find((x) => x.id === b.liabilityId)!;
    const c = snap.cash.find((x) => x.id === b.cashId);
    await fulfillJson(route, {
      date: '2026-09-22', liabilityId: l.id, liabilityName: l.institution, cashId: b.cashId,
      cashInstitution: c?.institution ?? '', currency: 'TWD', amount: b.amount, interest: 0,
      principal: b.amount, balanceBefore: l.balance, balanceAfter: l.balance - Number(b.amount),
      cashBefore: c?.amount ?? 0, cashAfter: (c?.amount ?? 0) - Number(b.amount), warning: '', note: '',
    });
  },
};

let api: MockApi;
let errors: string[];

async function start(page: Page, view: string, size = PHONE) {
  errors = collectPageErrors(page);
  api = await mockApi(page, designData, { overrides: OVERRIDES });
  await page.clock.setFixedTime(DESIGN_NOW);
  await page.setViewportSize(size);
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

/* ---------- 每一個彈出怎麼開 ---------- */

interface SheetCase {
  name: string;
  view: string;
  open: (page: Page) => Promise<void>;
  /** 對話框的無障礙名稱（有幾個同時在時用得到） */
  dialog?: string;
  /** 確認框是 alertdialog，沒有把手也沒有 × */
  alert?: boolean;
}

const SHEETS: SheetCase[] = [
  { name: '記一筆', view: 'invest/holdings', open: (p) => p.locator('.mx-fab').click() },
  { name: '個股明細', view: 'invest/holdings', open: (p) => p.getByRole('button', { name: '2330 台積電 明細' }).click() },
  // 設定 2026-12 起是整頁（不是彈出），改在下面「設定頁」那一組掃
  {
    name: '編輯持股',
    view: 'invest/holdings',
    open: async (p) => {
      await p.getByRole('button', { name: '2330 台積電 明細' }).click();
      await p.getByRole('button', { name: '編輯持股' }).click();
    },
  },
  { name: '同步庫存', view: 'invest/holdings', open: (p) => menu(p, '同步庫存') },
  { name: '全部賣出試算', view: 'invest/holdings', open: (p) => menu(p, '全部賣出試算') },
  { name: '目標配置', view: 'overview/home', open: (p) => menu(p, '調整目標配置') },
  { name: '現金帳戶', view: 'funds/accounts', open: (p) => menu(p, '新增帳戶') },
  { name: '換匯／轉帳', view: 'funds/accounts', open: (p) => menu(p, '換匯／轉帳') },
  { name: '負債', view: 'funds/accounts', open: (p) => menu(p, '新增債務') },
  { name: '還款', view: 'funds/accounts', open: (p) => menu(p, '新增還款') },
  {
    name: '確認框',
    view: 'invest/holdings',
    alert: true,
    open: async (p) => {
      await p.getByRole('button', { name: '2330 台積電 明細' }).click();
      await p.getByRole('button', { name: '刪除', exact: true }).click();
    },
  },
  // 消費是同一張彈出的另一個分頁，但半數欄位（金額大輸入、分類／對象 chips、
  // 那顆「＋」）只在這一面 —— 不單獨掃一次就等於沒掃過
  {
    name: '記一筆 · 消費',
    view: 'invest/holdings',
    open: async (p) => {
      await p.locator('.mx-fab').click();
      await p.getByRole('tab', { name: '收支' }).click();
    },
  },
];

/**
 * 手機的設定頁（2026-12 起不是彈出，是整頁：分類清單 → 點進去是那一類、‹ 返回）。
 * 每一類都要裝得進手機。只驗「回得來」不夠：資料匯出的選項清單曾經整份溢出到
 * 容器外（橫向捲 43px），從第一天就是壞的。
 */
interface SettingsCase {
  /** 那一類的標題（點進去之後 h1 換成它） */
  title: string;
  /** 分類清單上那一列的名字（`DrillRow` 的 aria-label 是「名稱，狀態」） */
  row: RegExp;
  /** 點進去之後再做的事（手續費切到富邦那一組） */
  then?: (main: Locator) => Promise<void>;
}

const SETTINGS: SettingsCase[] = [
  { title: '外觀', row: /^外觀/ },
  { title: '券商連線', row: /^券商連線/ },
  { title: '集保 e 存摺', row: /^集保/ },
  { title: '幣安', row: /^幣安/ },
  { title: '手續費率', row: /^手續費/, then: (m) => m.getByRole('radio', { name: '富邦' }).click() },
  { title: '雲端同步', row: /^雲端同步/ },
  { title: '更新與背景', row: /^更新/ },
  { title: '資料匯出', row: /^資料匯出/ },
];

/** 從手機 hero 的齒輪打開設定，停在分類清單；回傳設定頁的內容區 */
async function openSettings(page: Page, size = PHONE) {
  await start(page, 'overview/home', size);
  await page.getByRole('button', { name: '設定' }).click();
  const main = page.getByRole('main', { name: '設定' });
  await main.getByRole('group', { name: '設定分類' }).waitFor();
  return main;
}

/** 用名字拿，不要用索引 —— 加一張彈出就會把後面每一個 `SHEETS[n]` 錯開一格 */
const sheet = (name: string): SheetCase => {
  const found = SHEETS.find((s) => s.name === name);
  if (!found) throw new Error(`SHEETS 裡沒有「${name}」`);
  return found;
};

const dialogOf = (page: Page, c: SheetCase) =>
  c.dialog
    ? page.getByRole('dialog', { name: c.dialog })
    : page.getByRole(c.alert ? 'alertdialog' : 'dialog').first();

async function openSheet(page: Page, c: SheetCase, size = PHONE) {
  await start(page, c.view, size);
  await c.open(page);
  const dlg = dialogOf(page, c);
  await dlg.waitFor();
  return dlg;
}

/* ---------- 量測 ---------- */

interface Control {
  sel: string;
  name: string;
  w: number;
  h: number;
  inlineLink: boolean;
}

/**
 * 對話框裡看得見的控制項，連同 `::after` 撐出來的感應區。
 *
 * 只量 `getBoundingClientRect` 會把「視覺照設計稿、感應區另外撐大」的做法誤判成
 * 太小（× 是 27px 的圓鈕、開關是 34×19 的滑軌，兩者的感應區都是 40px）。
 */
async function controls(dlg: Locator): Promise<Control[]> {
  return dlg.evaluate((el) => {
    const SEL = 'button, a[href], input, select, textarea, [role="button"], [role="radio"], [role="tab"], [role="switch"], [role="checkbox"]';
    const px = (s: string) => (s.endsWith('px') ? parseFloat(s) : 0);
    return Array.from(el.querySelectorAll(SEL))
      .map((node) => {
        // 股票欄是「代號輸入框 ＋ 名稱 ＋ 現價」拼成的一格，點框裡任何地方都會
        // 把焦點放進輸入框（`StockCombobox` 的 onMouseDown）—— 真正的感應區是
        // 整格，不是那個 84px 寬的輸入框。
        //
        // 勾選框同理：包著它的 <label> 才是點擊目標（點「無期限」四個字一樣會
        // 切換），量那個 label。
        const box = node.closest('.rec-stock') ?? node.closest('label') ?? node;
        const r = box.getBoundingClientRect();
        const a = getComputedStyle(node, '::after');
        const grown = a.content && a.content !== 'none' && a.position === 'absolute';
        const gx = grown ? Math.max(0, -px(a.left)) + Math.max(0, -px(a.right)) : 0;
        const gy = grown ? Math.max(0, -px(a.top)) + Math.max(0, -px(a.bottom)) : 0;
        return {
          sel:
            node.tagName.toLowerCase() +
            (typeof node.className === 'string' && node.className
              ? '.' + node.className.split(' ').filter(Boolean).join('.')
              : ''),
          name: (node.getAttribute('aria-label') ?? node.textContent ?? '').trim().slice(0, 18),
          w: Math.round(r.width + gx),
          h: Math.round(r.height + gy),
          rawW: r.width,
          rawH: r.height,
          // 例外只給**行內文字連結**（欄名那行右邊的「修改」「自動」）。
          // 寫成 `.closest('.fm-label-row')` 的話，那一行裡任何控制項都會被放
          // 掉 —— 「無期限」的勾選框就是這樣安靜地矮了 9px 沒人發現。
          inlineLink: Boolean(node.closest('.fm-label-row') && node.classList.contains('fm-link')),
        };
      })
      .filter((c) => c.rawW > 0 && c.rawH > 0)
      .map(({ rawW: _w, rawH: _h, ...rest }) => rest);
  });
}

/**
 * 同一把尺，量殼層（不是對話框）裡看得見的控制項。
 *
 * `controls()` 只走對話框 —— 手機殼層從來沒被掃過，於是「點開一列才出現」的
 * 編輯／刪除（23×15）、hero ⋯ 選單的項目（32px）、AI 的「開始分析」（30px）
 * 就這樣留在畫面上。選單被 portal 到 body，所以 root 預設是整個 `body`。
 */
async function shellControls(page: Page, root = 'body'): Promise<Control[]> {
  return page.locator(root).first().evaluate((el) => {
    const SEL = 'button, a[href], input, select, textarea, [role="button"], [role="radio"], [role="tab"], [role="switch"], [role="checkbox"], [role="menuitem"]';
    const px = (s: string) => (s.endsWith('px') ? parseFloat(s) : 0);
    return Array.from(el.querySelectorAll(SEL))
      .filter((node) => {
        const r = node.getBoundingClientRect();
        // 看不見的（收合的分頁、還沒展開的列）不算
        return r.width > 0 && r.height > 0 && getComputedStyle(node).visibility !== 'hidden';
      })
      .map((node) => {
        const box = node.closest('label') ?? node;
        const r = box.getBoundingClientRect();
        const a = getComputedStyle(node, '::after');
        const grown = a.content && a.content !== 'none' && a.position === 'absolute';
        const gx = grown ? Math.max(0, -px(a.left)) + Math.max(0, -px(a.right)) : 0;
        const gy = grown ? Math.max(0, -px(a.top)) + Math.max(0, -px(a.bottom)) : 0;
        return {
          sel:
            node.tagName.toLowerCase() +
            (typeof node.className === 'string' && node.className
              ? '.' + node.className.split(' ').filter(Boolean).join('.')
              : ''),
          name: (node.getAttribute('aria-label') ?? node.textContent ?? '').trim().slice(0, 18),
          w: Math.round(r.width + gx),
          h: Math.round(r.height + gy),
          inlineLink: Boolean(node.closest('.fm-label-row') && node.classList.contains('fm-link')),
        };
      });
  });
}

const tooSmall = (list: Control[]) => list.filter((x) => !x.inlineLink && (x.w < TAP || x.h < TAP));

/** 手機的三個分頁（各一頁；其餘的頁只在桌機） */
const MOBILE_VIEWS = ['overview/home', 'invest/holdings', 'funds/accounts'];

/**
 * 真正的橫向捲動：頁面本身、面板，以及面板裡任何一個會長出橫向捲軸的區塊。
 *
 * `overflow: hidden` ＋ `text-overflow: ellipsis`（長名稱截成「元大台灣5…」）
 * 與 `.visually-hidden` 是刻意切掉的，不算 —— 這裡找的是「有東西被推到看不到
 * 的地方，而且只能橫捲才看得到」。
 */
async function overflowX(dlg: Locator): Promise<{ where: string; over: number }[]> {
  return dlg.evaluate((el) => {
    const out: { where: string; over: number }[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > doc.clientWidth) out.push({ where: 'document', over: doc.scrollWidth - doc.clientWidth });
    for (const node of [el, ...Array.from(el.querySelectorAll<HTMLElement>('*'))]) {
      const over = node.scrollWidth - node.clientWidth;
      if (over <= 1) continue;
      const cs = getComputedStyle(node);
      if (cs.overflowX === 'visible') continue;
      if (cs.textOverflow === 'ellipsis') continue;
      // 只給螢幕閱讀器的文字（`.visually-hidden`、Radix 的 VisuallyHidden、隱藏的
      // <legend>）本來就被壓成 1px 的方塊，裡面的字當然「溢出」
      if (node.classList.contains('visually-hidden') || node.clientWidth <= 2) continue;
      out.push({
        where: `${node.tagName}.${node.className || '-'}[${cs.overflowX}] ${(node.textContent ?? '').trim().slice(0, 24)}`,
        over,
      });
    }
    return out;
  });
}

/* ========== 1. 外殼 ========== */

test.describe('底部彈出：外殼', () => {
  test('從 ⋯ 選單打開：焦點在對話框本身，× 不會一打開就亮著焦點框', async ({ page }) => {
    const dlg = await openSheet(page, sheet('同步庫存'));
    const focus = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return { role: el?.getAttribute('role'), isClose: Boolean(el?.closest('.modal-close')) };
    });
    expect(focus).toEqual({ role: 'dialog', isClose: false });
    await expect(dlg.locator('.modal-close')).not.toBeFocused();
    // 鍵盤照樣從 × 開始
    await page.keyboard.press('Tab');
    await expect(dlg.locator('.modal-close')).toBeFocused();
  });

  test('遮罩、面板、把手、安全區都照設計稿', async ({ page }) => {
    const dlg = await openSheet(page, sheet('個股明細')); // 個股明細
    const m = await dlg.evaluate((el) => {
      const cs = getComputedStyle(el);
      const grip = el.querySelector('.modal-grip > span')!;
      const foot = el.querySelector('.modal-actions')!;
      return {
        box: el.getBoundingClientRect().toJSON(),
        radius: cs.borderRadius,
        maxHeight: parseFloat(cs.maxHeight),
        bg: cs.backgroundColor,
        blur: cs.backdropFilter || (cs as unknown as Record<string, string>).webkitBackdropFilter,
        shadow: cs.boxShadow,
        overflow: cs.overflow,
        grip: grip.getBoundingClientRect().toJSON(),
        gripRadius: getComputedStyle(grip).borderRadius,
        footBottom: foot.getBoundingClientRect().bottom,
        footPad: parseFloat(getComputedStyle(foot).paddingBottom),
      };
    });

    // 貼著底、滿寬、上緣 28px 圓角（下緣不做：彈出貼著螢幕底邊，切圓角只會露出遮罩）
    expect(m.box.left).toBe(0);
    expect(m.box.width).toBe(PHONE.width);
    expect(Math.round(m.box.bottom)).toBe(PHONE.height);
    expect(m.radius).toBe('28px 28px 0px 0px');
    // 2026-12 改版拿掉玻璃：實心底、沒有 backdrop 模糊，陰影往上投
    expect(m.bg).toMatch(/^rgb\(/);
    expect(m.blur === 'none' || m.blur === '' || m.blur === undefined).toBe(true);
    expect(m.shadow).toMatch(/ 0px -\d+px \d+px/);
    expect(m.overflow).toBe('hidden');
    // 最高 92% 的可見區：上面留一截，看得出還在原本那一頁
    expect(m.maxHeight).toBeCloseTo(PHONE.height * 0.92, 0);
    expect(m.box.height).toBeLessThanOrEqual(m.maxHeight + 1);
    // 38×4 的把手，置中在最上面
    expect(m.grip.width).toBe(38);
    expect(m.grip.height).toBe(4);
    expect(m.gripRadius).toBe('999px');
    expect(Math.round(m.grip.left + m.grip.width / 2)).toBe(PHONE.width / 2);
    expect(m.grip.top - m.box.top).toBeLessThan(16);
    // 操作列釘在底部、留 home indicator 的空間
    expect(Math.round(m.footBottom)).toBe(PHONE.height);
    expect(m.footPad).toBeGreaterThanOrEqual(16);

    // 遮罩：半透明壓暗後面的頁面（看得出還在原本那一頁）
    const ov = await page.locator('.overlay--sheet').evaluate((el) => getComputedStyle(el).backgroundColor);
    const alpha = Number(/rgba\([^)]*,\s*([\d.]+)\)/.exec(ov)?.[1] ?? 1);
    expect(alpha, ov).toBeGreaterThan(0.1);
    expect(alpha, ov).toBeLessThan(0.6);
  });

  test('拖曳：把手往下拖過門檻就關，焦點回到打開它的那一列；拖一點點會彈回來', async ({ page }) => {
    await start(page, 'invest/holdings');
    const row = page.getByRole('button', { name: '2330 台積電 明細' });
    await row.click();
    const dlg = page.getByRole('dialog');
    await dlg.waitFor();

    const drag = async (dy: number) => {
      const g = (await page.locator('.modal-grip').boundingBox())!;
      const x = g.x + g.width / 2;
      const y = g.y + g.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (let i = 1; i <= 6; i++) await page.mouse.move(x, y + (dy * i) / 6, { steps: 2 });
      await page.mouse.up();
    };

    // 拖不到門檻（90px）：彈回原位，視窗還在
    await drag(40);
    await expect(dlg).toBeVisible();
    await expect
      .poll(async () => Math.round((await dlg.boundingBox())!.y))
      .toBe(Math.round(PHONE.height - (await dlg.evaluate((el) => el.getBoundingClientRect().height))));

    await drag(160);
    await expect(dlg).toHaveCount(0);
    await expect(row).toBeFocused();
  });

  test('拖曳不會搶走輸入框與捲動：在內容區裡往下拉是捲動，在欄位上拖是選字', async ({ page }) => {
    await start(page, 'overview/home');
    await page.locator('.mx-fab').click();
    const dlg = page.getByRole('dialog', { name: '記一筆' });
    await dlg.waitFor();
    // 內容長到會捲（多批賣出）
    await dlg.getByRole('radio', { name: '賣出' }).click();
    await dlg.getByRole('combobox', { name: '股票' }).fill('2330');
    await dlg.getByRole('option', { name: /2330/ }).click();
    await dlg.getByRole('button', { name: '全部賣出' }).click();
    const body = dlg.locator('.modal-body');
    await expect.poll(() => body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

    const before = (await dlg.boundingBox())!.y;
    const b = (await body.boundingBox())!;
    const x = b.x + b.width / 2;
    const y = b.y + 30;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) await page.mouse.move(x, y + i * 25, { steps: 2 });
    await page.mouse.up();
    await page.waitForTimeout(250);
    // 沒有被拖走、也沒有被關掉
    await expect(dlg).toBeVisible();
    expect(Math.round((await dlg.boundingBox())!.y)).toBe(Math.round(before));
  });

  test('操作列：取消固定寬 ＋ 主鈕撐滿剩下的；只有一顆時整寬', async ({ page }) => {
    const dlg = await openSheet(page, sheet('記一筆')); // 記一筆
    const cancel = dlg.getByRole('button', { name: '取消' });
    const save = dlg.getByRole('button', { name: '儲存' });
    const c = (await cancel.boundingBox())!;
    const s = (await save.boundingBox())!;
    expect(c.width).toBeLessThan(120);
    expect(s.width).toBeGreaterThan(c.width * 2);
    // 兩顆同一列、同高
    expect(Math.round(c.y)).toBe(Math.round(s.y));
    expect(Math.round(c.height)).toBe(Math.round(s.height));

    // 全部賣出試算只有「完成」：整寬（設定 2026-12 起是整頁，不再是這裡的例子）
    const st = await openSheet(page, sheet('全部賣出試算'));
    const done = st.locator('.modal-actions').getByRole('button', { name: '完成' });
    const d = (await done.boundingBox())!;
    const panel = (await st.boundingBox())!;
    expect(panel.width - d.width).toBeLessThanOrEqual(41); // 只剩左右的 20px padding
  });

  /**
   * 明細類彈出是**例外**：設計稿 s1 的「加碼／賣出」是等寬兩半，不是「取消 ＋
   * 主鈕」—— 加碼不是要人放棄的動作，壓成取消寬（69px）會把它講成另一回事。
   */
  test('操作列的例外：個股明細的加碼／賣出是等寬兩半（設計稿 s1）', async ({ page }) => {
    const dlg = await openSheet(page, sheet('個股明細'));
    const foot = dlg.locator('.modal-actions');
    const buy = (await foot.getByRole('button', { name: '記錄加碼' }).boundingBox())!;
    const sell = (await foot.getByRole('button', { name: '記錄賣出' }).boundingBox())!;
    expect(Math.abs(buy.width - sell.width)).toBeLessThanOrEqual(4);
    // 兩顆加起來填滿那一列（左右各 16px、中間 8px）
    const panel = (await dlg.boundingBox())!;
    expect(Math.round(buy.width + sell.width)).toBe(Math.round(panel.width - 16 * 2 - 8));
    expect(Math.round(buy.y)).toBe(Math.round(sell.y));
  });

  test('欄位在彈出裡是 16px（iOS 聚焦縮放），桌機維持 14px', async ({ page }) => {
    const dlg = await openSheet(page, sheet('現金帳戶')); // 現金帳戶
    await expect(dlg.getByLabel('帳戶名稱')).toHaveCSS('font-size', '16px');
    // 餘額是這張彈出的主角：遠大於 16px 的置中大輸入
    expect(await dlg.getByLabel('餘額').evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(40);

    // 2026-12 改版：桌機欄位從 13px 放大到 14px（家人也會用），仍比手機小
    await page.setViewportSize(DESKTOP);
    await expect(dlg).not.toHaveClass(/modal--sheet/);
    await expect(dlg.getByLabel('帳戶名稱')).toHaveCSS('font-size', '14px');
  });

  test('確認框也是彈出，但沒有把手（拖不走），點遮罩不關、Esc 才關', async ({ page }) => {
    const dlg = await openSheet(page, sheet('確認框'));
    await expect(dlg).toHaveClass(/modal--sheet/);
    expect(Math.round((await dlg.boundingBox())!.y + (await dlg.boundingBox())!.height)).toBe(PHONE.height);
    await expect(dlg.locator('.modal-grip')).toHaveCount(0);
    await page.mouse.click(PHONE.width / 2, 40);
    await expect(dlg).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);
  });

  /**
   * 真正的螢幕鍵盤只動 `visualViewport.height`，**不動** `window.innerHeight`。
   *
   * 這一題不能用 `setViewportSize` 代替：那會把 layout viewport 一起縮小，
   * `max-height: 92dvh` 自己就會跟著縮 —— 就算 `useSheetViewport` 整段沒接上
   * 也會全綠（它曾經真的沒接上：定位層在 Radix 的 Portal 裡第二輪才掛上，物件
   * ref 在 effect 跑的時候還是 null）。所以這裡改 `visualViewport` 本身。
   */
  test('鍵盤推上來（visualViewport 變矮）時，定位層讓開、面板改用看得到的高度', async ({ page }) => {
    await start(page, 'overview/home');
    await page.locator('.mx-fab').click();
    const dlg = page.getByRole('dialog', { name: '記一筆' });
    await dlg.waitFor();
    await dlg.getByRole('tab', { name: '收支' }).click();
    const amount = dlg.getByLabel('金額');
    await amount.click();

    const KEYBOARD = 336;
    const visible = PHONE.height - KEYBOARD;
    await page.evaluate((kb) => {
      const vv = window.visualViewport!;
      Object.defineProperty(vv, 'height', { configurable: true, get: () => window.innerHeight - kb });
      Object.defineProperty(vv, 'offsetTop', { configurable: true, get: () => 0 });
      vv.dispatchEvent(new Event('resize'));
    }, KEYBOARD);
    await page.waitForTimeout(400);

    const m = await dlg.evaluate((el) => ({
      posBottom: getComputedStyle(el.parentElement!).bottom,
      maxHeight: getComputedStyle(el).maxHeight,
      top: el.getBoundingClientRect().top,
      bottom: el.getBoundingClientRect().bottom,
      foot: el.querySelector('.modal-actions')!.getBoundingClientRect().bottom,
    }));
    // 定位層整個往上讓到鍵盤上緣，面板不再留上面那截空白（看得到的那塊全給它）
    expect(m.posBottom).toBe(`${KEYBOARD}px`);
    expect(m.maxHeight).toBe(`${visible}px`);
    expect(m.top).toBeGreaterThanOrEqual(0);
    expect(Math.round(m.bottom)).toBe(visible);
    expect(m.foot).toBeLessThanOrEqual(visible + 1);
    await expect(amount).toBeFocused();
    // 欄位被捲回看得到的地方（操作列是釘住的，不會蓋到它）
    const box = (await amount.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(m.top - 1);
    expect(box.y + box.height).toBeLessThanOrEqual(m.foot + 1);
    await amount.fill('320');
    await expect(amount).toHaveValue('320');
  });

  /**
   * 鍵盤開著時上限從 92% 變成「看得到的那一整塊」，內容夠長的話面板就會頂到
   * y=0 —— 有瀏海的機器上，22px 的把手與「記一筆」會躲在狀態列底下。殼層的
   * `.mx-hero` 早就吃了 `env(safe-area-inset-top)`，面板的上緣是唯一漏掉的。
   *
   * Playwright 沒辦法給一個真的 `safe-area-inset-top`，所以改寫定位層轉手用的
   * 那個自訂屬性 —— 量的是「hook 有沒有把它算進去」，那正是壞掉的那一段。
   */
  test('鍵盤把面板頂到最高時，上緣要留瀏海的空間', async ({ page }) => {
    await start(page, 'overview/home');
    // 選擇器要跟本來那條一樣具體（`.modal-pos.modal-pos--sheet`），不然蓋不掉
    await page.addStyleTag({ content: '.modal-pos.modal-pos--sheet { --sheet-safe-top: 47px; }' });
    await page.locator('.mx-fab').click();
    const dlg = page.getByRole('dialog', { name: '記一筆' });
    await dlg.waitFor();
    // 內容長到超過上限，面板才會真的頂上去
    await dlg.getByRole('button', { name: /^更多/ }).click();

    const KEYBOARD = 336;
    const visible = PHONE.height - KEYBOARD;
    await page.evaluate((kb) => {
      const vv = window.visualViewport!;
      Object.defineProperty(vv, 'height', { configurable: true, get: () => window.innerHeight - kb });
      Object.defineProperty(vv, 'offsetTop', { configurable: true, get: () => 0 });
      vv.dispatchEvent(new Event('resize'));
    }, KEYBOARD);
    await page.waitForTimeout(400);

    const m = await dlg.evaluate((el) => ({
      maxHeight: getComputedStyle(el).maxHeight,
      top: el.getBoundingClientRect().top,
      bottom: el.getBoundingClientRect().bottom,
      grip: el.querySelector('.modal-grip')!.getBoundingClientRect().top,
    }));
    // 看得到的 508px 扣掉 47px 的瀏海
    expect(m.maxHeight).toBe(`${visible - 47}px`);
    expect(m.top).toBeGreaterThanOrEqual(47);
    expect(m.grip).toBeGreaterThanOrEqual(47);
    expect(Math.round(m.bottom)).toBe(visible);
  });

  test('可見區真的變小（轉向、分割畫面）時，欄位與操作列都還看得到', async ({ page }) => {
    await start(page, 'overview/home');
    await page.locator('.mx-fab').click();
    const dlg = page.getByRole('dialog', { name: '記一筆' });
    await dlg.waitFor();
    await dlg.getByRole('tab', { name: '收支' }).click();
    const amount = dlg.getByLabel('金額');
    await amount.click();

    await page.setViewportSize({ width: PHONE.width, height: 420 });
    await page.waitForTimeout(300);
    await expect(amount).toBeFocused();
    await expect(amount).toBeInViewport();
    await expect(dlg.getByRole('button', { name: '儲存' })).toBeInViewport();
    const box = (await dlg.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(Math.round(box.y + box.height)).toBeLessThanOrEqual(420);
    await amount.fill('320');
    await expect(amount).toHaveValue('320');
  });
});

/* ========== 2. 設計稿的三張彈出 ========== */

test.describe('設計稿的三張彈出', () => {
  test('記一筆 · 交易：買賣別自己一列、股數／成交價兩欄右對齊等寬、券商 chips、預估總金額', async ({ page }) => {
    const dlg = await openSheet(page, sheet('記一筆'));
    await expect(dlg.getByRole('tab', { name: '交易' })).toHaveAttribute('aria-selected', 'true');

    // 買賣別自己一列、排在第一個（2026-12 改版：一欄一個問題，segmented 收成 240px 不再整寬）
    const seg = dlg.getByRole('radiogroup', { name: '買賣別' });
    const segBox = (await seg.boundingBox())!;
    const stockBox = (await dlg.getByRole('combobox', { name: '股票' }).boundingBox())!;
    expect(stockBox.y).toBeGreaterThanOrEqual(segBox.y + segBox.height);
    // 兩顆都夠寬、點得到
    for (const side of ['買進', '賣出']) {
      const b = (await seg.getByRole('radio', { name: side, exact: true }).boundingBox())!;
      expect(b.width, side).toBeGreaterThanOrEqual(TAP);
      expect(b.height, side).toBeGreaterThanOrEqual(TAP);
    }

    // 股數／成交價：兩欄、同一列、右對齊等寬
    const shares = dlg.getByLabel('股數', { exact: true });
    const price = dlg.getByLabel('成交價');
    const sb = (await shares.boundingBox())!;
    const pb = (await price.boundingBox())!;
    expect(Math.round(sb.y)).toBe(Math.round(pb.y));
    expect(sb.x).toBeLessThan(pb.x);
    for (const f of [shares, price]) {
      await expect(f).toHaveCSS('text-align', 'right');
      await expect(f).toHaveCSS('font-variant-numeric', 'tabular-nums');
      expect(await f.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(22);
    }

    await expect(dlg.getByRole('radiogroup', { name: '券商' })).toBeVisible();

    // 收據：合計 22px，手續費自己一列（前端不自己算費率）
    await dlg.getByRole('combobox', { name: '股票' }).fill('2330');
    await dlg.getByRole('option', { name: /2330/ }).click();
    await shares.fill('100');
    await price.fill('1180');
    await expect(dlg.locator('.fm-summary')).toContainText('手續費');
    const value = dlg.locator('.fm-summary-value');
    await expect(value).toHaveCSS('font-size', '22px');
    await expect(value).toHaveCSS('font-weight', '600');
  });

  /**
   * 手機彈出不渲染手續費／證交稅，所以那一列**實際只有兩格** —— 軌道數要跟著
   * 實際的格數走。照宣告的 3 軌排的話，買進時兩個欄位只佔 2/3 寬，切到賣出
   * （4 軌被收成 2 軌）又整個跳寬：同一張表單裡同樣的兩欄有兩種寬度。
   */
  test('記一筆 · 交易：股數／成交價撐滿彈出寬度，買進與賣出一樣寬', async ({ page }) => {
    const dlg = await openSheet(page, sheet('記一筆'));
    const form = dlg.locator('.rec-qty');
    const measure = async () => {
      const f = (await form.boundingBox())!;
      const s = (await dlg.getByLabel('股數', { exact: true }).boundingBox())!;
      const p = (await dlg.getByLabel('成交價').boundingBox())!;
      return { form: f, shares: s, price: p };
    };

    for (const side of ['買進', '賣出']) {
      await dlg.getByRole('radio', { name: side, exact: true }).click();
      const m = await measure();
      // 兩欄等寬
      expect(Math.abs(m.shares.width - m.price.width), side).toBeLessThanOrEqual(1);
      // 第二欄的右緣貼著面板的內距（＝整列被填滿，右邊沒有留一大塊空白）
      expect(m.form.x + m.form.width - (m.price.x + m.price.width), side).toBeLessThanOrEqual(19);
      // 同一列
      expect(Math.round(m.shares.y)).toBe(Math.round(m.price.y));
    }

    // 買進 ⇄ 賣出 切換時欄寬不跳
    await dlg.getByRole('radio', { name: '買進', exact: true }).click();
    const buy = await measure();
    await dlg.getByRole('radio', { name: '賣出', exact: true }).click();
    const sell = await measure();
    expect(Math.round(buy.shares.width)).toBe(Math.round(sell.shares.width));
  });

  test('記一筆 · 交易：手續費與日期收在「更多」裡，改過會自己展開並寫進摘要', async ({ page }) => {
    const dlg = await openSheet(page, sheet('記一筆'));
    const more = dlg.getByRole('button', { name: /^更多/ });
    // 收合時手續費不在畫面上，但摘要說得出它在裡面
    await expect(more).toContainText('費用');
    await expect(dlg.getByLabel('手續費', { exact: true })).not.toBeVisible();

    await more.click();
    const fee = dlg.getByLabel('手續費', { exact: true });
    await expect(fee).toBeVisible();
    // 兩個表單都一直掛著（切分頁不掉草稿），所以「日期」要指名是交易那一份
    await expect(dlg.getByRole('tabpanel', { name: '交易' }).getByLabel('日期')).toBeVisible();

    // 改成手填之後，就算收起來也看得出「改過了」
    await dlg.getByRole('button', { name: '修改手續費' }).click();
    await fee.fill('7');
    await more.click();
    await expect(more).toContainText('費用（已改）');
    // 收起來只是 hidden，值不會掉
    await expect(fee).toHaveValue('7');
    // 收起來之後又被自動打開（改過的東西不躲起來）
    await expect(dlg.getByRole('button', { name: /^更多/ })).toBeVisible();
  });

  test('記一筆 · 消費：金額是第一格、置中的超大輸入；分類是圖示格、對象是 chips', async ({ page }) => {
    await start(page, 'invest/holdings');
    await page.locator('.mx-fab').click();
    const dlg = page.getByRole('dialog', { name: '記一筆' });
    await dlg.getByRole('tab', { name: '收支' }).click();
    await dlg.waitFor();
    await expect(dlg.getByRole('tab', { name: '收支' })).toHaveAttribute('aria-selected', 'true');
    // 手機從記一筆圓鈕進來、自己切到收支：焦點留在分頁鈕上（直接開在收支、金額先拿焦點的入口在桌機）
    const amount = dlg.getByLabel('金額');
    const size = () => amount.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(await size()).toBe(60);
    await expect(amount).toHaveCSS('text-align', 'center');
    // 位數多了自動縮小，整個數字都看得到
    await amount.fill('12,345,678.50');
    expect(await size()).toBeLessThan(60);
    expect(await amount.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

    // 第一格：比項目、分類、對象都上面
    const a = (await amount.boundingBox())!;
    const title = (await dlg.getByLabel('項目').boundingBox())!;
    expect(a.y).toBeLessThan(title.y);
    await expect(dlg.getByRole('radiogroup', { name: '分類' })).toBeVisible();
    await expect(dlg.getByRole('radiogroup', { name: '對象' })).toBeVisible();
  });

  test('個股明細：單價最大、市值與損益其次、六個部位數字，加碼／賣出在操作列', async ({ page }) => {
    const dlg = await openSheet(page, sheet('個股明細'));
    await expect(dlg.locator('.mx-shead')).toContainText('台積電');
    await expect(dlg.locator('.mx-shead')).toContainText('2330');
    // 字級：單價 52px、市值 24px／600
    await expect(dlg.locator('.mx-sd-price')).toHaveCSS('font-size', '52px');
    await expect(dlg.getByRole('region', { name: '現價' })).toContainText(`NT$${tsmc.price.toLocaleString('zh-TW')}`);
    const position = dlg.getByRole('region', { name: '我的部位' });
    await expect(position.locator('[data-metric="mv"] b')).toHaveCSS('font-size', '24px');
    await expect(position.locator('[data-metric="mv"] b')).toHaveCSS('font-weight', '600');
    await expect(position).toContainText('未實現損益');

    await expect(dlg.getByRole('region', { name: '近期價格走勢' })).toHaveCount(0);

    await expect(position.locator('.mx-sd-facts dt')).toHaveText(['股數', '均價', '佔投資', '佔總資產', '已領股息', '含息損益']);
    // 批次明細（設計稿沒畫，但多券商是這個 App 的核心）照舊在
    await expect(dlg.getByLabel('批次明細')).toBeVisible();

    // 兩顆鈕在操作列，不是內容的最後一段
    const foot = dlg.locator('.modal-actions');
    await expect(foot.getByRole('button', { name: '記錄加碼' })).toBeVisible();
    await expect(foot.getByRole('button', { name: '記錄賣出' })).toBeVisible();
    expect(Math.round((await foot.boundingBox())!.y + (await foot.boundingBox())!.height)).toBe(PHONE.height);

    // 「記錄賣出」轉開記一筆，帶好這一檔與賣出
    await foot.getByRole('button', { name: '記錄賣出' }).click();
    const rec = page.getByRole('dialog', { name: '記一筆' });
    await expect(rec.getByRole('radio', { name: '賣出' })).toHaveAttribute('aria-checked', 'true');
    await expect(rec.getByRole('combobox', { name: '股票' })).toHaveValue('2330');
  });

  test('換匯／轉帳：從（上）到（下）兩張面板，中間的圓鈕把帳戶與金額整組對調', async ({ page }) => {
    const dlg = await openSheet(page, sheet('換匯／轉帳'));
    const from = dlg.getByRole('radiogroup', { name: '轉出帳戶' });
    const to = dlg.getByRole('radiogroup', { name: '轉入帳戶' });
    await from.getByRole('radio', { name: '台新銀行' }).click();
    await to.getByRole('radio', { name: '國泰世華' }).click();
    await dlg.getByLabel(/^轉出金額/).fill('10,000');
    await dlg.getByLabel(/^轉入金額/).fill('9,900');

    const swap = dlg.getByRole('button', { name: '對調轉出與轉入' });
    const s = (await swap.boundingBox())!;
    expect((await from.boundingBox())!.y).toBeLessThan(s.y);
    expect((await to.boundingBox())!.y).toBeGreaterThan(s.y);
    await swap.click();
    await expect(from.getByRole('radio', { name: '國泰世華' })).toHaveAttribute('aria-checked', 'true');
    await expect(to.getByRole('radio', { name: '台新銀行' })).toHaveAttribute('aria-checked', 'true');
    await expect(dlg.getByLabel(/^轉出金額/)).toHaveValue('9,900');
    await expect(dlg.getByLabel(/^轉入金額/)).toHaveValue('10,000');
  });

  /**
   * 設定（2026-12 起是整頁，不是彈出）：手機先是分類清單，點「外觀」才是主題圓與漲跌色。
   * 沒有「完成」—— 一按就生效，‹ 離開設定回到原本那一頁。
   */
  test('設定：分類清單；外觀裡有主題圓、漲跌色二選一，沒有桌機的表格密度', async ({ page }) => {
    const main = await openSettings(page);
    await expect(page.getByRole('heading', { level: 1, name: '設定' })).toBeVisible();
    // 設定頁自己一整頁：沒有 hero 與 tab bar 擋著
    await expect(page.locator('.mx-tabbar')).toHaveCount(0);
    const list = main.getByRole('group', { name: '設定分類' });
    for (const c of SETTINGS) await expect(list.getByRole('button', { name: c.row })).toBeVisible();

    await list.getByRole('button', { name: /^外觀/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: '外觀' })).toBeVisible();
    await expect(main.getByRole('group', { name: '主題色系' }).getByRole('button')).toHaveCount(6);
    await expect(main.getByRole('radiogroup', { name: '漲跌色' }).getByRole('radio')).toHaveCount(2);
    // 表格密度只管桌機表格，手機不給這個選項
    await expect(main.getByText('表格密度')).toHaveCount(0);
    await expect(main.getByRole('button', { name: '完成' })).toHaveCount(0);
  });

  test('設定的鑽入頁：‹ 返回、標題換掉，回得來；清單的 ‹ 回到原本那一頁', async ({ page }) => {
    const main = await openSettings(page);
    const list = main.getByRole('group', { name: '設定分類' });
    await list.getByRole('button', { name: /^券商連線/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: '券商連線' })).toBeVisible();
    const back = main.getByRole('button', { name: '返回設定' });
    // 點進去之後焦點在 ‹（鍵盤／報讀器知道換頁了）
    await expect(back).toBeFocused();
    await back.click();
    await expect(page.getByRole('heading', { level: 1, name: '設定' })).toBeVisible();
    // 回到清單時焦點回到剛剛那一列
    await expect(list.getByRole('button', { name: /^券商連線/ })).toBeFocused();

    await list.getByRole('button', { name: /^資料匯出/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: '資料匯出' })).toBeVisible();
    await main.getByRole('button', { name: '返回設定' }).click();

    // 清單左上的 ‹ 離開設定，回到打開它的那一頁，焦點回到齒輪
    await main.getByRole('button', { name: '離開設定' }).click();
    await expect(page.getByRole('main', { name: '設定' })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: '主選單' }).locator('[aria-current="page"]')).toHaveText('總覽');
    await expect(page.getByRole('button', { name: '設定' })).toBeFocused();
  });
});

/* ========== 3. 每一個彈出都裝得進手機 ========== */

for (const size of [PHONE, SMALL, LARGE]) {
  test.describe(`每個彈出都裝得進 ${size.width}×${size.height}`, () => {
    for (const c of SHEETS) {
      test(c.name, async ({ page }) => {
        const dlg = await openSheet(page, c, size);
        await page.waitForTimeout(200);

        // 底部彈出、滿寬、貼著底
        await expect(dlg).toHaveClass(/modal--sheet/);
        const box = (await dlg.boundingBox())!;
        expect(Math.round(box.width)).toBe(size.width);
        expect(Math.round(box.y + box.height)).toBe(size.height);
        expect(box.y).toBeGreaterThanOrEqual(0);

        // 操作列（有的話）整個在畫面內
        const foot = dlg.locator('.modal-actions');
        if (await foot.count()) {
          const f = (await foot.boundingBox())!;
          expect(f.y + f.height).toBeLessThanOrEqual(size.height + 1);
          expect(f.y).toBeGreaterThanOrEqual(0);
        }

        // 沒有橫向捲動（表格、chips 都要收在寬度裡）
        expect(await overflowX(dlg)).toEqual([]);

        // 每個控制項都有名字，而且點得到
        for (const el of await dlg.locator('input:visible, select:visible, textarea:visible, button:visible').all()) {
          await expect(el).toHaveAccessibleName(/\S/);
        }
        const small = (await controls(dlg)).filter(
          // 例外：欄名那一行右邊的「修改／自動」是行內文字連結（WCAG 2.2 的 target
          // size 也把行內連結列為例外）—— 撐到 40px 會蓋到下面輸入框的右上角
          (x) => !x.inlineLink && (x.w < TAP || x.h < TAP),
        );
        expect(small, JSON.stringify(small)).toEqual([]);
      });
    }
  });

  // 設定是整頁（不是彈出），但一樣要裝得進同一支手機：分類清單與每一類各掃一次
  test.describe(`設定頁裝得進 ${size.width}×${size.height}`, () => {
    for (const c of [null, ...SETTINGS]) {
      test(c ? c.title : '分類清單', async ({ page }) => {
        const main = await openSettings(page, size);
        if (c) {
          await main.getByRole('group', { name: '設定分類' }).getByRole('button', { name: c.row }).click();
          await expect(page.getByRole('heading', { level: 1, name: c.title })).toBeVisible();
          await c.then?.(main);
        }
        await page.waitForTimeout(200);

        // 沒有橫向捲動（券商分頁、費率表、匯出選項都要收在寬度裡）
        expect(await overflowX(main)).toEqual([]);

        // 每個控制項都有名字，而且點得到
        for (const el of await main.locator('input:visible, select:visible, textarea:visible, button:visible').all()) {
          await expect(el).toHaveAccessibleName(/\S/);
        }
        const small = tooSmall(await shellControls(page, '.mx-app'));
        expect(small, JSON.stringify(small)).toEqual([]);
      });
    }
  });
}

/* ========== 4. 手機殼層 ========== */

test.describe('手機殼層', () => {
  test('tab bar 與 FAB 避開底部安全區；內容的最後一列不會被它們蓋住', async ({ page }) => {
    await start(page, 'invest/holdings');
    const m = await page.evaluate(() => {
      const content = document.querySelector('.mx-main')!;
      const bar = document.querySelector('.mx-tabbar')!.getBoundingClientRect();
      const tabs = document.querySelector('.mx-tabs')!.getBoundingClientRect();
      const fab = document.querySelector('.mx-fab')!.getBoundingClientRect();
      return {
        contentBottom: content.getBoundingClientRect().bottom - parseFloat(getComputedStyle(content).paddingBottom),
        barTop: bar.top,
        barBottom: bar.bottom,
        tabs: { top: tabs.top, bottom: tabs.bottom, right: tabs.right },
        fab: { top: fab.top, bottom: fab.bottom, left: fab.left, right: fab.right },
      };
    });
    expect(Math.round(m.barBottom)).toBe(PHONE.height);
    // 分頁膠囊與記一筆圓鈕都離螢幕底緣至少 14px（沒有安全區時的最小值）
    expect(m.tabs.bottom).toBeLessThanOrEqual(PHONE.height - 14);
    expect(m.fab.bottom).toBeLessThanOrEqual(PHONE.height - 14);
    // 記一筆是分頁膠囊右邊獨立的圓鈕：同一條中線、不疊在膠囊上、不超出右緣
    expect(m.fab.left).toBeGreaterThanOrEqual(m.tabs.right);
    expect(Math.abs((m.fab.top + m.fab.bottom) / 2 - (m.tabs.top + m.tabs.bottom) / 2)).toBeLessThanOrEqual(1);
    expect(m.fab.right).toBeLessThanOrEqual(PHONE.width);
    // 內容的可用底緣在整條 tab bar（含上面的漸層）上面
    expect(m.contentBottom).toBeLessThanOrEqual(Math.min(m.barTop, m.tabs.top, m.fab.top));
  });

  test('提示（toast）浮在 tab bar 上面，不是壓在它身上', async ({ page }) => {
    await start(page, 'invest/holdings');
    await page.locator('.mx-fab').click();
    const dlg = page.getByRole('dialog', { name: '記一筆' });
    await dlg.getByRole('tab', { name: '收支' }).click();
    await dlg.getByLabel('金額').fill('320');
    await dlg.getByLabel('項目').fill('晚餐');
    await dlg.getByRole('button', { name: '儲存' }).click();
    const toast = page.locator('.wb-toast');
    await expect(toast).toBeVisible();
    const t = (await toast.boundingBox())!;
    const bar = (await page.locator('.mx-tabbar').boundingBox())!;
    expect(t.y + t.height).toBeLessThanOrEqual(bar.y);
  });

  test('每個分頁各自記住捲到哪裡；換回來不會停在上一頁的位置', async ({ page }) => {
    // 設計稿的資料只有 7 檔，捲不動 —— 加到 24 檔才有「捲到一半」這件事
    const data = structuredClone(designData);
    const seed = data.snapshot.stocks[0]!;
    for (let i = 0; i < 18; i++) {
      data.snapshot.stocks.push({
        ...structuredClone(seed),
        id: `stk-extra-${i}`,
        symbol: `90${String(i).padStart(2, '0')}`,
        name: `測試${i}`,
      });
    }
    errors = collectPageErrors(page);
    api = await mockApi(page, data, { overrides: OVERRIDES });
    await page.clock.setFixedTime(DESIGN_NOW);
    await page.setViewportSize(PHONE);
    await page.addInitScript(() => localStorage.setItem('mywallet.view', 'invest/holdings'));
    await page.goto('/', { waitUntil: 'networkidle' });

    const content = page.locator('.mx-main');
    await expect.poll(() => content.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await content.evaluate((el) => el.scrollTo(0, 220));
    await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBeGreaterThan(150);

    // 換到帳戶：從頭開始
    const tabs = page.getByRole('navigation', { name: '主選單' });
    await tabs.getByRole('button', { name: '帳戶' }).click();
    await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBe(0);

    // 換回持股：回到剛剛的位置
    await tabs.getByRole('button', { name: '持股' }).click();
    await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBeGreaterThan(150);
  });

  test('持股清單沒有欄名列：捲到哪裡，每一列都自己說得出哪個數字是什麼', async ({ page }) => {
    await start(page, 'invest/holdings');
    await page.locator('.mx-main').evaluate((el) => el.scrollTo(0, 260));
    await page.waitForTimeout(150);
    const rows = page.locator('.mx-hold-item');
    expect(await rows.count()).toBeGreaterThan(2);
    for (const row of await rows.all()) {
      await expect(row).toHaveAccessibleName(/市值 NT\$[\d,]+，未實現損益 [+−]?NT\$[\d,]+（[+−]?[\d.]+%），佔總資產 [\d.]+%/);
    }
    // 依哪一欄排、往哪個方向，也寫得出來
    await expect(page.getByRole('button', { name: /^依市值排序，目前由大到小/ })).toBeVisible();
  });

  test('手機沒有只剩 hover 才看得到的資訊：title 裡的說明都畫出來了', async ({ page }) => {
    // 首頁三個關鍵數字的說明（桌機掛 title）：扣費後的未實現、含息報酬、本月收支拆帳
    await start(page, 'overview/home');
    const stat = (key: string) => page.locator(`.mx-stat[data-kpi="${key}"]`);
    await expect(stat('unrealized')).toContainText('扣除賣出手續費與證交稅後');
    await expect(stat('dividends')).toContainText('含息報酬');
    await expect(stat('monthNet')).toContainText(/收入 NT\$[\d,]+ − 支出 NT\$[\d,]+ − 還款/);
    for (const key of ['unrealized', 'dividends', 'monthNet']) {
      // 畫出來了就不要再掛一份只有 hover 才看得到的 title
      await expect(stat(key)).not.toHaveAttribute('title');
      await expect(stat(key).locator('.note')).toBeVisible();
      await expect(stat(key).locator('.note')).toHaveCSS('font-variant-numeric', 'tabular-nums');
    }

    // 外幣帳戶的約當台幣，同樣是數字（帳戶頁直接寫在那張卡上）
    const data = structuredClone(designData);
    data.snapshot.cash = [
      ...data.snapshot.cash,
      { id: 'cash-usd', institution: '外幣帳戶', currency: 'USD', amount: 3_000, rate: 32, twdValue: 96_000, note: '' },
    ];
    errors = collectPageErrors(page);
    api = await mockApi(page, data, { overrides: OVERRIDES });
    await page.clock.setFixedTime(DESIGN_NOW);
    await page.addInitScript(() => localStorage.setItem('mywallet.view', 'funds/accounts'));
    await page.goto('/', { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /^外幣帳戶/ }).click();
    const twd = page.locator('.mx-bank', { hasText: '外幣帳戶' }).locator('.twd');
    await expect(twd).toHaveText('≈ NT$96,000');
    await expect(twd).toHaveCSS('font-variant-numeric', 'tabular-nums');
  });
});

/* ========== 5. 手機殼層：版面在每一種手機寬度上都成立 ========== */

test.describe('手機殼層：不同寬度', () => {
  /**
   * 數字欄被切掉時是**從字形中間**切斷的：+960 會畫成「+96」，讀起來是一個合理但錯誤的
   * 數字。所以每一種寬度都量：清單不橫捲、市值與損益完整、右緣對齊同一條線。
   */
  for (const width of [320, 360, 375, 390, 412, 430]) {
    test(`持股清單在 ${width} 寬不橫捲，市值與損益都完整、右緣對齊`, async ({ page }) => {
      await start(page, 'invest/holdings', { width, height: 800 });
      await page.locator('.mx-hold-item').first().waitFor();
      const m = await page.locator('.mx-hold-item').evaluateAll((els) =>
        els.map((el) => {
          const card = el.getBoundingClientRect();
          const mv = el.querySelector('.mv')!;
          const pl = el.querySelector('.pl')!;
          return {
            over: el.scrollWidth - el.clientWidth,
            cut: Math.max(mv.scrollWidth - mv.clientWidth, pl.scrollWidth - pl.clientWidth),
            mvRight: Math.round(card.right - mv.getBoundingClientRect().right),
            plRight: Math.round(card.right - pl.getBoundingClientRect().right),
            left: card.left,
            right: card.right,
          };
        }),
      );
      expect(m.length).toBeGreaterThan(2);
      for (const r of m) {
        expect(r.over, JSON.stringify(r)).toBeLessThanOrEqual(0);
        expect(r.cut, JSON.stringify(r)).toBeLessThanOrEqual(1);
        expect(r.mvRight, JSON.stringify(r)).toBe(r.plRight);
        expect(r.mvRight, JSON.stringify(r)).toBeGreaterThanOrEqual(8);
        expect(r.left).toBeGreaterThanOrEqual(0);
        expect(r.right).toBeLessThanOrEqual(width);
      }
      expect(new Set(m.map((r) => r.mvRight)).size).toBe(1);
      expect(await page.locator('.mx-main').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    });
  }

  test('窄手機（360）上未實現損益的數字是完整的，不是被切了一位', async ({ page }) => {
    await start(page, 'invest/holdings', SMALL);
    const row = page.locator('.mx-hold-item', { hasText: '2330' }).first();
    await expect(row.locator('.pl')).toHaveText('+NT$50,000+9.26%');
    await expect(row).toHaveAttribute('aria-label', /未實現損益 \+NT\$50,000（\+9\.26%）/);
    expect(await row.locator('.pl').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  });

  /**
   * 展開列才出現的控制項、hero 的 ⋯ 選單、提示的 ×：階段 5 掃可點區域時只走了
   * 「一進來就看得到」的東西，這三類全部漏掉 —— 其中包含 16px 外就是「刪除」的
   * 「編輯」。這一組把它們補進同一把尺裡。
   */
  // 每個分頁各一個 test：塞在同一個 test 裡會貼著 30 秒逾時，並行跑時常常超時
  test.describe('3 個分頁上看得見的控制項都點得到（≥ 40px）', () => {
    for (const view of MOBILE_VIEWS) {
      test(view, async ({ page }) => {
        await start(page, view);
        await page.waitForTimeout(150);
        const small = tooSmall(await shellControls(page, '.mx-app'));
        expect(small, `${view}: ${JSON.stringify(small)}`).toEqual([]);
      });
    }
  });

  test('點開一列才出現的編輯／刪除也點得到，而且兩顆不重疊', async ({ page }) => {
    const cases: [string, string, string][] = [
      ['funds/accounts', '.mx-debt-sum', '.mx-debt-more'],
    ];
    for (const [view, row, revealed] of cases) {
      await start(page, view);
      const rows = page.locator(row);
      const n = await rows.count();
      expect(n, `${view} ${row}`).toBeGreaterThan(0);
      // 每一列都展開量一次：動作的數量會因列而異（還款的那一列多一顆「到負債頁」），
      // 只量第一列的話三顆擠一排那種情況掃不到
      for (let i = 0; i < n; i++) {
        await rows.nth(i).click();
        const block = page.locator(revealed).first();
        await block.waitFor();
        await page.waitForTimeout(80);

        const small = tooSmall(await shellControls(page, revealed));
        expect(small, `${view} ${revealed} #${i}: ${JSON.stringify(small)}`).toEqual([]);

        const m = await block.evaluate((el) => {
          const px = (s: string) => (s.endsWith('px') ? parseFloat(s) : 0);
          const hit = (node: Element) => {
            const r = node.getBoundingClientRect();
            const a = getComputedStyle(node, '::after');
            const grown = a.content && a.content !== 'none' && a.position === 'absolute';
            return grown
              ? { left: r.left + px(a.left), right: r.right - px(a.right), top: r.top + px(a.top), bottom: r.bottom - px(a.bottom) }
              : { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
          };
          const acts = Array.from(el.querySelectorAll('.mx-link')).map(hit);
          return {
            // 感應區只能「接在一起」，不能疊 —— 疊到的話邊界那幾 px 會點到隔壁，
            // 而這幾排的隔壁是「刪除」
            // （動作會換行，所以兩兩比：左右或上下至少有一邊是分開的）
            gaps: acts.flatMap((a, j) =>
              acts.slice(j + 1).map((b) =>
                Math.round(Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom)),
              ),
            ),
            over: el.scrollWidth - el.clientWidth,
          };
        });
        for (const g of m.gaps) expect(g, `${view} ${revealed} #${i} gaps=${m.gaps}`).toBeGreaterThanOrEqual(0);
        // 間距開大之後三顆動作也不能把列撐到橫捲
        expect(m.over, `${view} ${revealed} #${i} 溢出`).toBeLessThanOrEqual(1);

        await rows.nth(i).click();
      }
    }
  });

  test('hero 的 ⋯ 選單（手機上多數寫入動作的唯一入口）項目也是 40px；桌機維持 32px', async ({ page }) => {
    for (const view of ['invest/holdings', 'funds/accounts']) {
      await start(page, view);
      await page.getByRole('button', { name: '更多動作' }).first().click();
      await page.getByRole('menuitem').first().waitFor();
      const small = tooSmall(await shellControls(page, '.wb-menu'));
      expect(small, `${view}: ${JSON.stringify(small)}`).toEqual([]);
      await page.keyboard.press('Escape');
    }

    await start(page, 'invest/holdings', DESKTOP);
    await page.getByRole('button', { name: '更多動作' }).first().click();
    const item = page.getByRole('menuitem').first();
    await item.waitFor();
    await expect(page.locator('.wb-menu')).not.toHaveClass(/mobile/);
    expect(Math.round((await item.boundingBox())!.height)).toBe(32);
  });

  test('提示（toast）沒有 ×，點膠囊本身就收掉', async ({ page }) => {
    await start(page, 'invest/holdings');
    await page.locator('.mx-fab').click();
    const dlg = page.getByRole('dialog', { name: '記一筆' });
    await dlg.getByRole('tab', { name: '收支' }).click();
    await dlg.getByLabel('金額').fill('320');
    await dlg.getByLabel('項目').fill('晚餐');
    await dlg.getByRole('button', { name: '儲存' }).click();
    const toast = page.locator('.wb-toast');
    await toast.waitFor();
    await expect(toast.getByRole('button')).toHaveCount(0);
    await toast.click();
    await expect(toast).toHaveCount(0);
  });

  /**
   * `.mx-main` 只存在於手機殼層 —— 轉一次向（越過 720px 再轉回來）整個殼層會
   * 重新掛載，捲動監聽器必須跟著接到新節點上。物件 ref ＋ `[]` 相依的寫法在這裡
   * 會安靜地失效：之後捲到哪裡都不再被記錄，換分頁還會放回轉向前的舊值。
   */
  test('轉向（直式 → 橫式 → 直式）之後，分頁的捲動位置還是記得住', async ({ page }) => {
    const data = structuredClone(designData);
    const seed = data.snapshot.stocks[0]!;
    for (let i = 0; i < 18; i++) {
      data.snapshot.stocks.push({
        ...structuredClone(seed),
        id: `stk-extra-${i}`,
        symbol: `90${String(i).padStart(2, '0')}`,
        name: `測試${i}`,
      });
    }
    errors = collectPageErrors(page);
    api = await mockApi(page, data, { overrides: OVERRIDES });
    await page.clock.setFixedTime(DESIGN_NOW);
    await page.setViewportSize(PHONE);
    await page.addInitScript(() => localStorage.setItem('mywallet.view', 'invest/holdings'));
    await page.goto('/', { waitUntil: 'networkidle' });

    // 轉成橫式：越過 720px，手機殼層整個卸載
    await page.setViewportSize({ width: PHONE.height, height: PHONE.width });
    await expect(page.locator('.mx-app')).toHaveCount(0);
    await page.setViewportSize(PHONE);
    await expect(page.locator('.mx-app')).toHaveCount(1);

    const content = page.locator('.mx-main');
    await expect.poll(() => content.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await content.evaluate((el) => el.scrollTo(0, 500));
    await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBeGreaterThan(400);

    const tabs = page.getByRole('navigation', { name: '主選單' });
    await tabs.getByRole('button', { name: '帳戶' }).click();
    await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBe(0);
    await tabs.getByRole('button', { name: '持股' }).click();
    // 轉向後捲到的位置要被記住（壞掉時這裡是 0，或轉向前的舊值）
    await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBeGreaterThan(400);
  });

  test.describe('3 個分頁裡沒有「會 focus 但沒有身分」的元素', () => {
    for (const view of MOBILE_VIEWS) {
      test(view, async ({ page }) => {
        await start(page, view);
        await page.waitForTimeout(120);
        const orphans = await page.locator('.mx-main').evaluate((el) =>
          Array.from(el.querySelectorAll('[tabindex="0"]'))
            .filter((n) => !['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA'].includes(n.tagName))
            .filter((n) => !n.getAttribute('role') || !(n.getAttribute('aria-label') ?? '').trim())
            .map((n) => `${n.tagName}.${n.className}`),
        );
        expect(orphans, `${view}: ${JSON.stringify(orphans)}`).toEqual([]);
      });
    }
  });
});

/* ========== 6. 桌機沒有退步 ========== */

test.describe('桌機 1440×900 沒有退步', () => {
  test('仍是置中卡片：沒有把手、操作列靠右、欄位 14px', async ({ page }) => {
    await start(page, 'funds/accounts', DESKTOP);
    // 桌機的「新增帳戶」在頁首的動作列（手機收在 ⋯）
    await page.getByRole('button', { name: '新增帳戶' }).click();
    const dlg = page.getByRole('dialog', { name: '新增帳戶' });
    await expect(dlg).not.toHaveClass(/modal--sheet/);
    await expect(dlg.locator('.modal-grip')).toHaveCount(0);
    const box = (await dlg.boundingBox())!;
    expect(Math.round(box.width)).toBe(440);
    expect(Math.round(box.x + box.width / 2)).toBe(DESKTOP.width / 2);
    await expect(dlg.getByLabel('帳戶名稱')).toHaveCSS('font-size', '14px');

    // 取消與儲存靠右、不撐滿
    const cancel = (await dlg.getByRole('button', { name: '取消' }).boundingBox())!;
    const save = (await dlg.getByRole('button', { name: '儲存' }).boundingBox())!;
    expect(save.width).toBeLessThan(120);
    expect(cancel.x).toBeLessThan(save.x);
    expect(save.x + save.width).toBeGreaterThan(box.x + box.width - 40);
  });

  test('確認框在桌機還是 380px 的置中卡片', async ({ page }) => {
    await start(page, 'invest/trades', DESKTOP);
    const row = page.locator('.iv-tt-row').first();
    await row.hover();
    await row.getByRole('button', { name: /刪除/ }).click();
    const dlg = page.getByRole('alertdialog');
    await expect(dlg).not.toHaveClass(/modal--sheet/);
    expect(Math.round((await dlg.boundingBox())!.width)).toBe(380);
  });
});


/* ========== 最終檢查修掉的：手機彈出的細節 ========== */

/** start 的變體：額外的覆寫（讀取失敗、寫入失敗）與預期會出現的主控台錯誤 */
async function startWith(
  page: Page,
  view: string,
  size: { width: number; height: number },
  extra: Record<string, RouteHandler>,
  ignore: RegExp[] = [],
) {
  errors = collectPageErrors(page, ignore);
  api = await mockApi(page, designData, { overrides: { ...OVERRIDES, ...extra } });
  await page.clock.setFixedTime(DESIGN_NOW);
  await page.setViewportSize(size);
  await page.addInitScript((v) => localStorage.setItem('mywallet.view', v), view);
  await page.goto('/', { waitUntil: 'networkidle' });
}

const HTTP_ERRORS = [/Failed to load resource/, /status of (400|500)/];
const tsmc = snap.stocks.find((s) => s.symbol === '2330')!;
const int = (n: number) => Math.round(n).toLocaleString('zh-TW');

/** 元素正中間那一點點下去，點到的是不是它自己（沒被操作列、遮罩蓋住） */
const hittable = (loc: Locator) =>
  loc.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return Boolean(top && el.contains(top));
  });

async function pickStock(dlg: Locator, symbol: string) {
  const combo = dlg.getByRole('combobox', { name: '股票' });
  await combo.fill(symbol);
  await dlg.getByRole('option', { name: new RegExp(symbol) }).first().click();
}

/* ========== 手指的動作：捲動、誤觸、看不到的錯誤 ========== */

test.describe('底部彈出：手指的動作', () => {
  test.use({ hasTouch: true, isMobile: true });

  /** 真的觸控序列（Playwright 的 mouse 不會觸發瀏覽器的捲動判定） */
  async function swipe(page: Page, x: number, from: number, to: number) {
    const cdp = await page.context().newCDPSession(page);
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x, y }] });
    await send('touchStart', from);
    for (let i = 1; i <= 12; i++) {
      await send('touchMove', from + ((to - from) * i) / 12);
      await page.waitForTimeout(16);
    }
    await send('touchEnd');
    await page.waitForTimeout(400);
  }
  /** 從記一筆圓鈕打開（預設開在交易）；`expense` 再切到收支分頁 */
  const openRecord = async (page: Page, expense = true) => {
    await page.locator('.mx-fab').click();
    const dlg = page.getByRole('dialog', { name: '記一筆' });
    await dlg.waitFor();
    if (expense) await dlg.getByRole('tab', { name: '收支' }).click();
    await page.waitForTimeout(400);
    return dlg;
  };
  const scrollTop = (dlg: Locator) => dlg.locator('.modal-body').evaluate((el) => el.scrollTop);

  test('從下拉上開始往上捲：內容捲動、清單不打開；點一下才打開', async ({ page }) => {
    await start(page, 'overview/home', { width: 390, height: 700 });
    const dlg = await openRecord(page);
    const box = (await dlg.getByLabel('幣別').boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await swipe(page, x, y, y - 150);
    expect(await scrollTop(dlg)).toBeGreaterThan(50);
    await expect(page.locator('.fm-menu')).toHaveCount(0);
    await dlg.locator('.modal-body').evaluate((el) => el.scrollTo(0, 0));
    await page.touchscreen.tap(x, y);
    await expect(page.getByRole('listbox', { name: '幣別' })).toBeVisible();
  });

  test('內容在最上面時往下拉會關；已經往下捲過時只是捲回來', async ({ page }) => {
    await start(page, 'overview/home', { width: 390, height: 700 });
    const dlg = await openRecord(page);
    const top = (await dlg.boundingBox())!.y;
    await dlg.locator('.modal-body').evaluate((el) => el.scrollTo(0, 120));
    await swipe(page, 60, top + 250, top + 320);
    await expect(dlg).toBeVisible();
    expect(await scrollTop(dlg)).toBeLessThan(120);
    await dlg.locator('.modal-body').evaluate((el) => el.scrollTo(0, 0));
    await swipe(page, 60, top + 250, top + 450);
    await expect(dlg).toHaveCount(0);
  });

  test('填到一半誤觸遮罩：不關，問要不要捨棄；月曆開著時只收月曆', async ({ page }) => {
    await start(page, 'overview/home');
    const dlg = await openRecord(page);
    await dlg.getByRole('button', { name: '開啟月曆' }).first().click();
    await expect(page.locator('.fm-cal')).toBeVisible();
    await page.touchscreen.tap(PHONE.width / 2, 30);
    await expect(page.locator('.fm-cal')).toHaveCount(0);
    await expect(dlg).toBeVisible();

    await dlg.getByLabel('項目').fill('草稿');
    await page.touchscreen.tap(PHONE.width / 2, 30);
    await dlg.getByRole('button', { name: '繼續填寫' }).click();
    await expect(dlg.getByLabel('項目')).toHaveValue('草稿');
    await page.touchscreen.tap(PHONE.width / 2, 30);
    await dlg.getByRole('button', { name: '捨棄' }).click();
    await expect(dlg).toHaveCount(0);
  });

  test('捲到下面按儲存：第一個錯誤捲回看得到的地方、拿到焦點', async ({ page }) => {
    await start(page, 'invest/holdings');
    const dlg = await openRecord(page, false);
    await dlg.getByRole('button', { name: /^更多/ }).click();
    await dlg.locator('.modal-body').evaluate((el) => el.scrollTo(0, 9999));
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg.getByRole('combobox', { name: '股票' })).toBeFocused();
    await expect(dlg.locator('.fm-error')).toBeInViewport({ ratio: 1 });
  });

  test('持股只看 % 時，外殼不會因為隱藏文字變成可以捲（標題列被推出畫面）', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('mywallet.hideHoldingAmounts', '1'));
    await start(page, 'invest/holdings');
    await page.getByRole('button', { name: /^2330 台積電 明細/ }).click();
    const dlg = page.getByRole('dialog', { name: '2330 台積電' });
    await dlg.waitFor();
    expect(await dlg.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
  });
});

test.describe('最終檢查：手機彈出', () => {
  test('個股明細裡有全部賣出試算（手機以前拿得到）；持股 ⋯ 有整份的全部賣出試算', async ({ page }) => {
    await start(page, 'invest/holdings');
    await page.locator(`[data-focus-key="stock:${tsmc.id}"]`).click();
    const dlg = page.getByRole('dialog', { name: '2330 台積電' });
    await dlg.getByRole('button', { name: /^全部賣出試算/ }).click();
    const sell = dlg.locator('.mx-sd-sell');
    await expect(sell).toContainText('手續費');
    await expect(sell).toContainText('證交稅');
    await expect(sell).toContainText(`實收淨額NT$${int(tsmc.netProceeds)}`);
    await page.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);

    await menu(page, '全部賣出試算');
    const totals = page.getByRole('dialog', { name: '全部賣出試算' });
    await expect(totals).toContainText(`NT$${int(snap.totals.netProceeds)}`);
    await expect(totals).toContainText(`NT$${int(snap.stocks.reduce((a, r) => a + r.sellFee, 0))}`);
  });

  test('記一筆 › 消費：支出流水讀取失敗 → 分類欄講錯誤、有重試；存不出去時講原因、什麼都不送', async ({ page }) => {
    await startWith(
      page,
      'invest/holdings',
      PHONE,
      { 'GET /api/expenses': (r) => fulfillJson(r, { detail: '暫時性錯誤（測試）' }, 500) },
      HTTP_ERRORS,
    );
    await page.locator('.mx-fab').click();
    const dlg = page.getByRole('dialog', { name: '記一筆' });
    await dlg.getByRole('tab', { name: '收支' }).click();
    await expect(dlg).toContainText('分類讀取失敗：暫時性錯誤（測試）');
    const gets = () => api.requests.filter((r) => r.startsWith('GET /api/expenses')).length;
    const before = gets();
    await dlg.getByRole('button', { name: '重試' }).click();
    await expect.poll(gets).toBeGreaterThan(before);
    await dlg.getByLabel('金額').fill('100');
    await dlg.getByLabel('項目').fill('測試');
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg).toContainText('分類清單讀取失敗');
    await expect(dlg).not.toContainText('請選擇或新增一個分類');
    expect(api.requests.some((r) => r.startsWith('POST /api/expenses'))).toBe(false);
  });

  test('記一筆 › 消費：分類還在讀 → 說「讀取分類中…」，不是一排空的 chips', async ({ page }) => {
    await startWith(page, 'invest/holdings', PHONE, { 'GET /api/expenses': () => new Promise<void>(() => {}) });
    await page.locator('.mx-fab').click();
    const dlg = page.getByRole('dialog', { name: '記一筆' });
    await dlg.getByRole('tab', { name: '收支' }).click();
    await expect(dlg).toContainText('讀取分類中…');
  });

  test('提示在彈出開著時先收著：不蓋在欄位上，點原本的位置不會關掉填到一半的表單', async ({ page }) => {
    await start(page, 'invest/holdings');
    await page.locator('.mx-fab').click();
    let dlg = page.getByRole('dialog', { name: '記一筆' });
    await dlg.getByRole('tab', { name: '收支' }).click();
    await dlg.getByLabel('金額').fill('320');
    await dlg.getByLabel('項目').fill('午餐');
    await dlg.getByRole('button', { name: '儲存' }).click();
    const toast = page.locator('.wb-toast');
    await expect(toast).toBeVisible();
    const box = (await toast.boundingBox())!;

    await page.locator('.mx-fab').click();
    dlg = page.getByRole('dialog', { name: '記一筆' });
    await dlg.waitFor();
    await expect(toast).toHaveCount(0);
    // 切到交易分頁測試表單填寫不被點擊關閉
    await dlg.getByRole('tab', { name: '交易' }).click();
    await dlg.getByRole('combobox', { name: '股票' }).fill('2330');
    await page.keyboard.press('Escape'); // 先收清單
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole('combobox', { name: '股票' })).toHaveValue('2330');
    // 關掉之後提示才出來
    await page.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);
    await expect(toast).toBeVisible();
  });

  test('存檔失敗：錯誤只畫在表單裡，不再疊一個一樣的提示在上面', async ({ page }) => {
    await startWith(
      page,
      'invest/holdings',
      PHONE,
      { 'POST /api/trades': (r) => fulfillJson(r, { detail: '後端拒絕：股數不足' }, 400) },
      HTTP_ERRORS,
    );
    await page.locator('.mx-fab').click();
    const dlg = page.getByRole('dialog', { name: '記一筆' });
    await pickStock(dlg, '2330');
    await dlg.getByLabel('股數', { exact: true }).fill('200');
    await dlg.getByRole('button', { name: '儲存' }).click();
    const err = dlg.getByText('後端拒絕：股數不足');
    await expect(err).toBeVisible();
    expect(await hittable(err)).toBe(true);
    await expect(page.locator('.wb-toast')).toHaveCount(0);
  });

  test('小手機＋鍵盤：股票建議清單放進看得到的那一截，第一個選項點得到', async ({ page }) => {
    await start(page, 'invest/holdings', SMALL);
    await page.locator('.mx-fab').click();
    const dlg = page.getByRole('dialog', { name: '記一筆' });
    await dlg.waitFor();
    const combo = dlg.getByRole('combobox', { name: '股票' });
    await expect(combo).toBeFocused();
    await page.evaluate((kb) => {
      const vv = window.visualViewport!;
      Object.defineProperty(vv, 'height', { configurable: true, get: () => window.innerHeight - kb });
      Object.defineProperty(vv, 'offsetTop', { configurable: true, get: () => 0 });
      vv.dispatchEvent(new Event('resize'));
    }, 260);
    await page.waitForTimeout(300);
    await combo.pressSequentially('2');
    const first = dlg.getByRole('option').first();
    await expect(first).toBeVisible();
    await page.waitForTimeout(100);
    expect(await hittable(first)).toBe(true);
    const code = (await first.locator('.code').textContent())!.trim();
    await first.click();
    await expect(combo).toHaveValue(code);
  });

  test('視窗整個變矮（分割畫面）：正在填的股數不會躲在釘住的操作列底下', async ({ page }) => {
    await start(page, 'invest/holdings', SMALL);
    await page.locator('.mx-fab').click();
    const dlg = page.getByRole('dialog', { name: '記一筆' });
    await pickStock(dlg, '2330');
    const shares = dlg.getByLabel('股數', { exact: true });
    await shares.click();
    await page.setViewportSize({ width: SMALL.width, height: 400 });
    await page.waitForTimeout(400);
    await expect(shares).toBeFocused();
    await expect(shares).toBeInViewport();
    expect(await hittable(shares)).toBe(true);
  });

  // 每一條路各自一個乾淨的頁面：同一頁 goto 好幾次時假時鐘會卡住退場動畫（測試環境的問題）
  const BACK_CASES: [string, string, string, string, string, 'alert' | 'dialog'][] = [
    ['持股 › 刪除', 'invest/holdings', `stock:${tsmc.id}`, '2330 台積電', '刪除', 'alert'],
    ['持股 › 編輯持股', 'invest/holdings', `stock:${tsmc.id}`, '2330 台積電', '編輯持股', 'dialog'],
  ];
  for (const [label, view, key, detail, action, kind] of BACK_CASES) {
    test(`明細裡的「${label}」按取消：回到那張明細，不是連明細一起關掉`, async ({ page }) => {
      await start(page, view);
      await page.locator(`[data-focus-key="${key}"]`).click();
      const sheet = page.getByRole('dialog', { name: detail });
      await sheet.waitFor();
      await sheet.getByRole('button', { name: action, exact: true }).click();
      const second =
        kind === 'alert' ? page.getByRole('alertdialog') : page.getByRole('dialog', { name: '編輯持股' });
      await second.waitFor();
      await second.getByRole('button', { name: '取消' }).click();
      await expect(second).toHaveCount(0);
      await expect(page.getByRole('dialog', { name: detail })).toBeVisible();
    });
  }

  test('明細開著跨過 720px 再回來：關掉之後焦點回到那一列；記一筆回到記一筆的入口（都不是 body）', async ({ page }) => {
    await start(page, 'invest/holdings');
    const key = `[data-focus-key="stock:${tsmc.id}"]`;
    await page.locator(key).click();
    const dlg = page.getByRole('dialog', { name: '2330 台積電' });
    await dlg.waitFor();
    await page.setViewportSize(DESKTOP);
    await page.waitForTimeout(300);
    await page.setViewportSize(PHONE);
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);
    await expect(page.locator(key)).toBeFocused();

    await page.locator('.mx-fab').click();
    const rec = page.getByRole('dialog', { name: '記一筆' });
    await rec.waitFor();
    await page.setViewportSize(DESKTOP);
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    await expect(rec).toHaveCount(0);
    await expect(page.getByRole('button', { name: '記一筆' })).toBeFocused();
  });
});

test.describe('最終檢查：桌機的焦點與版面', () => {
  test('提示不蓋在持股表的 TOTAL 列上（剛更新的就是那一列）', async ({ page }) => {
    await startWith(page, 'invest/holdings', DESKTOP, {
      'POST /api/trades': (r) =>
        fulfillJson(r, {
          ...snap,
          tradeResult: { trade: { symbol: '2330' }, lotClosed: false, stockRemoved: false, lostDividends: 0, cashDelta: 0 },
        }),
    });
    await page.getByRole('button', { name: '記一筆' }).click();
    const dlg = page.getByRole('dialog', { name: '記一筆' });
    await pickStock(dlg, '2330');
    await dlg.getByLabel('股數', { exact: true }).fill('100');
    await dlg.getByRole('button', { name: '儲存' }).click();
    await expect(dlg).toHaveCount(0);
    const toast = page.locator('.wb-toast');
    await expect(toast).toBeVisible();
    const t = (await toast.boundingBox())!;
    const total = (await page.locator('.ht-total').boundingBox())!;
    // 不論表格自然收合或撐滿，Toast 都不得與 TOTAL 列垂直重疊
    const nonOverlapping = t.y + t.height <= total.y || t.y >= total.y + total.height;
    expect(nonOverlapping, JSON.stringify({ toast: t, total })).toBe(true);
  });

  test('內容裡的「全部持股」換頁之後，焦點在新頁的內容區（不是 body）', async ({ page }) => {
    await start(page, 'overview/home', DESKTOP);
    await page.getByRole('button', { name: '全部持股' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('投資');
    await expect(page.getByRole('navigation', { name: '投資分頁' }).locator('[aria-current="page"]')).toHaveText('持股');
    await expect(page.locator('main#main')).toBeFocused();
  });

  test('跳到內容：第一個 Tab 就是它，按下去焦點進內容區；每頁一個 h1、卡片標題是 h2', async ({ page }) => {
    await start(page, 'invest/trades', DESKTOP);
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: '跳到內容' });
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    await page.keyboard.press('Enter');
    await expect(page.locator('main#main')).toBeFocused();
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveCount(1);

    await start(page, 'flow/ledger', DESKTOP);
    await expect(page.getByRole('main').getByRole('heading', { level: 2, name: '流水' })).toBeVisible();
    await start(page, 'overview/home', PHONE);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  });
});
