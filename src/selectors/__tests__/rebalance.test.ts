import { describe, expect, it } from 'vitest';
import { designData } from '../../../e2e/fixtures/design-data';
import { driftHead } from '../../pages/invest/menus';
import { driftKpi, structureSplit } from '../overview';
import {
  currentLabels,
  driftWarn,
  goalText,
  ppParts,
  ppText,
  previewRows,
  round1,
  shareLabels,
  targetNum,
  targetPctText,
} from '../rebalance';
import type { Rebalance } from '../../types';

/** 設計稿的目標配置，把台股偏離改成 `drift`（現金是它的相反數） */
function withDrift(drift: number): Rebalance {
  const r = structuredClone(designData.snapshot.rebalance);
  for (const row of r.rows) {
    const d = row.key === 'stock' ? drift : -drift;
    row.driftPct = d;
    row.currentPct = row.targetPct + d;
  }
  return r;
}

describe('round1 / ppText：一位小數、.5 遠離 0、正負號看捨入後的值', () => {
  it('浮點誤差不會讓 3.65 變成 3.6（3.65 × 10 在浮點數裡是 36.499…）', () => {
    expect([round1(3.65), round1(1.15), round1(-3.65), round1(-0.05), round1(0.04)]).toEqual([3.7, 1.2, -3.7, -0.1, 0]);
  });

  it('ppText：+3.7pp、+1.2pp、0.0pp（不會有 −0.0pp）', () => {
    expect([ppText(3.65), ppText(1.15), ppText(-0.04), ppText(0.04), ppText(-0.05), ppText(0)]).toEqual([
      '+3.7pp',
      '+1.2pp',
      '0.0pp',
      '0.0pp',
      '−0.1pp',
      '0.0pp',
    ]);
    expect(ppText(-3.62, false)).toBe('3.6pp');
    expect(ppParts(-1.26)).toEqual({ sign: '−', value: '1.3' });
  });

  it('總覽的 KPI、投資的 hero、目標條用同一套：同一個偏離在每個地方都一樣', () => {
    for (const [drift, text] of [
      [3.65, '+3.7pp'],
      [1.15, '+1.2pp'],
      [-0.04, '0.0pp'],
      [0.04, '0.0pp'],
    ] as const) {
      const r = withDrift(drift);
      const head = driftHead(r)!;
      expect(driftKpi(r).value).toBe(text);
      expect(`${head.sign}${head.value}pp`).toBe(text);
      expect(ppText(r.rows[0]!.driftPct)).toBe(text);
    }
  });
});

describe('比重', () => {
  it('shareLabels：現金 = 100 − 台股，加起來一定是 100.0%', () => {
    // 台股 73.65% 的邊界：各自捨入會變成 73.7 + 26.4 = 100.1
    expect(shareLabels(0.7365, 0.2635)).toEqual({ stock: '73.7%', cash: '26.3%' });
    expect(shareLabels(0.736, 0.264)).toEqual({ stock: '73.6%', cash: '26.4%' });
    // 對不上 1（例如現金是負的）就各自捨入
    expect(shareLabels(1.1, -0.1)).toEqual({ stock: '110.0%', cash: '-10.0%' });
  });

  it('目標條的比重從兩列的金額算，跟總覽 hero 的結構條一樣', () => {
    const r = designData.snapshot.rebalance;
    const t = designData.snapshot.totals;
    const labels = currentLabels(r.rows);
    const split = structureSplit(t)!;
    expect({ stock: labels.stock, cash: labels.cash }).toEqual(shareLabels(split.stock, split.cash));
    expect(split.segments.map((s) => s.text)).toEqual([labels.stock, labels.cash]);
    const sum = Number(labels.stock.replace('%', '')) + Number(labels.cash.replace('%', ''));
    expect(sum).toBeCloseTo(100, 6);
  });

  it('targetPctText：整數不帶小數', () => {
    expect([targetPctText(70), targetPctText(33.35)]).toEqual(['70%', '33.4%']);
  });
});

describe('目標比例：一個捨入來源', () => {
  it('後端存的兩位小數目標（2:1 → 66.67 / 33.33）寫成一位小數，跟目標條的 66.7% 對得上', () => {
    expect(goalText({ targets: { stock: 66.67, cash: 33.33 } })).toBe('66.7 / 33.3');
    expect(targetPctText(66.67)).toBe('66.7%');
    expect(targetNum(68.42)).toBe('68.4');
  });

  it('整數照寫', () => {
    expect(goalText({ targets: { stock: 70, cash: 30 } })).toBe('70 / 30');
    expect(targetPctText(70)).toBe('70%');
  });
});

describe('driftWarn', () => {
  it('balanced 說了算；舊後端沒有 balanced → 每一列都已達標才不提醒', () => {
    const r = designData.snapshot.rebalance;
    expect(driftWarn(r)).toBe(!r.balanced);
    expect(driftWarn({ ...r, balanced: true })).toBe(false);
    expect(driftWarn({ ...r, balanced: undefined })).toBe(true);
    expect(driftWarn({ balanced: undefined, rows: r.rows.map((row) => ({ ...row, action: 'hold' as const })) })).toBe(false);
  });
});

describe('previewRows（目標還沒存時的預覽）', () => {
  const r = designData.snapshot.rebalance;
  const saved = { stock: r.targets.stock, usStock: 0, crypto: 0, cash: r.targets.cash };

  it('照已存的目標算，跟後端給的列一樣', () => {
    const rows = previewRows(r, saved, ['stock', 'cash']);
    rows.forEach((row, i) => {
      const back = r.rows[i]!;
      expect(row.action).toBe(back.action);
      expect(row.targetValue).toBeCloseTo(back.targetValue, 0);
      expect(row.amount).toBeCloseTo(back.amount, 0);
      expect(row.driftPct).toBeCloseTo(back.driftPct, 1);
    });
  });

  it('把目標調到現在的比重附近 → 兩類都達標；新加的類別現值是 0、要買進', () => {
    const near = previewRows(r, { ...saved, stock: 74, cash: 26 }, ['stock', 'cash']);
    expect(near.map((x) => x.action)).toEqual(['hold', 'hold']);

    const total = r.rows.reduce((a, x) => a + x.current, 0);
    const [, us, cash] = previewRows(r, { stock: 70, usStock: 10, crypto: 0, cash: 20 }, ['stock', 'usStock', 'cash']);
    expect(us).toMatchObject({ key: 'usStock', label: '海外股', current: 0, action: 'add' });
    expect(us!.amount).toBeCloseTo(total * 0.1, 2);
    expect(cash!.action).toBe('reduce');
  });
});
