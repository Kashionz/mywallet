import { describe, expect, it } from 'vitest';
import {
  FAN_GAP,
  MAX_NOTICES,
  PEEK_OFFSET,
  URGENT_DURATION,
  dropNotice,
  durationOf,
  noticeDuration,
  pushNotice,
  stackHeight,
  stackLayout,
  visibleNotices,
  type Notice,
} from '../noticeQueue';

const n = (id: number, text = `提示 ${id}`, urgent?: boolean): Notice => (urgent ? { id, text, urgent } : { id, text });

describe('pushNotice：最多三則，新的在尾端', () => {
  it('依序推進來；超過三則丟最舊的', () => {
    let q: Notice[] = [];
    for (let i = 1; i <= 5; i++) q = pushNotice(q, n(i));
    expect(q.map((x) => x.id)).toEqual([3, 4, 5]);
    expect(q).toHaveLength(MAX_NOTICES);
  });

  it('一模一樣的字：舊的拿掉、新的放到最前面（不疊兩張一樣的）', () => {
    const q = pushNotice([n(1, '更新失敗'), n(2, '已記錄交易')], n(3, '更新失敗'));
    expect(q.map((x) => x.id)).toEqual([2, 3]);
  });

  it('同樣的字、一個是緊急的：當成兩則', () => {
    const q = pushNotice([n(1, '資料已更新')], n(2, '資料已更新', true));
    expect(q.map((x) => x.id)).toEqual([1, 2]);
  });

  it('滿了：先丟最舊的一般提示，緊急的留著', () => {
    const q = pushNotice([n(1, 'A', true), n(2, 'B'), n(3, 'C')], n(4, 'D'));
    expect(q.map((x) => x.id)).toEqual([1, 3, 4]);
  });

  it('全是緊急的才丟最舊的緊急提示', () => {
    const q = pushNotice([n(1, 'A', true), n(2, 'B', true), n(3, 'C', true)], n(4, 'D', true));
    expect(q.map((x) => x.id)).toEqual([2, 3, 4]);
  });

  it('不改傳進來的陣列', () => {
    const before = [n(1), n(2), n(3)];
    pushNotice(before, n(4));
    expect(before.map((x) => x.id)).toEqual([1, 2, 3]);
  });
});

describe('dropNotice', () => {
  it('收掉指定那一則；不在佇列裡就原樣回傳（不觸發重畫）', () => {
    const q = [n(1), n(2)];
    expect(dropNotice(q, 1).map((x) => x.id)).toEqual([2]);
    expect(dropNotice(q, 99)).toBe(q);
  });
});

describe('visibleNotices', () => {
  it('最新的在第一個', () => {
    expect(visibleNotices([n(1), n(2), n(3)], false).map((x) => x.id)).toEqual([3, 2, 1]);
  });

  it('modal 開著（suspended）只畫緊急的，一般的留在佇列', () => {
    const q = [n(1), n(2, '衝突', true), n(3)];
    expect(visibleNotices(q, true).map((x) => x.id)).toEqual([2]);
    expect(q).toHaveLength(3);
  });
});

describe('停留時間', () => {
  it('一般的依字數，緊急的 8 秒', () => {
    expect(durationOf(n(1, '已更新支出'))).toBe(noticeDuration('已更新支出'));
    expect(durationOf(n(1, '已更新支出', true))).toBe(URGENT_DURATION);
  });
});

describe('stackLayout：疊的位置', () => {
  it('收合：後面的往上露邊、每張小一點，字藏起來；最前面那張在原位', () => {
    const slots = stackLayout([40, 40, 40], false);
    expect(slots[0]).toEqual({ y: -0, scale: 1, peek: false });
    expect(slots[1]).toEqual({ y: -PEEK_OFFSET, scale: 0.95, peek: true });
    expect(slots[2]!.y).toBe(-2 * PEEK_OFFSET);
    expect(slots[2]!.scale).toBeCloseTo(0.9);
  });

  it('攤開：依各自的高度往上排，中間空 8px', () => {
    const slots = stackLayout([40, 60, 40], true);
    expect(slots.map((s) => s.y)).toEqual([-0, -(40 + FAN_GAP), -(40 + 60 + 2 * FAN_GAP)]);
    expect(slots.every((s) => s.scale === 1 && !s.peek)).toBe(true);
  });

  it('置頂（緊急提示）：往下長', () => {
    const slots = stackLayout([40, 40], true, 'top');
    expect(slots[1]!.y).toBe(40 + FAN_GAP);
  });

  it('整疊高度：收合是最前面那張，攤開是全部加空隙', () => {
    expect(stackHeight([], true)).toBe(0);
    expect(stackHeight([40, 60], false)).toBe(40);
    expect(stackHeight([40, 60], true)).toBe(40 + 60 + FAN_GAP);
  });
});
