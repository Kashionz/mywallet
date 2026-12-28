import { afterEach, describe, expect, it } from 'vitest';
import tokensCss from '../styles/01-tokens.css?raw';
import baseCss from '../styles/02-base.css?raw';
import { THEMES, TREND_PALETTES, applyAppearance, applyTheme, applyTrendPalette, loadAppearance, saveAppearance } from '../theme';

const css = `${tokensCss}\n${baseCss}`;

function luminance(hex: string): number {
  const rgb = hex.length === 4 ? hex.replace(/[\da-f]/g, '$&$&') : hex;
  const linear = (offset: number) => {
    const channel = parseInt(rgb.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
}

/**
 * 每套：[主色, hover, 次色, 深色模式主色, 畫布, 側欄]
 */
const SPEC_THEMES: Record<string, [string, string, string, string, string, string]> = {
  indigo: ['#4263df', '#3453c8', '#7895f5', '#91adff', '#ffffff', '#f3f6ff'],
  violet: ['#7950d7', '#673ec1', '#a48bef', '#c1a4ff', '#ffffff', '#f7f4ff'],
  teal: ['#087e75', '#076b63', '#37b7a6', '#60deca', '#ffffff', '#effaf7'],
  amber: ['#bb5421', '#a44619', '#f2975d', '#ffb788', '#ffffff', '#fff6ee'],
  rose: ['#c43e73', '#aa3262', '#ed84ab', '#ffa3c3', '#ffffff', '#fff4f7'],
  slate: ['#53647b', '#435269', '#8498b3', '#bccde5', '#ffffff', '#f4f6f9'],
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
    expect(t.darkVars['--chart-1']).toBe(darkAc);
  });

  it.each(THEMES)('$id：亮暗模式的主按鈕與滑過文字對比至少 4.5 倍', (theme) => {
    const darkCss = tokensCss.split(":root[data-mode='dark'] {")[1]!;
    const darkText = darkCss.match(/--on-accent:\s*(#[\da-f]+);/)![1]!;
    for (const key of ['--accent', '--accent-hover']) {
      const light = luminance(theme.vars[key]!);
      const dark = luminance(theme.darkVars[key]!);
      expect((luminance(rootVar('--on-accent')) + 0.05) / (light + 0.05)).toBeGreaterThanOrEqual(4.5);
      expect((dark + 0.05) / (luminance(darkText) + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(THEMES.map((t) => [t.id, t] as const))('%s：只覆寫主色、hover、次色、畫布／側欄與 8 個圖表色', (_id, t) => {
    expect(Object.keys(t.vars).sort()).toEqual(THEME_KEYS);
  });

  it('圖表色避開漲跌紅綠，免得類別色被讀成漲跌', () => {
    for (const t of THEMES) {
      const charts = Array.from({ length: 8 }, (_, i) => t.vars[`--chart-${i + 1}`]);
      expect(charts, t.id).not.toContain('#cc3c1d');
      expect(charts, t.id).not.toContain('#147d50');
    }
  });
});

describe('中性色與狀態色照定稿', () => {
  it.each([
    ['--ink', '#20283b'],
    ['--ink-2', '#465268'],
    ['--ink-3', '#606c81'],
    ['--ink-4', '#8793a7'],
    ['--ink-5', '#d6dce6'],
    ['--canvas', '#ffffff'],
    ['--side', '#f3f6ff'],
    ['--line', '#dfe4ed'],
    ['--up', '#cc3c1d'],
    ['--down', '#147d50'],
    ['--warn', '#b85a00'],
    ['--ok', '#1f9d68'],
  ])('%s = %s', (name, value) => {
    expect(rootVar(name)).toBe(value);
  });

  it('預設值（:root）等於晴藍主題', () => {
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
  it('紅漲綠跌是預設的 #cc3c1d／#147d50，綠漲紅跌互換', () => {
    const [red, green] = TREND_PALETTES;
    expect([red!.id, red!.up, red!.down]).toEqual(['red-up', '#cc3c1d', '#147d50']);
    expect([green!.id, green!.up, green!.down]).toEqual(['green-up', '#147d50', '#cc3c1d']);
  });

  it('applyTrendPalette 只覆寫 --up / --down；之後再套主題也不會蓋掉', () => {
    const style = document.documentElement.style;
    applyTrendPalette('green-up');
    const touched = Array.from(style).sort();
    expect(touched).toEqual(['--down', '--up']);
    for (const t of THEMES) applyTheme(t.id);
    expect(style.getPropertyValue('--up')).toBe('#147d50');
    expect(style.getPropertyValue('--down')).toBe('#cc3c1d');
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
    expect(root.style.getPropertyValue('--accent')).toBe('#60deca');
    expect(root.style.getPropertyValue('--canvas')).toBe('');
    expect(root.style.getPropertyValue('--side')).toBe('');
    applyAppearance('light');
    expect(root.dataset.mode).toBe('light');
    expect(root.style.getPropertyValue('--accent')).toBe('#087e75');
    expect(root.style.getPropertyValue('--canvas')).toBe('#ffffff');
  });

  it('深色模式下換主題也用亮版主色', () => {
    applyAppearance('dark');
    applyTheme('rose');
    expect(document.documentElement.style.getPropertyValue('--accent')).toBe('#ffa3c3');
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
