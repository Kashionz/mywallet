import { describe, expect, it } from 'vitest';
import { KEYBOARD_MIN, SHEET_RATIO, SHRINK_MIN, sheetViewportVars, shouldRevealFocus } from '../useSheetViewport';

/**
 * 螢幕鍵盤的那一段算式單獨測 —— e2e 只能把整個視窗縮小（`innerHeight` 跟著變），
 * 而真正的手機鍵盤**不會**改 `innerHeight`，只改 `visualViewport.height`。
 * 那條路只有在這裡測得到。
 */
describe('sheetViewportVars', () => {
  it('沒有鍵盤：不偏移，面板最高 82%', () => {
    expect(sheetViewportVars(844, 844, 0)).toEqual({ keyboard: 0, maxHeight: Math.round(844 * SHEET_RATIO) });
  });

  it('鍵盤推上來（innerHeight 不變，只有 visualViewport 變小）：定位層讓出鍵盤的高度', () => {
    // iPhone 直式的注音鍵盤大約 336px
    const v = sheetViewportVars(844, 508, 0);
    expect(v.keyboard).toBe(336);
    // 剩下的 508px 全部給面板 —— 再留 18% 的話「欄位 ＋ 操作列」就塞不下了
    expect(v.maxHeight).toBe(508);
  });

  it('頁面被鍵盤往上捲（offsetTop > 0）也算在鍵盤高度裡', () => {
    expect(sheetViewportVars(844, 508, 100).keyboard).toBe(236);
  });

  it('網址列縮放這種小變動不算鍵盤，面板維持 82%', () => {
    const shrink = KEYBOARD_MIN - 10;
    const v = sheetViewportVars(844, 844 - shrink, 0);
    expect(v.keyboard).toBe(shrink);
    expect(v.maxHeight).toBe(Math.round((844 - shrink) * SHEET_RATIO));
  });

  it('visualViewport 比 innerHeight 還高（某些瀏覽器的過渡狀態）不會算出負的偏移', () => {
    expect(sheetViewportVars(844, 900, 0).keyboard).toBe(0);
  });

  /**
   * 鍵盤開著時上限從 82% 變成「看得到的那一整塊」，內容夠長的話面板就會頂到
   * y=0 —— 有瀏海的機器上，22px 的把手與標題會躲在狀態列底下。
   */
  it('鍵盤開著時上緣要留安全區（瀏海）', () => {
    expect(sheetViewportVars(844, 508, 0, 47).maxHeight).toBe(461);
    // 沒有瀏海的裝置維持原本的行為
    expect(sheetViewportVars(844, 508, 0, 0).maxHeight).toBe(508);
    expect(sheetViewportVars(844, 508, 0).maxHeight).toBe(508);
  });

  it('鍵盤沒開時安全區不影響高度（面板本來就只佔 82%，碰不到瀏海）', () => {
    expect(sheetViewportVars(844, 844, 0, 47).maxHeight).toBe(Math.round(844 * SHEET_RATIO));
  });

  it('安全區讀成負數（壞掉的 env()）不會反而把面板撐高', () => {
    expect(sheetViewportVars(844, 508, 0, -50).maxHeight).toBe(508);
  });
});

describe('shouldRevealFocus：什麼時候把焦點欄位捲回來', () => {
  it('鍵盤推上來：捲', () => {
    expect(shouldRevealFocus({ keyboard: 0, visible: 844 }, { keyboard: 336, visible: 508 })).toBe(true);
  });

  it('整個視窗變矮（分割畫面、layout viewport 縮給鍵盤）：鍵盤高度一直是 0，照樣要捲', () => {
    expect(shouldRevealFocus({ keyboard: 0, visible: 640 }, { keyboard: 0, visible: 400 })).toBe(true);
  });

  it('網址列那種小幅變動、變高、沒變：不捲（不搶使用者自己捲的位置）', () => {
    expect(shouldRevealFocus({ keyboard: 0, visible: 844 }, { keyboard: 0, visible: 844 - SHRINK_MIN })).toBe(false);
    expect(shouldRevealFocus({ keyboard: 0, visible: 400 }, { keyboard: 0, visible: 640 })).toBe(false);
    expect(shouldRevealFocus({ keyboard: 336, visible: 508 }, { keyboard: 336, visible: 508 })).toBe(false);
  });
});
