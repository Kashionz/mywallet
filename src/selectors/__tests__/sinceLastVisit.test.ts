import { describe, expect, it } from 'vitest';
import { parseVisitRecord, sinceLastVisit, type VisitRecord } from '../sinceLastVisit';

// 本地時間建出來再轉 ISO：不管測試機在哪個時區，顯示都是 12/07 21:30
const AT = new Date(2026, 11, 7, 21, 30).toISOString();
const NOW = new Date(2026, 11, 8, 9, 0);
const prev: VisitRecord = { netWorth: 1_000_000, at: AT };

describe('sinceLastVisit：跟這台裝置上一次看到的淨資產比', () => {
  it('漲了：「自上次查看 +NT$12,345 · 12/07 21:30」', () => {
    const r = sinceLastVisit(prev, 1_012_345, NOW);
    expect(r?.delta).toBe(12_345);
    expect(r?.amount).toBe('+NT$12,345');
    expect(r?.when).toBe('12/07 21:30');
    expect(r?.text).toBe('自上次查看 +NT$12,345 · 12/07 21:30');
  });

  it('少了：負號用 U+2212', () => {
    expect(sinceLastVisit(prev, 990_000, NOW)?.amount).toBe('−NT$10,000');
  });

  it('沒有上次紀錄 → 不顯示', () => {
    expect(sinceLastVisit(null, 1_012_345, NOW)).toBeNull();
  });

  it('淨資產還沒回來（null）→ 不顯示，不當成 0', () => {
    expect(sinceLastVisit(prev, null, NOW)).toBeNull();
    expect(sinceLastVisit(prev, undefined, NOW)).toBeNull();
    expect(sinceLastVisit(prev, Number.NaN, NOW)).toBeNull();
  });

  it('四捨五入是 0 → 不顯示', () => {
    expect(sinceLastVisit(prev, 1_000_000.4, NOW)).toBeNull();
    expect(sinceLastVisit(prev, 999_999.6, NOW)).toBeNull();
    expect(sinceLastVisit(prev, 1_000_000.6, NOW)?.amount).toBe('+NT$1');
  });

  it('上次紀錄超過 30 天 → 不顯示；剛好 30 天還算', () => {
    const at = new Date(NOW.getTime() - 30 * 86_400_000).toISOString();
    expect(sinceLastVisit({ netWorth: 1, at }, 2, NOW)).not.toBeNull();
    const old = new Date(NOW.getTime() - 30 * 86_400_000 - 1).toISOString();
    expect(sinceLastVisit({ netWorth: 1, at: old }, 2, NOW)).toBeNull();
  });

  it('紀錄時間在未來（時鐘被調過）→ 不顯示；一分鐘內的誤差容許', () => {
    const soon = new Date(NOW.getTime() + 30_000).toISOString();
    expect(sinceLastVisit({ netWorth: 1, at: soon }, 2, NOW)).not.toBeNull();
    const future = new Date(NOW.getTime() + 3_600_000).toISOString();
    expect(sinceLastVisit({ netWorth: 1, at: future }, 2, NOW)).toBeNull();
  });
});

describe('parseVisitRecord：localStorage 的字串', () => {
  it('正常的紀錄', () => {
    expect(parseVisitRecord(JSON.stringify(prev))).toEqual(prev);
  });

  it('沒有、壞掉、欄位不對 → null', () => {
    expect(parseVisitRecord(null)).toBeNull();
    expect(parseVisitRecord('')).toBeNull();
    expect(parseVisitRecord('{')).toBeNull();
    expect(parseVisitRecord('null')).toBeNull();
    expect(parseVisitRecord('42')).toBeNull();
    expect(parseVisitRecord(JSON.stringify({ netWorth: '1', at: AT }))).toBeNull();
    expect(parseVisitRecord(JSON.stringify({ netWorth: 1, at: 'yesterday' }))).toBeNull();
    expect(parseVisitRecord(JSON.stringify({ netWorth: 1 }))).toBeNull();
  });
});
