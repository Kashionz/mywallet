import { afterEach, describe, expect, it } from 'vitest';
import tokensCss from '../styles/01-tokens.css?raw';
import baseCss from '../styles/02-base.css?raw';
import { THEMES, TREND_PALETTES, applyAppearance, applyTheme, applyTrendPalette, loadAppearance, saveAppearance } from '../theme';

const css = `${tokensCss}\n${baseCss}`;

/**
 * 設計稿（design_handoff_workbench_refactor/README.md「Design Tokens」；已移除，見 `git show 7b71ef0:design_handoff_workbench_refactor/README.md`）的色值是規格，
 * 六套主題與漲跌色偏好**照用、不改**。這裡把它們釘住：之後誰為了對比、撞色之類的
 * 理由想調色，會先在這裡被擋下來，變成一個要跟使用者確認的決定，而不是順手改掉。
 */

/** README：每套是 [--ac 主色, --ac2 次色, --canvas 畫布] */
const SPEC_THEMES: Record<string, [string, string, string]> = {
  indigo: ['#5e81f4', '#8b60db', '#eceff5'],
  violet: ['#8b5cf6', '#c084fc', '#f0ecf6'],
  teal: ['#0d9488', '#0ea5e9', '#e9f1f0'],
  amber: ['#d97706', '#f59e0b', '#f4efe6'],
  rose: ['#e11d48', '#f472b6', '#f4ecee'],
  slate: ['#475569', '#64748b', '#eceef0'],
};

/** 主題只准覆寫這幾個變數（CLAUDE.md 規則 5） */
const THEME_KEYS = [
  '--accent',
  '--accent-hover',
  '--accent-2',
  '--canvas',
  ...Array.from({ length: 8 }, (_, i) => `--chart-${i + 1}`),
].sort();

/** styles.css :root 的宣告值 */
const rootVar = (name: string): string => {
  const start = css.indexOf(':root {');
  const root = css.slice(start, css.indexOf('\n}', start));
  const m = root.match(new RegExp(`\\n\\s*${name}:\\s*([^;]+);`));
  if (!m) throw new Error(`styles.css :root 找不到 ${name}`);
  return m[1]!.trim();
};

afterEach(() => {
  document.documentElement.removeAttribute('style');
});

describe('主題色系照設計稿', () => {
  it('六套，順序與 id 不變', () => {
    expect(THEMES.map((t) => t.id)).toEqual(Object.keys(SPEC_THEMES));
  });

  it.each(THEMES.map((t) => [t.id, t] as const))('%s：主色／次色／畫布與色票是 README 的值', (id, t) => {
    const [ac, ac2, canvas] = SPEC_THEMES[id]!;
    expect([t.vars['--accent'], t.vars['--accent-2'], t.vars['--canvas']]).toEqual([ac, ac2, canvas]);
    expect(t.swatch).toBe(ac);
    expect(t.vars['--chart-1']).toBe(ac);
  });

  it.each(THEMES.map((t) => [t.id, t] as const))('%s：只覆寫主色、hover、次色、畫布與 8 個圖表色', (_id, t) => {
    expect(Object.keys(t.vars).sort()).toEqual(THEME_KEYS);
  });

  it('hover 色與 8 個圖表色照原本的定稿（ff30536 的 theme.ts），一個都不動', () => {
    const SPEC_REST: Record<string, [string, string[]]> = {
      indigo: ['#4d72ee', ['#5e81f4', '#8b60db', '#38b6ff', '#f2a33c', '#3ecfaf', '#ef6f9b', '#7c8db5', '#c084fc']],
      violet: ['#7c4ded', ['#8b5cf6', '#c084fc', '#6366f1', '#e879b9', '#38bdf8', '#f0abfc', '#8b8db5', '#a78bfa']],
      teal: ['#0b8378', ['#0d9488', '#0ea5e9', '#5eead4', '#f59e0b', '#6366f1', '#f472b6', '#7d918f', '#22d3ee']],
      amber: ['#c26a05', ['#d97706', '#f59e0b', '#a16207', '#0d9488', '#6366f1', '#ef6f9b', '#9a8f7d', '#fbbf24']],
      rose: ['#c81741', ['#e11d48', '#f472b6', '#a21caf', '#f59e0b', '#0d9488', '#6366f1', '#a1888d', '#fb7185']],
      slate: ['#3b4859', ['#475569', '#64748b', '#94a3b8', '#0d9488', '#d97706', '#6366f1', '#a8b0ba', '#334155']],
    };
    for (const t of THEMES) {
      const [hover, charts] = SPEC_REST[t.id]!;
      expect(t.vars['--accent-hover'], t.id).toBe(hover);
      expect(charts.map((_, i) => t.vars[`--chart-${i + 1}`]), t.id).toEqual(charts);
    }
  });

  it('靛藍的圖表分類色是 README 列的那幾個', () => {
    const v = THEMES[0]!.vars;
    expect([v['--chart-1'], v['--chart-3'], v['--chart-4'], v['--chart-5'], v['--chart-7']]).toEqual([
      '#5e81f4',
      '#38b6ff',
      '#f2a33c',
      '#3ecfaf',
      '#7c8db5',
    ]);
  });
});

describe('styles.css 的中性色與狀態色照設計稿', () => {
  it.each([
    ['--ink', '#1c1c1e'],
    ['--ink-2', '#48484a'],
    ['--ink-3', '#8e8e93'],
    ['--ink-4', '#b8b8bd'],
    ['--ink-5', '#d2d2d7'],
    ['--canvas', '#eceff5'],
    ['--up', '#d7263d'],
    ['--down', '#0f9d58'],
    ['--warn', '#a15c00'],
    ['--ok', '#0f9d58'],
  ])('%s = %s', (name, value) => {
    expect(rootVar(name)).toBe(value);
  });

  it('預設值（:root）等於靛藍主題', () => {
    for (const [key, value] of Object.entries(THEMES[0]!.vars)) expect(rootVar(key), key).toBe(value);
  });

  it('焦點框用主色本身，不另造顏色', () => {
    expect(rootVar('--focus-ring')).toBe('var(--accent)');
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

  it('深色：寫 data-mode、畫布換成該主題的深色畫布；主色不變', () => {
    applyTheme('teal');
    applyAppearance('dark');
    const root = document.documentElement;
    expect(root.dataset.mode).toBe('dark');
    expect(root.style.getPropertyValue('--canvas')).toBe(THEMES.find((t) => t.id === 'teal')!.darkCanvas);
    expect(root.style.getPropertyValue('--accent')).toBe('#0d9488');
    applyAppearance('light');
    expect(root.dataset.mode).toBe('light');
    expect(root.style.getPropertyValue('--canvas')).toBe('#e9f1f0');
  });

  it('深色模式下換主題也用深色畫布', () => {
    applyAppearance('dark');
    applyTheme('rose');
    expect(document.documentElement.style.getPropertyValue('--canvas')).toBe(THEMES.find((t) => t.id === 'rose')!.darkCanvas);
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
    for (const name of ['--ink', '--surface-rgb', '--surface-solid', '--ink-rgb', '--shadow-rgb']) {
      expect(block).toMatch(new RegExp(`\\n\\s*${name}:`));
      expect(css).toContain(":root[data-mode='dark'] .brand-logo-tile");
      expect(css).toContain(":root[data-mode='dark'] .brand-logo-border");
    }
  });
});
