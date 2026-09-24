import type { ReactNode } from 'react';
import { EyeGlyph, EyeOffGlyph } from '../navIcons';
import { setTotalsHidden, useTotalsHidden } from '../privacy';
import { cx } from './form';

/**
 * 總額類數字的遮罩。隱藏時畫「••••••」（等寬字，寬度固定，不會讓版面跳），
 * 螢幕報讀器念「已隱藏」。
 */
export function Masked({ children }: { children: ReactNode }) {
  const hidden = useTotalsHidden();
  if (!hidden) return <>{children}</>;
  return (
    <span className="masked">
      <span aria-hidden="true">••••••</span>
      <span className="visually-hidden">已隱藏</span>
    </span>
  );
}

/**
 * 眼睛：切換顯示／隱藏總資產。名稱固定是「隱藏總資產」，狀態用 aria-pressed 表達
 * （名稱跟著狀態變的話，報讀器會念成「顯示總資產，已按下」這種自相矛盾的話）。
 * 圖示畫的是目前狀態：看得到 = 睜眼，隱藏中 = 閉眼。
 */
export function TotalsToggle({ className }: { className?: string }) {
  const hidden = useTotalsHidden();
  return (
    <button
      type="button"
      className={cx('totals-eye', className)}
      aria-label="隱藏總資產"
      aria-pressed={hidden}
      title={hidden ? '顯示總資產' : '隱藏總資產'}
      onClick={() => setTotalsHidden(!hidden)}
    >
      {hidden ? <EyeOffGlyph /> : <EyeGlyph />}
    </button>
  );
}
