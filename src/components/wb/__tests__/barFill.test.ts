import { describe, expect, it } from 'vitest';
import { fillStyle, segmentStyle } from '../barFill';

const prop = (style: object, name: string) => (style as Record<string, unknown>)[name];

describe('fillStyle（clip-path 進度條）', () => {
  it('比例寫進 --fx-p、不再寫 width；額外的樣式照舊帶上', () => {
    const s = fillStyle(43.6, { background: 'red' });
    expect(prop(s, '--fx-p')).toBe('43.6%');
    expect(s.width).toBeUndefined();
    expect(s.background).toBe('red');
  });

  it('超出 0..100 夾住；NaN 當 0；小數留兩位', () => {
    expect(prop(fillStyle(130), '--fx-p')).toBe('100%');
    expect(prop(fillStyle(-5), '--fx-p')).toBe('0%');
    expect(prop(fillStyle(Number.NaN), '--fx-p')).toBe('0%');
    expect(prop(fillStyle(12.3456), '--fx-p')).toBe('12.35%');
  });
});

describe('segmentStyle（並排多段條）', () => {
  const opts = { gapPx: 2, minPx: 2 };

  it('第一段從 0 開始；寬度至少 minPx', () => {
    const s = segmentStyle([70, 30], 0, opts);
    expect(prop(s, '--fx-s')).toBe('0px');
    expect(prop(s, '--fx-w')).toBe('max(70%, 2px)');
  });

  it('後面的段：起點＝前面各段的寬＋段間縫（跟以前 flex 一段接一段同一個位置）', () => {
    const s = segmentStyle([60, 0.1, 39.9], 2, opts, { background: 'blue' });
    expect(prop(s, '--fx-s')).toBe('calc(max(60%, 2px) + max(0.1%, 2px) + 4px)');
    expect(prop(s, '--fx-w')).toBe('max(39.9%, 2px)');
    expect(s.background).toBe('blue');
  });
});
