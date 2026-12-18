import { useEffect } from 'react';

/**
 * 手機的 ⋯ 與下拉開著時，點選單外面那一下只負責關選單。Radix 在 pointerdown 就把選單
 * 收掉，同一下的 click 會接著落到底下的列或按鈕；這裡把那一次 click 吃掉。
 * 選單裡的項目、觸發鈕（聽的是 pointerdown）與鍵盤不受影響。
 */
export function useMenuShield() {
  useEffect(() => {
    let armed = false;
    const down = (e: Event) => {
      const el = e.target as Element | null;
      armed = Boolean(document.querySelector(".wb-menu.mobile[data-state='open']")) && !el?.closest?.('.wb-menu');
    };
    const off = () => (armed = false);
    const click = (e: MouseEvent) => {
      // detail 0：鍵盤按出來的 click
      if (!armed || e.detail === 0) return;
      armed = false;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointercancel', off, true);
    document.addEventListener('click', click, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointercancel', off, true);
      document.removeEventListener('click', click, true);
    };
  }, []);
}
