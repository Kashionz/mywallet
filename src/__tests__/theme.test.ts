import { afterEach, describe, expect, it } from 'vitest';
import tokensCss from '../styles/01-tokens.css?raw';
import baseCss from '../styles/02-base.css?raw';
import { THEMES, TREND_PALETTES, applyAppearance, applyTheme, applyTrendPalette, loadAppearance, saveAppearance } from '../theme';

const css = `${tokensCss}\n${baseCss}`;

/**
 * 2026-12 改版（PRODUCT.md、.impeccable/surfaces/src-app-tsx.md）定下的色值。
 * 使用者解除了舊設計稿「色值不改」的規則，這裡改釘新定稿：之後誰為了對比、撞色
 * 之類的理由想調色，會先在這裡被擋下來，變成一個要跟使用者確認的決定。
 */

/** 淡色系（2026-12 第二版，參考 Copilot Money）。每套：[主色, hover, 次色, 深色模式主色, 畫布, 側欄] */
const SPEC_THEMES: Record<string, [string, string, string, string, string, string]> = {
  indigo: ['#3b6ee6', '#3061d6', '#6f95f5', '#8fb0ff', '#f6f8fd', '#eef2fb'],
  violet: ['#7353e8', '#6443d9', '#9b84f5', '#b9a3ff', '#f8f6fd', '#f1eefb'],
  teal: ['#0e7f76', '#0b6e66', '#3fb3a6', '#5fd4c4', '#f4faf9', '#eaf5f3'],
  amber: ['#b75b17', '#a14e12', '#e08a4a', '#ffb27a', '#fdf8f4', '#f9efe6'],
  rose: ['#cc3d77', '#b7326a', '#e77aa6', '#ff9ec4', '#fdf7f9', '#faeef3'],
  slate: ['#4f5b73', '#414b61', '#7d879c', '#c3cbd9', '#f7f8fa', '#eff1f4'],
};

/** 主題覆寫主色、圖表色與淺色模式的畫布／側欄色調；文字、髮絲線、深色底全站固定 */
const THEME_KEYS = [
  '--accent',
  '--accent-hover',
  '--accent-2',
  '--canvas',
  '--side',
  '--side-active',
  ...Array.from({ length: 8 }, (_, i) => `--chart-${i + 1}`),
].sort();

/** styles :root 的宣告值 */
const rootVar = (name: string): string => {
  const start = css.indexOf(':root {');
  const root = css.slice(start, css.indexOf('\n}', start));
  const m = root.match(new RegExp(`\\n\\s*${name}:\\s*([^;]+);`));
  if (!m) throw new Error(`:root 找不到 ${name}`);
  return m[1]!.trim();
};

afterEach(() => {
  document.documentElement.removeAttribute('style');
});

describe('主題色系照 2026-12 定稿', () => {
  it('六套，順序與 id 不變（存過的偏好要對得回來）', () => {
    expect(THEMES.map((t) => t.id)).toEqual(Object.keys(SPEC_THEMES));
  });

  it.each(THEMES.map((t) => [t.id, t] as const))('%s：主色／hover／次色／深色主色／畫布／側欄與色票', (id, t) => {
    const [ac, hover, ac2, darkAc, canvas, side] = SPEC_THEMES[id]!;
    expect([t.vars['--accent'], t.vars['--accent-hover'], t.vars['--accent-2']]).toEqual([ac, hover, ac2]);
    expect([t.vars['--canvas'], t.vars['--side']]).toEqual([canvas, side]);
    expect(t.darkVars['--accent']).toBe(darkAc);
    expect(t.swatch).toBe(ac);
    expect(t.vars['--chart-1']).toBe(ac);
  });

  it.each(THEMES.map((t) => [t.id, t] as const))('%s：只覆寫主色、hover、次色、畫布／側欄與 8 個圖表色', (_id, t) => {
    expect(Object.keys(t.vars).sort()).toEqual(THEME_KEYS);
  });

  it('圖表色避開漲跌紅綠，免得類別色被讀成漲跌', () => {
    for (const t of THEMES) {
      const charts = Array.from({ length: 8 }, (_, i) => t.vars[`--chart-${i + 1}`]);
      expect(charts, t.id).not.toContain('#d7263d');
      expect(charts, t.id).not.toContain('#0f9d58');
    }
  });
});

describe('中性色與狀態色照定稿', () => {
  it.each([
    ['--ink', '#1e2a40'],
    ['--ink-2', '#45506a'],
    ['--ink-3', '#626c86'],
    ['--ink-4', '#9aa2b6'],
    ['--ink-5', '#d0d6e2'],
    ['--canvas', '#f6f8fd'],
    ['--side', '#eef2fb'],
    ['--line', '#e5e9f1'],
    ['--up', '#d7263d'],
    ['--down', '#0f9d58'],
    ['--warn', '#b45309'],
    ['--ok', '#16a34a'],
  ])('%s = %s', (name, value) => {
    expect(rootVar(name)).toBe(value);
  });

  it('預設值（:root）等於靛藍主題', () => {
    for (const [key, value] of Object.entries(THEMES[0]!.vars)) expect(rootVar(key), key).toBe(value);
  });

  it('焦點框用主色本身，不另造顏色', () => {
    expect(rootVar('--focus-ring')).toBe('var(--accent)');
  });

  it('不用玻璃與模糊', () => {
    expect(rootVar('--blur')).toBe('none');
    expect(rootVar('--blur-list')).toBe('none');
  });
});

describe('漲跌色偏好', () => {
  it('紅漲綠跌是預設的 #d7263d／#0f9d58，綠漲紅跌互換', () => {
    const [red, green] = TREND_PALETTES;
    expect([red!.id, red!.up, red!.down]).toEqual(['red-up', '#d7263d', '#0f9d58']);
    expect([green!.id, green!.up, green!.down]).toEqual(['green-up', '#0f9d58', '#d7263d']);
  });

  it('applyTrendPalette 只覆寫 --up / --down；之後再套主題也不會蓋掉', () => {
    const style = document.documentElement.style;
    applyTrendPalette('green-up');
    const touched = Array.from(style).sort();
    expect(touched).toEqual(['--down', '--up']);
    for (const t of THEMES) applyTheme(t.id);
    expect(style.getPropertyValue('--up')).toBe('#0f9d58');
    expect(style.getPropertyValue('--down')).toBe('#d7263d');
  });

  it('主題不碰漲跌色與狀態色（那些只跟使用者的偏好走）', () => {
    for (const t of THEMES) {
      for (const name of ['--up', '--down', '--warn', '--danger', '--ok']) {
        expect(t.vars, `${t.id} ${name}`).not.toHaveProperty(name);
      }
    }
  });
});

describe('外觀模式（深色）', () => {
  afterEach(() => {
    delete document.documentElement.dataset.mode;
    localStorage.removeItem('mywallet.appearance');
  });

  it('深色：寫 data-mode、主色換成該主題的亮版；畫布交給 CSS', () => {
    applyTheme('teal');
    applyAppearance('dark');
    const root = document.documentElement;
    expect(root.dataset.mode).toBe('dark');
    expect(root.style.getPropertyValue('--accent')).toBe('#5fd4c4');
    expect(root.style.getPropertyValue('--canvas')).toBe('');
    expect(root.style.getPropertyValue('--side')).toBe('');
    applyAppearance('light');
    expect(root.dataset.mode).toBe('light');
    expect(root.style.getPropertyValue('--accent')).toBe('#0e7f76');
    expect(root.style.getPropertyValue('--canvas')).toBe('#f4faf9');
  });

  it('深色模式下換主題也用亮版主色', () => {
    applyAppearance('dark');
    applyTheme('rose');
    expect(document.documentElement.style.getPropertyValue('--accent')).toBe('#ff9ec4');
  });

  it('偏好預設跟隨系統，存得回來', () => {
    expect(loadAppearance()).toBe('system');
    saveAppearance('dark');
    expect(loadAppearance()).toBe('dark');
  });

  it('styles.css 有深色 token 區塊，覆寫底色通道', () => {
    const start = css.indexOf(":root[data-mode='dark'] {");
    expect(start).toBeGreaterThan(-1);
    const block = css.slice(start, css.indexOf('\n}', start));
    for (const name of ['--ink', '--canvas', '--line', '--surface-rgb', '--surface-solid', '--ink-rgb', '--shadow-rgb']) {
      expect(block).toMatch(new RegExp(`\\n\\s*${name}:`));
      expect(css).toContain(":root[data-mode='dark'] .brand-logo-tile");
      expect(css).toContain(":root[data-mode='dark'] .brand-logo-border");
    }
  });
});
