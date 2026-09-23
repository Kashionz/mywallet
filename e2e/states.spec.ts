/**
 * 跨軌道的一致性與「資料還沒有／讀取失敗」的狀態（階段 3 審查修正）。
 *
 * - null ≠ 0：任何一本帳還在讀或讀失敗，合計顯示「—」，不顯示少算一本的數字，
 *   也不說「沒有紀錄」；讀取失敗要講出來。
 * - 同一個數字在不同畫面寫法一樣（偏離 pp、比重、ETF 價位、提醒日期、月份）。
 * - 寫入失敗有回饋、關掉對話框焦點回到原本的鈕、唯讀時沒有多餘的東西。
 * - ARIA 表格結構（role=table 底下只有列、每列格數跟表頭一樣）。
 *
 * 餵設計稿資料集，時間固定在 2026-09-22 台北。
 */
import { expect, test, type Page, type Request, type Route } from '@playwright/test';
import { dueStatus, sliceHistory } from './fixtures/backend-logic';
import { DESIGN_IDS, DESIGN_NOW, DESIGN_TIMEZONE, designData } from './fixtures/design-data';
import { collectPageErrors, fulfillJson, mockApi, type ApiData, type MockApi, type RouteHandler } from './fixtures/mock-api';

test.use({
  locale: 'zh-TW',
  timezoneId: DESIGN_TIMEZONE,
  contextOptions: { reducedMotion: 'reduce' },
});

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

let api: MockApi;
let errors: string[];

// 刻意回 500 的請求，瀏覽器會在 console 記一行「Failed to load resource」—— 那是預期的
const EXPECTED_HTTP_ERRORS = [/Failed to load resource/, /status of 500/];

interface StartOptions {
  data?: ApiData;
  overrides?: Record<string, RouteHandler>;
  now?: string;
  init?: Record<string, string>;
  /** 有請求刻意不回應時等不到 networkidle，改等畫面出來 */
  pending?: boolean;
}

async function start(page: Page, view: string, size: { width: number; height: number }, opts: StartOptions = {}) {
  errors = collectPageErrors(page, EXPECTED_HTTP_ERRORS);
  api = await mockApi(page, opts.data ?? designData, { overrides: opts.overrides });
  await page.clock.setFixedTime(opts.now ?? DESIGN_NOW);
  await page.setViewportSize(size);
  await page.addInitScript(
    ([v, extra]) => {
      localStorage.setItem('mywallet.view', v as string);
      for (const [k, val] of Object.entries(extra as Record<string, string>)) localStorage.setItem(k, val);
    },
    [view, opts.init ?? {}] as const,
  );
  if (opts.pending) {
    await page.goto('/', { waitUntil: 'load' });
    await expect(page.locator('.wb-main, .m-content').first()).toBeVisible();
  } else {
    await page.goto('/', { waitUntil: 'networkidle' });
  }
}

test.afterEach(() => {
  expect(api.unmocked, '有請求沒被 mock 到').toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

const fail = (detail = '暫時性錯誤（測試）'): RouteHandler => (route) => fulfillJson(route, { detail }, 500);
/** 永遠不回應（讀取中） */
const hang: RouteHandler = () => new Promise<void>(() => {});
/** 晚一點才回預設資料 */
const later =
  (ms: number, body: (req: Request) => unknown): RouteHandler =>
  async (route: Route, req: Request) => {
    await new Promise((r) => setTimeout(r, ms));
    await fulfillJson(route, body(req));
  };

const ACCOUNT_BOOKS = ['GET /api/trades', 'GET /api/dividends', 'GET /api/liabilities', 'GET /api/fx-transfers'];
const FLOW_BOOKS = ['GET /api/expenses', 'GET /api/incomes', 'GET /api/recurring-expenses', 'GET /api/liabilities'];
const all = (keys: string[], handler: RouteHandler) => Object.fromEntries(keys.map((k) => [k, handler]));

/* ================================================================
 * 資金 › 帳戶：四本帳任一本沒有資料 → 「—」，不是 0 或少算一本的數字
 * ================================================================ */

test.describe('資金 › 帳戶：帳沒讀到不能當成 0', () => {
  test('桌機：四本都失敗 → 本月變動、筆數、支出合計「—」，不說「沒有紀錄」，錯誤標出帳名', async ({ page }) => {
    await start(page, 'funds/accounts', DESKTOP, { overrides: all(ACCOUNT_BOOKS, fail()) });
    const hero = page.locator('.wb-hero');
    await expect(hero.locator('.wb-kpi').filter({ hasText: '本月變動' })).toContainText('—');
    await expect(page.getByRole('group', { name: '月份' })).toContainText('9 月 · — 筆');
    await expect(page.locator('.af .wb-card-foot .v')).toHaveText('—');
    await expect(page.locator('.af .wb-inline-notice.err')).toHaveText(
      '交易紀錄、股息紀錄、還款紀錄、換匯紀錄讀取失敗：暫時性錯誤（測試）',
    );
    await expect(page.locator('.af-body')).toContainText('讀取失敗');
    await expect(page.locator('.af-body')).not.toContainText('沒有連動這個帳戶的紀錄');
  });

  test('桌機：只有交易紀錄失敗 → 永豐證券不能顯示 +50,000（其實是 −117,216）', async ({ page }) => {
    await start(page, 'funds/accounts', DESKTOP, { overrides: { 'GET /api/trades': fail() } });
    await page.getByRole('button', { name: /永豐證券/ }).click();
    await expect(page.locator('.wb-hero .wb-kpi').filter({ hasText: '本月變動' })).toContainText('—');
    await expect(page.locator('.wb-hero')).not.toContainText('+50,000');
    await expect(page.locator('.af .wb-card-foot .v')).toHaveText('—');
  });

  test('手機：四本都失敗 → 每張卡的本月變動「—」，流水卡講出錯誤', async ({ page }) => {
    await start(page, 'funds/accounts', MOBILE, { overrides: all(ACCOUNT_BOOKS, fail()) });
    const deltas = await page.locator('.m-acct .amt .c').allInnerTexts();
    expect(deltas).toEqual(['—', '—', '—', '—']);
    await expect(page.locator('.mf .wb-inline-notice.err')).toBeVisible();
    await expect(page.locator('.mf')).not.toContainText('沒有連動');
    await expect(page.locator('.mf .m-card-title')).toContainText('9 月 · — 筆');
  });

  test('手機：只有換匯失敗 → 台新不能安靜地顯示 −6,500（其實是 −56,500）', async ({ page }) => {
    await start(page, 'funds/accounts', MOBILE, { overrides: { 'GET /api/fx-transfers': fail() } });
    await expect(page.locator('.m-acct').first().locator('.amt .c')).toHaveText('—');
    await expect(page.locator('.mf .wb-inline-notice.err')).toContainText('換匯紀錄讀取失敗');
  });

  test('手機：流水只列本月（跟卡片的本月變動同一個範圍），標題寫月份與筆數', async ({ page }) => {
    await start(page, 'funds/accounts', MOBILE);
    await expect(page.locator('.mf .m-card-title')).toContainText('9 月 · 3 筆');
    await expect(page.locator('.mf .mf-row .d')).toHaveText(['09/10', '09/05', '09/03']);
    await expect(page.locator('.m-acct').first().locator('.amt .c')).toHaveText('−56,500');
  });

  test('手機：很長的帳戶名稱一行截斷；「調整餘額」不會斷成兩行', async ({ page }) => {
    const data = structuredClone(designData);
    data.snapshot.cash[0]!.institution = '台新國際商業銀行 Richart 數位帳戶（薪轉）';
    await start(page, 'funds/accounts', MOBILE, { data });
    const name = page.locator('.m-acct .n').first();
    const short = page.locator('.m-acct .n').nth(1);
    expect((await name.boundingBox())!.height).toBe((await short.boundingBox())!.height);
    expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    // 「調整餘額」不能被長名稱擠成兩行。量的是**文字排了幾行**，不是鈕的高度
    // —— 階段 5 之後它的點擊區固定 40px（觸控目標），高度不再能代表行數。
    const link = page.locator('.mf .m-card-title .m-link');
    const lines = await link.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length;
    });
    expect(lines).toBe(1);
    // 標題列本身也還是一行（兩行的話整列會被撐成 70 幾 px）
    expect((await page.locator('.mf .m-card-title').boundingBox())!.height).toBeLessThanOrEqual(52);
  });

  test('桌機：月份往前翻到這個帳戶最早有紀錄的月就停；跨年的月份帶年份', async ({ page }) => {
    const data = structuredClone(designData);
    // 台新在去年 12 月有一筆學貸還款
    data.repayments!.repayments.push({
      ...data.repayments!.repayments.find((r) => r.liabilityId === DESIGN_IDS.loan)!,
      id: 'rep-2025-12',
      date: '2025-12-10',
    });
    await start(page, 'funds/accounts', DESKTOP, { data });
    const prev = page.getByRole('button', { name: '上個月' });
    const group = page.getByRole('group', { name: '月份' });
    for (let i = 0; i < 30 && (await prev.isEnabled()); i += 1) await prev.click();
    await expect(prev).toBeDisabled();
    await expect(group).toContainText('2025 年 12 月 · 1 筆');
    await expect(page.locator('.af .wb-card-foot .k')).toHaveText('2025 年 12 月支出合計');
  });
});

/* ================================================================
 * 總覽
 * ================================================================ */

test.describe('總覽', () => {
  test('現金流：收支帳讀取失敗 → 分類佔比說讀取失敗，不是一直「讀取收支中…」', async ({ page }) => {
    await start(page, 'overview/cashflow', DESKTOP, { overrides: all(FLOW_BOOKS, fail()) });
    const cats = page.getByRole('region', { name: '分類佔比' });
    await expect(cats).toContainText('讀取失敗');
    await expect(cats).not.toContainText('讀取收支中');
    await expect(cats).not.toContainText('讀取中');
  });

  test('即將發生：待領股利帶發放日（跟投資 › 股息同一份備註），依日期排', async ({ page }) => {
    await start(page, 'overview/all', DESKTOP);
    const aside = page.getByRole('region', { name: '即將發生' });
    await expect(aside.locator('.wb-aside-item .sub')).toHaveText([
      '10/05 · 13 天後',
      '09/25 · 3 天後',
      '10/12 · 20 天後',
      '10/05 · 固定收入',
    ]);
  });

  test('即將發生：待領股息與固定收入讀取失敗 → 佔位列說「讀取失敗」，不是只剩信用卡', async ({ page }) => {
    await start(page, 'overview/all', DESKTOP, {
      overrides: { 'GET /api/dividend-rewards': fail(), 'GET /api/incomes': fail() },
    });
    const aside = page.getByRole('region', { name: '即將發生' });
    await expect(aside.locator('.wb-aside-item .name')).toHaveText(['信用卡', '待領股息', '固定收入']);
    await expect(aside.locator('.wb-aside-item .sub').nth(1)).toHaveText('讀取失敗');
    await expect(aside.locator('.wb-aside-item .amt').nth(1)).toHaveText('—');
  });

  test('即將發生：還在讀 → 「讀取中…」；什麼都沒有 → 「近期沒有待辦」', async ({ page }) => {
    await start(page, 'overview/all', DESKTOP, {
      overrides: { 'GET /api/dividend-rewards': hang, 'GET /api/incomes': hang },
      pending: true,
    });
    const aside = page.getByRole('region', { name: '即將發生' });
    await expect(aside.locator('.wb-aside-item').filter({ hasText: '待領股息' })).toContainText('讀取中…');

    const data = structuredClone(designData);
    data.dividendRewards = { rewards: [], summary: { count: 0, totalAmount: 0 } };
    data.incomes = { ...data.incomes!, rules: [], occurrences: [], due: [] };
    for (const l of data.snapshot.liabilities) l.dueDay = 0;
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await start(page, 'overview/all', DESKTOP, { data });
    await expect(page.getByRole('region', { name: '即將發生' })).toContainText('近期沒有待辦');
  });

  test('手機 hero：90 天還沒回來 → 那一格寫「—」；回來之後 hero 高度不變', async ({ page }) => {
    const points = designData.history.points;
    await start(page, 'overview/today', MOBILE, {
      overrides: {
        'GET /api/history': later(1_500, (req) =>
          sliceHistory(points, Number(new URL(req.url()).searchParams.get('days') ?? 0)),
        ),
      },
      pending: true,
    });
    const hero = page.locator('.m-hero');
    await expect(hero.locator('.m-kpi .s')).toHaveText([/^今日/, '90 天']);
    await expect(hero.locator('.m-kpi .v').nth(1)).toHaveText('—');
    const before = (await hero.boundingBox())!.height;
    await expect(hero.locator('.m-kpi .s').nth(1)).toHaveText('90 天 +8.45%');
    expect((await hero.boundingBox())!.height).toBe(before);
  });

  test('走勢選 1Y 之後切子分頁：hero 不閃回 90 天、365 天只抓一次', async ({ page }) => {
    const points = designData.history.points;
    await start(page, 'overview/all', DESKTOP, {
      overrides: {
        'GET /api/history': later(1_200, (req) =>
          sliceHistory(points, Number(new URL(req.url()).searchParams.get('days') ?? 0)),
        ),
      },
    });
    const range = page.locator('.ov-hkpi[data-kpi="range"]');
    await expect(range).toContainText('90 天');
    await page.getByRole('group', { name: '走勢區間' }).getByRole('button', { name: '1Y' }).click();
    await expect(range).toContainText('1 年');

    await page.locator('.wb-sub', { hasText: '目標偏離' }).click();
    await expect(page.locator('.tg-card')).toBeVisible();
    await expect(range).toContainText('1 年', { timeout: 300 });
    await page.locator('.wb-sub', { hasText: '淨值走勢' }).click();
    await expect(range).toContainText('1 年', { timeout: 300 });
    await expect(page.getByRole('group', { name: '走勢區間' }).getByRole('button', { name: '1Y' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.waitForTimeout(1_500);
    expect(api.requests.filter((r) => r.startsWith('GET /api/history?days=365'))).toHaveLength(1);
  });
});

/* ================================================================
 * 收支
 * ================================================================ */

test.describe('收支', () => {
  test('流水還在讀：表尾是「—」不是「顯示 0 / — 筆」（桌機與手機）', async ({ page }) => {
    await start(page, 'flow/ledger', DESKTOP, { overrides: all(FLOW_BOOKS, hang), pending: true });
    await expect(page.locator('.fl-ledger .wb-card-foot .k')).toHaveText('—');
    await page.setViewportSize(MOBILE);
    await expect(page.locator('.fl-m-foot .k')).toHaveText('—');
  });

  test('手機 hero：帳還在讀 → 收入／支出兩格照樣在（「—」）', async ({ page }) => {
    await start(page, 'flow/ledger', MOBILE, { overrides: all(FLOW_BOOKS, hang), pending: true });
    await expect(page.locator('.m-hero .m-kpi .s')).toHaveText(['收入', '支出']);
    await expect(page.locator('.m-hero .m-kpi .v')).toHaveText(['—', '—']);
  });

  test('手機 hero 跟著流水翻到的月份；分類也是；翻回來回到 9 月；桌機同一個月同一個數', async ({ page }) => {
    await start(page, 'flow/ledger', MOBILE);
    const eyebrow = page.locator('.m-hero .m-eyebrow');
    await expect(eyebrow).toHaveText('收支 · 2026 年 9 月');
    await expect(page.locator('.m-hero .m-big')).toHaveText('+20,220');
    await page.getByRole('button', { name: '上個月' }).click();
    await expect(eyebrow).toHaveText('收支 · 2026 年 8 月');
    const aug = await page.locator('.m-hero .m-big').innerText();
    expect(aug).not.toBe('+20,220');

    await page.locator('.m-seg').getByRole('button', { name: '分類' }).click();
    await expect(eyebrow).toHaveText('收支 · 2026 年 8 月');
    await expect(page.getByText('分類佔比 · 8 月')).toBeVisible();

    // 同一個月，桌機的 hero 講的是同一個數字
    await page.setViewportSize(DESKTOP);
    await page.locator('.wb-sub', { hasText: '流水' }).click();
    await expect(page.locator('.wb-eyebrow')).toContainText('2026 年 8 月');
    await expect(page.locator('.wb-big')).toHaveText(aug);

    await page.setViewportSize(MOBILE);
    await page.locator('.m-seg').getByRole('button', { name: '流水' }).click();
    await page.getByRole('button', { name: '下個月' }).click();
    await expect(eyebrow).toHaveText('收支 · 2026 年 9 月');
    await expect(page.locator('.m-hero .m-big')).toHaveText('+20,220');
  });

  test('手機「今天」的本月淨流入：之前翻到 8 月也回到本月', async ({ page }) => {
    await start(page, 'flow/ledger', MOBILE);
    await page.getByRole('button', { name: '上個月' }).click();
    await expect(page.getByRole('group', { name: '月份' })).toContainText('8 月');
    await page.getByRole('button', { name: '總覽' }).click();
    await page.locator('.ov-trow', { hasText: '本月淨流入' }).click();
    await expect(page.getByRole('group', { name: '月份' })).toContainText('9 月');
    await expect(page.locator('.m-hero .m-eyebrow')).toHaveText('收支 · 2026 年 9 月');
  });

  test('讀失敗過一次的帳：按「立即更新」就重抓，不用離開群組', async ({ page }) => {
    let calls = 0;
    await start(page, 'flow/ledger', DESKTOP, {
      overrides: {
        'GET /api/incomes': async (route) => {
          calls += 1;
          if (calls === 1) await fulfillJson(route, { detail: '暫時性錯誤（測試）' }, 500);
          else await fulfillJson(route, designData.incomes);
        },
      },
    });
    await expect(page.locator('.wb-main')).toContainText('暫時性錯誤');
    await page.getByRole('button', { name: '立即更新' }).click();
    await expect(page.locator('.wb-main')).not.toContainText('暫時性錯誤');
    expect(calls).toBe(2);
    await expect(page.locator('.wb-big')).toHaveText('+20,220');
  });

  test('手機列高固定，不跟表格密度；桌機表格跟', async ({ page }) => {
    const heights: Record<string, number[]> = { flow: [], recurring: [], lia: [], desk: [] };
    for (const density of ['compact', 'standard', 'comfortable']) {
      const init = { 'mywallet.density': density };
      await start(page, 'flow/ledger', MOBILE, { init });
      heights.flow!.push((await page.locator('.fl-m-row').first().boundingBox())!.height);
      await page.locator('.m-seg').getByRole('button', { name: '固定' }).click();
      heights.recurring!.push((await page.locator('.fl-m-rrow').first().boundingBox())!.height);
      await page.getByRole('button', { name: '資金' }).click();
      await page.locator('.m-seg').getByRole('button', { name: '負債' }).click();
      heights.lia!.push((await page.locator('.lb-mrow').first().boundingBox())!.height);
      await page.setViewportSize(DESKTOP);
      await page.getByRole('button', { name: '收支' }).click();
      heights.desk!.push((await page.locator('.fl-row').first().boundingBox())!.height);
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
    for (const k of ['flow', 'recurring', 'lia'] as const) expect(new Set(heights[k]).size, k).toBe(1);
    expect(heights.desk![0]!).toBeLessThan(heights.desk![2]!);
  });
});

/* ================================================================
 * 投資
 * ================================================================ */

test.describe('投資', () => {
  test('交易紀錄：0050 的成交價跟持股表的現價一樣兩位小數（ETF）', async ({ page }) => {
    await start(page, 'invest/trades', DESKTOP);
    await expect(page.locator('.iv-tt-row', { hasText: '0050' }).locator('.p')).toHaveText('188.00');
    await expect(page.locator('.iv-tt-row', { hasText: '2603' }).locator('.p')).toHaveText('198.0');
  });

  test('側欄筆數跟頁面同一群：去年的紀錄不算今年；股息那本讀不到就不數', async ({ page }) => {
    const data = structuredClone(designData);
    for (const t of data.trades!.trades) t.date = `2025${t.date.slice(4)}`;
    for (const d of data.dividends!.dividends) d.date = `2025${d.date.slice(4)}`;
    await start(page, 'invest/trades', DESKTOP, { data });
    await expect(page.locator('.wb-list-meta')).toHaveText('7 檔 · 0 筆');
    await expect(page.locator('.wb-sub', { hasText: '交易紀錄' }).locator('.count')).toHaveCount(0);
    // 今年入帳 0 ＋ 待領 2
    await expect(page.locator('.wb-sub', { hasText: '股息' }).locator('.count')).toHaveText('2');
  });

  test('股息那本讀取失敗：側欄不拿待領的 2 筆冒充', async ({ page }) => {
    await start(page, 'invest/holdings', DESKTOP, { overrides: { 'GET /api/dividends': fail() } });
    await expect(page.locator('.wb-sub', { hasText: '交易紀錄' }).locator('.count')).toHaveText('7');
    await expect(page.locator('.wb-sub', { hasText: '股息' }).locator('.count')).toHaveCount(0);
  });

  test('手機再平衡建議：很長的名稱截斷，不壓到「賣出」徽章', async ({ page }) => {
    const data = structuredClone(designData);
    for (const h of data.snapshot.rebalance.holdings ?? []) h.name = '超長名稱測試用股票名稱一二三四五六七八';
    await start(page, 'invest/targets', MOBILE, { data });
    const row = page.locator('.rb-row.sm').first();
    const name = (await row.locator('.name').boundingBox())!;
    const badge = (await row.locator('.wb-badge').boundingBox())!;
    expect(name.x + name.width).toBeLessThanOrEqual(badge.x + 0.5);
    expect(await row.locator('.name').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  });

  test('偏離 3.65：投資 hero、目標條、總覽 KPI 都寫 +3.7pp；兩條比重加起來 100%', async ({ page }) => {
    const data = structuredClone(designData);
    for (const r of data.snapshot.rebalance.rows) {
      r.driftPct = r.key === 'stock' ? 3.65 : -3.65;
      r.currentPct = r.key === 'stock' ? 73.65 : 26.35;
    }
    await start(page, 'invest/targets', DESKTOP, { data });
    await expect(page.locator('.wb-big')).toHaveText('+3.7pp');
    await expect(page.locator('.tg-row .g').first()).toContainText('超配 +3.7pp');
    await expect(page.locator('.tg-hint b').first()).toHaveText('3.7pp');
    const pcts = await page.locator('.tg-row .p').evaluateAll((els) => els.map((e) => e.firstChild!.textContent!.trim()));
    expect(pcts.map((p) => Number(p.replace('%', ''))).reduce((a, b) => a + b, 0)).toBeCloseTo(100, 6);

    await page.getByRole('button', { name: '總覽' }).click();
    await page.locator('.wb-sub', { hasText: '目標偏離' }).click();
    await expect(page.locator('.ov-kpi[data-kpi="drift"] dd')).toHaveText('+3.7pp');
    await expect(page.locator('.tg-row .g').first()).toContainText('超配 +3.7pp');
    // 總覽 hero 的結構條與目標條的比重是同一套
    const barLabel = await page.locator('.ov-struct').getAttribute('aria-label');
    expect(barLabel).toContain(`台股 ${pcts[0]}`);
    expect(barLabel).toContain(`現金 ${pcts[1]}`);
  });
});

/* ================================================================
 * 負債：提前繳的那一期
 * ================================================================ */

test.describe('負債：提前繳', () => {
  test('10/07 已繳了 10/10 那期：10/08 不提醒、不預填第二次', async ({ page }) => {
    const data = structuredClone(designData);
    const loan = data.snapshot.liabilities.find((l) => l.id === DESIGN_IDS.loan)!;
    const early = {
      ...data.repayments!.repayments.find((r) => r.liabilityId === DESIGN_IDS.loan)!,
      id: 'rep-early',
      date: '2026-10-07',
    };
    data.repayments!.repayments.unshift(early);
    loan.balance = 9_016;
    loan.due = dueStatus(loan, data.repayments!.repayments, '2026-10-08');
    expect(loan.due).toMatchObject({ dueDate: '2026-09-10', pending: false, lastRepaidDate: '2026-10-07' });

    await start(page, 'funds/liabilities', DESKTOP, { data, now: '2026-10-08T12:00:00+08:00' });
    const row = page.locator('.lb-row', { hasText: '學貸' });
    await expect(row.locator('.due')).toHaveText('每月 10 日');
    await expect(row.locator('.due')).toHaveAttribute('title', '下一期 2026-11-10');
    await expect(page.getByRole('region', { name: '即將發生' })).toHaveCount(0);

    await page.getByRole('button', { name: '總覽' }).click();
    await expect(page.getByRole('region', { name: '即將發生' })).not.toContainText('學貸');
  });
});

/* ================================================================
 * 寫入失敗、焦點、唯讀、刪除鈕顏色
 * ================================================================ */

test.describe('對話框與鈕', () => {
  test('刪除失敗：確認框留著、講出後端的錯誤，沒有未處理的例外', async ({ page }) => {
    await start(page, 'invest/trades', DESKTOP, {
      overrides: { 'DELETE /api/trades/:id': fail('後端爆了（測試）') },
    });
    const row = page.locator('.iv-tt-row').first();
    await row.hover();
    await row.getByRole('button', { name: /刪除 .* 這筆紀錄/ }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: '確定刪除' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('後端爆了（測試）');
    await expect(dialog.getByRole('button', { name: '確定刪除' })).toBeEnabled();
  });

  test('收支刪除失敗也一樣', async ({ page }) => {
    await start(page, 'flow/ledger', DESKTOP, {
      overrides: { 'DELETE /api/expenses/:id': fail('不能刪（測試）') },
    });
    const row = page.locator('.fl-row').filter({ has: page.getByRole('button', { name: /^刪除 / }) }).first();
    await row.hover();
    await row.getByRole('button', { name: /^刪除 / }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: '確定刪除' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('不能刪（測試）');
  });

  test('鍵盤：Esc 關掉對話框後焦點回到打開它的鈕', async ({ page }) => {
    await start(page, 'invest/holdings', DESKTOP);
    const add = page.getByRole('button', { name: '新增交易' });
    await add.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(add).toBeFocused();

    await page.getByRole('button', { name: '交易紀錄' }).first().click();
    const del = page.locator('.iv-tt-row').first().getByRole('button', { name: /刪除 .* 這筆紀錄/ });
    await del.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(del).toBeFocused();
  });

  test('鍵盤：⋯ 選單裡開的對話框，關掉後回到 ⋯ 鈕', async ({ page }) => {
    await start(page, 'invest/holdings', DESKTOP);
    const more = page.locator('.wb-hero').getByRole('button', { name: '更多動作' });
    await more.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: '新增持股' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(more).toBeFocused();
  });

  test('唯讀：窄軌沒有「＋」也沒有多一條分隔線', async ({ page }) => {
    const data = structuredClone(designData);
    data.snapshot.capabilities = { ...data.snapshot.capabilities!, edit: false };
    await start(page, 'overview/all', DESKTOP, { data });
    await expect(page.locator('.rail-btn.record')).toHaveCount(0);
    await expect(page.locator('.rail-sep')).toHaveCount(0);
  });

  test('可以改資料時：一顆「＋」、一條分隔線', async ({ page }) => {
    await start(page, 'overview/all', DESKTOP);
    await expect(page.locator('.rail-btn.record')).toHaveCount(1);
    await expect(page.locator('.rail-sep')).toHaveCount(1);
  });

  test('綠漲紅跌時，每一頁的刪除鈕都是 --danger（不是灰色，也不跟著 --up 變綠）', async ({ page }) => {
    const views = ['flow/ledger', 'invest/trades', 'invest/dividends', 'funds/liabilities', 'funds/accounts'];
    for (const view of views) {
      await start(page, view, DESKTOP, { init: { 'mywallet.trendPalette': 'green-up' } });
      const danger = await page.evaluate(() => {
        const probe = document.createElement('span');
        probe.style.color = 'var(--danger)';
        document.body.append(probe);
        const c = getComputedStyle(probe).color;
        probe.remove();
        return c;
      });
      const colors = await page
        .locator('.row-tools .btn.danger')
        .evaluateAll((els) => els.map((e) => getComputedStyle(e).color));
      expect(colors.length, view).toBeGreaterThan(0);
      expect(new Set(colors), view).toEqual(new Set([danger]));
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });
});

/* ================================================================
 * ARIA 表格結構
 * ================================================================ */

/** 每張 role=table：底下只有列（或 caption）、每列底下只有格、第一列資料的格數跟表頭一樣 */
async function tableProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const shown = (el: Element) => !el.closest('[aria-hidden="true"]');
    const role = (el: Element) => el.getAttribute('role') ?? el.tagName.toLowerCase();
    for (const table of document.querySelectorAll('[role="table"]')) {
      const name = table.getAttribute('aria-label') ?? table.className;
      for (const child of table.children) {
        if (shown(child) && !['row', 'rowgroup', 'caption'].includes(role(child))) out.push(`${name}: table > ${role(child)}`);
      }
      for (const group of table.querySelectorAll('[role="rowgroup"]')) {
        for (const child of group.children) {
          if (shown(child) && role(child) !== 'row') out.push(`${name}: rowgroup > ${role(child)}.${child.className}`);
        }
      }
      const rows = [...table.querySelectorAll('[role="row"]')];
      for (const row of rows) {
        for (const child of row.children) {
          if (shown(child) && !['cell', 'columnheader'].includes(role(child))) out.push(`${name}: row > ${role(child)}.${child.className}`);
        }
      }
      const head = rows.find((r) => r.querySelector(':scope > [role="columnheader"]'));
      const data = rows.find((r) => !r.querySelector(':scope > [role="columnheader"]') && r.querySelectorAll(':scope > [role="cell"]').length > 1);
      if (head && data) {
        const h = head.querySelectorAll(':scope > [role="columnheader"]').length;
        const d = data.querySelectorAll(':scope > [role="cell"]').length;
        if (h !== d) out.push(`${name}: ${h} columnheaders vs ${d} cells`);
      }
    }
    return out;
  });
}

test.describe('ARIA 表格結構', () => {
  for (const edit of [true, false]) {
    test(`${edit ? '可以改' : '唯讀'}：交易紀錄、股息、流水、固定收支、負債、持股`, async ({ page }) => {
      const data = structuredClone(designData);
      data.snapshot.capabilities = { ...data.snapshot.capabilities!, edit };
      for (const view of ['invest/trades', 'invest/dividends', 'flow/ledger', 'flow/recurring', 'funds/liabilities', 'invest/holdings']) {
        await start(page, view, DESKTOP, { data });
        await expect(page.locator('[role="table"]').first()).toBeVisible();
        expect(await tableProblems(page), view).toEqual([]);
        await page.unrouteAll({ behavior: 'ignoreErrors' });
      }
    });
  }

  test('讀取中與沒有資料的那一行也是一列一格', async ({ page }) => {
    await start(page, 'invest/trades', DESKTOP, { overrides: { 'GET /api/trades': hang }, pending: true });
    await expect(page.getByRole('table', { name: '交易紀錄' }).getByRole('cell', { name: '讀取中…' })).toBeVisible();
    expect(await tableProblems(page)).toEqual([]);
  });
});

test.describe('瀏覽器版：還沒登入／session 過期', () => {
  // App 裡有個 hook 曾經放在 `if (needLogin) return <LoginScreen />` 後面：snapshot 回 401
  // 的那一次重畫少跑一個 hook，React 丟「Rendered fewer hooks than expected」，整個畫面
  // 變成錯誤邊界，登入畫面永遠出不來。
  for (const [name, size] of [['桌機', DESKTOP], ['手機', MOBILE]] as const) {
    test(`${name}：snapshot 回 401 → 登入畫面，不是錯誤邊界`, async ({ page }) => {
      await start(page, 'overview/all', size, {
        overrides: { 'GET /api/snapshot': (route) => fulfillJson(route, { detail: '尚未登入' }, 401) },
      });
      await expect(page.getByRole('heading', { name: 'MyWallet' })).toBeVisible();
      await expect(page.getByText('用 Google 帳號登入以查看資產配置。')).toBeVisible();
      await expect(page.getByText('畫面出錯了')).toHaveCount(0);
    });
  }
});
