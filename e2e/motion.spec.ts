/**
 * 動畫的行為（不是外觀）：子分頁切換是短淡入、不縮放、不等舊頁；數字只有「同一個
 * 數字變了」才滾；sheet 退場往下滑；系統「減少動態效果」時位移全部關掉。
 *
 * 取樣在頁面裡用 requestAnimationFrame 逐格讀 computed style —— 比 Playwright 輪詢
 * 精準，也不受測試機快慢影響（只斷言「形狀」，時間門檻放得很寬）。
 */
import { expect, test, type Page } from '@playwright/test';
import { DESIGN_NOW, DESIGN_TIMEZONE, designData } from './fixtures/design-data';
import { collectPageErrors, fulfillJson, mockApi, type MockApi } from './fixtures/mock-api';

test.use({ locale: 'zh-TW', timezoneId: DESIGN_TIMEZONE });

let api: MockApi;
let errors: string[];

test.beforeEach(async ({ page }) => {
  errors = collectPageErrors(page);
  api = await mockApi(page, designData, {
    overrides: {
      // 「立即更新」回來的淨資產多了 12,345 —— 同一個數字變了，要滾過去
      'POST /api/refresh': (route) => {
        const s = designData.snapshot;
        return fulfillJson(route, { ...s, totals: { ...s.totals, netWorth: s.totals.netWorth + 12_345 } });
      },
    },
  });
});

test.afterEach(() => {
  expect(api.unmocked, '有請求沒被 mock 到').toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

/**
 * `realClock`：量「多久淡入完」的測試不能用 Playwright 的假時鐘 —— 它連 motion 排
 * WAAPI 動畫起點用的時間也一起換掉，透明度的動畫會被排到大約一個動畫長度之後才起跑
 * （實測：140ms 的淡入在假時鐘下要 ~280ms 才到 1，真時鐘下 ~140ms）。
 */
async function openView(page: Page, view: string, size: { width: number; height: number }, { realClock = false } = {}) {
  if (!realClock) await page.clock.setFixedTime(DESIGN_NOW);
  await page.setViewportSize(size);
  await page.addInitScript((v) => localStorage.setItem('mywallet.view', v), view);
  await page.goto('/', { waitUntil: 'networkidle' });
  await expect(page.getByText('載入分頁中')).toHaveCount(0);
}

interface Sample {
  t: number;
  present: boolean;
  opacity: number;
  transform: string;
  text: string;
}

/**
 * 從下一次 pointerdown（或 `trigger` 指定的事件，例如拖曳放手的 pointerup）起，逐格記錄
 * `selector`（每格重新查，所以換掉的節點也抓得到）
 */
async function armSampler(page: Page, selector: string, ms: number, freshOnly = false, trigger = 'pointerdown') {
  await page.evaluate(
    ([sel, dur, fresh, type]) => {
      if (fresh) document.querySelectorAll(sel as string).forEach((e) => ((e as HTMLElement).dataset.old = '1'));
      const q = fresh ? `${sel as string}:not([data-old])` : (sel as string);
      const w = window as unknown as { __samples: Sample[] };
      w.__samples = [];
      document.addEventListener(
        type as string,
        () => {
          const t0 = performance.now();
          const loop = (t: number) => {
            const el = document.querySelector(q) as HTMLElement | null;
            const cs = el ? getComputedStyle(el) : null;
            w.__samples.push({
              t: t - t0,
              present: Boolean(el),
              opacity: cs ? Number(cs.opacity) : 0,
              transform: cs?.transform ?? '',
              text: el?.textContent?.trim() ?? '',
            });
            if (t - t0 < (dur as number)) requestAnimationFrame(loop);
          };
          requestAnimationFrame(loop);
        },
        { capture: true, once: true },
      );
    },
    [selector, ms, freshOnly, trigger] as const,
  );
}

const samples = (page: Page) => page.evaluate(() => (window as unknown as { __samples: Sample[] }).__samples);

/** matrix(a, b, c, d, tx, ty) → [scaleX, translateY]；none = [1, 0] */
const parse = (transform: string): [number, number] => {
  const m = transform.match(/^matrix\(([^)]+)\)$/);
  if (!m) return [1, 0];
  const v = m[1]!.split(',').map(Number);
  return [v[0]!, v[5]!];
};

test('子分頁切換：新頁立刻出現、只淡入加最多 4px 位移、不縮放，很快就停', async ({ page }) => {
  await openView(page, 'invest/holdings', DESKTOP, { realClock: true });
  const nav = page.getByRole('navigation', { name: '投資分頁' });
  // 先各點一次，lazy 的分頁 chunk 載好（第一次載入會先顯示「載入分頁中」）
  for (const s of ['交易', '持股']) {
    await nav.getByRole('button', { name: new RegExp(`^${s}`) }).click();
    await expect(page.getByText('載入分頁中')).toHaveCount(0);
  }

  await armSampler(page, '.wb-main > .page-motion', 700, true);
  await nav.getByRole('button', { name: /^交易/ }).click();
  await page.waitForTimeout(800);
  const s = await samples(page);
  const shown = s.filter((x) => x.present);
  expect(shown.length, '新頁有畫出來').toBeGreaterThan(5);
  // 不等舊頁退場：新頁在點下去之後就畫出來（門檻寬：dev server 的 render 比正式版慢）
  expect(shown[0]!.t).toBeLessThan(500);
  for (const x of shown) {
    const [scale, y] = parse(x.transform);
    expect(scale, 'page switch must not scale').toBe(1);
    expect(Math.abs(y)).toBeLessThanOrEqual(4.01);
  }
  // 起點是透明的（真的有淡入），最後停在不透明、無位移
  expect(shown[0]!.opacity).toBeLessThan(1);
  const last = shown[shown.length - 1]!;
  expect(last.opacity).toBe(1);
  expect(parse(last.transform)).toEqual([1, 0]);
  // 設計稿 120–160ms：位移與透明度從新頁第一格到停住（動畫本身 140ms；門檻多留一些給
  // 慢機器的取樣間隔 —— 4 倍 CPU 節流下實測 100–150ms）。
  const trace = JSON.stringify(shown.map((x) => [Math.round(x.t), Math.round(x.opacity * 100) / 100, parse(x.transform)[1]]));
  const still = shown.find((x) => parse(x.transform)[1] === 0)!;
  expect(still.t - shown[0]!.t, trace).toBeLessThan(260);
  const opaque = shown.find((x) => x.opacity === 1)!;
  expect(opaque.t - shown[0]!.t, trace).toBeLessThan(300);
});

// 2026-12 改版拿掉了桌機的第二層清單（側欄總額）；跨群組共用同一個主數字的是手機 hero
test('換群組：手機 hero 主數字直接換成新群組的數字，不從上一個群組的總額滾過去', async ({ page }) => {
  await openView(page, 'overview/home', MOBILE);
  const total = page.locator('.mx-big');
  await expect(total).toHaveText('NT$1,856,643');
  await armSampler(page, '.mx-big', 900);
  await page.getByRole('navigation', { name: '主選單' }).getByRole('button', { name: '持股' }).click();
  await expect(total).toHaveText('NT$1,395,600');
  await page.waitForTimeout(900);
  // 每一格不是舊值就是新值（通常點下去那一格就已經換好了），沒有中間值
  const texts = new Set((await samples(page)).map((x) => x.text));
  expect(texts.has('NT$1,395,600')).toBe(true);
  for (const t of texts) expect(['NT$1,395,600', 'NT$1,856,643']).toContain(t);
});

test('換帳戶：帳戶明細的餘額直接換，不從上一個帳戶的餘額滾過去', async ({ page }) => {
  await openView(page, 'funds/accounts', DESKTOP);
  const big = page.locator('.fd-fig.main dd');
  await expect(big).toHaveText('NT$268,400');
  await armSampler(page, '.fd-fig.main dd', 900);
  await page.getByRole('button', { name: /國泰世華/ }).click();
  await expect(big).toHaveText('NT$142,000');
  await page.waitForTimeout(900);
  const texts = new Set((await samples(page)).map((x) => x.text));
  expect(texts.has('NT$142,000')).toBe(true);
  for (const t of texts) expect(['NT$142,000', 'NT$268,400']).toContain(t);
});

test('同一個數字被更新（立即更新）：淨資產從舊值滾到新值', async ({ page }) => {
  await openView(page, 'overview/home', DESKTOP);
  const big = page.locator('.ov-big');
  await expect(big).toHaveText('NT$1,856,643');
  await armSampler(page, '.ov-big', 1500);
  await page.getByRole('button', { name: '立即更新' }).click();
  await expect(big).toHaveText('NT$1,868,988');
  await page.waitForTimeout(1500);
  const values = (await samples(page)).map((x) => Number(x.text.replace(/[NT$,]/g, '')));
  const between = values.filter((v) => v > 1_856_643 && v < 1_868_988);
  expect(between.length, '中間有經過的值').toBeGreaterThan(0);
  // 單調往上，不會回頭重滾
  for (let i = 1; i < values.length; i++) expect(values[i]!).toBeGreaterThanOrEqual(values[i - 1]!);
});

test('手機 sheet：× 關閉時往下滑出（位移只增不減），很快就拿掉', async ({ page }) => {
  await openView(page, 'invest/holdings', MOBILE);
  await page.getByRole('button', { name: '2330 台積電 明細' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toBeVisible();
  const sheetHeight = await sheet.evaluate((el) => el.getBoundingClientRect().height);
  await page.waitForTimeout(700);
  // 視窗放寬：冷啟動時點下去到開始動可以晚 ~400ms
  await armSampler(page, '.modal.modal--sheet', 2500);
  await page.getByRole('button', { name: '關閉', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  // 滑到底（或節點已經被拿掉）就是退場動畫的終點
  const ended = (x: Sample) => !x.present || parse(x.transform)[1] >= sheetHeight - 1;
  // 等取樣器記到終點那一格（可能落在卸載之後的下一個 rAF），不用固定等
  await expect
    .poll(async () => (await samples(page)).some(ended), { message: 'sheet 在 2.5 秒的取樣視窗內沒滑到底、也沒被拿掉' })
    .toBe(true);
  const s = await samples(page);
  const trace = JSON.stringify(s.map((x) => [Math.round(x.t), x.present ? Math.round(parse(x.transform)[1]) : null]));
  const ys = s.filter((x) => x.present).map((x) => parse(x.transform)[1]);
  expect(ys.length, trace).toBeGreaterThan(1);
  for (let i = 1; i < ys.length; i++) expect(ys[i]!, trace).toBeGreaterThanOrEqual(ys[i - 1]! - 0.5);
  expect(Math.max(...ys), `往下滑了一大段：${trace}`).toBeGreaterThan(100);
  // 量退場動畫本身：從第一格開始往下動，到滑到底（或節點被拿掉，取先到的）。不從點擊起算 ——
  // 點下去到開始動、動完到 React 卸載（實測 30ms–1.5s），這兩段都看機器忙不忙，跟退場用 tween 還是彈簧無關。
  // 設計是 220ms 的 tween（實測 205–225ms）；換成 400ms 無回彈的彈簧實測 ~350ms、
  // 預設的過阻尼彈簧 ~1s，springSoft 會衝過頭再回來（上面的「只增不減」就擋掉）。
  const start = s.find((x) => x.present && parse(x.transform)[1] > 0.5);
  const end = s.find(ended);
  expect(start, `sheet 沒有往下動：${trace}`).toBeDefined();
  expect(end!.t - start!.t, `退場是短 tween，不是 400ms 的彈簧：${trace}`).toBeLessThan(320);
});

test('手機 sheet 拖曳：拖一小段放手會彈回原位；拖過門檻放手就關，而且是從放手的位置往下滑', async ({ page }) => {
  await openView(page, 'invest/holdings', MOBILE);
  await page.getByRole('button', { name: '2330 台積電 明細' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toBeVisible();
  const sheetHeight = await sheet.evaluate((el) => el.getBoundingClientRect().height);
  await page.waitForTimeout(700);
  const grip = (await page.locator('.modal-grip').boundingBox())!;
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  const dragDown = async (px: number, steps: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(x, y + (px * i) / steps);
      await page.waitForTimeout(16);
    }
    // 停一下再放：放手的速度 ≈ 0，只看距離
    await page.waitForTimeout(150);
  };

  // 60px（門檻 90px 以下）：彈回來，不關
  await dragDown(60, 6);
  await armSampler(page, '.modal.modal--sheet', 900, false, 'pointerup');
  await page.mouse.up();
  await page.waitForTimeout(1000);
  const back = (await samples(page)).filter((v) => v.present);
  const trace = JSON.stringify(back.map((v) => [Math.round(v.t), Math.round(parse(v.transform)[1])]));
  expect(parse(back[0]!.transform)[1], trace).toBeGreaterThan(40);
  const settled = back.find((_v, i) => back.slice(i).every((w) => Math.abs(parse(w.transform)[1]) < 0.5));
  // 彈回來約 300ms、不回衝；預設的彈回（過阻尼）要 700ms 以上
  expect(settled?.t ?? Infinity, trace).toBeLessThan(550);
  await expect(sheet).toBeVisible();

  // 160px：關掉。退場從放手的位置接著往下，不先往上彈回去一段
  await dragDown(160, 8);
  await armSampler(page, '.modal.modal--sheet', 900, false, 'pointerup');
  await page.mouse.up();
  await expect(sheet).toHaveCount(0);
  await page.waitForTimeout(900);
  const out = await samples(page);
  const ys = out.filter((v) => v.present).map((v) => parse(v.transform)[1]);
  const trace2 = JSON.stringify(ys.map(Math.round));
  expect(ys[0]!, trace2).toBeGreaterThan(140);
  expect(Math.min(...ys), `往上彈了 ${Math.round(ys[0]! - Math.min(...ys))}px：${trace2}`).toBeGreaterThan(ys[0]! - 20);
  expect(Math.max(...ys), trace2).toBeGreaterThan(400);
  // onExitComplete 還要等 React 卸載節點；用位移到達底部的時間量退場 tween。
  expect(out.find((v) => v.present && parse(v.transform)[1] >= sheetHeight - 1)?.t ?? Infinity, trace2).toBeLessThan(600);
});

test.describe('系統「減少動態效果」', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } });

  test('子分頁切換與對話框都不位移、不縮放（淡入淡出可以留著）', async ({ page }) => {
    await openView(page, 'invest/holdings', DESKTOP);
    const nav = page.getByRole('navigation', { name: '投資分頁' });
    await nav.getByRole('button', { name: /^交易/ }).click();
    await expect(page.getByText('載入分頁中')).toHaveCount(0);

    await armSampler(page, '.wb-main > .page-motion', 500, true);
    await nav.getByRole('button', { name: /^持股/ }).click();
    await page.waitForTimeout(600);
    const pageSamples = (await samples(page)).filter((v) => v.present);
    expect(pageSamples.length).toBeGreaterThan(3);
    // 連掛上去的第一格都不能有位移（MotionConfig 只會讓位移瞬間跳到終點，第一格照 initial 畫）
    for (const x of pageSamples) expect(parse(x.transform)).toEqual([1, 0]);

    await armSampler(page, '.modal', 600);
    await page.getByRole('navigation', { name: '主導覽' }).getByRole('button', { name: '記一筆' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.waitForTimeout(700);
    const modalSamples = (await samples(page)).filter((v) => v.present);
    expect(modalSamples.length).toBeGreaterThan(3);
    for (const x of modalSamples) expect(parse(x.transform)).toEqual([1, 0]);
    // 淡入還在（不是整個關掉）：第一格是透明的
    expect(modalSamples[0]!.opacity).toBeLessThan(1);
  });
});
