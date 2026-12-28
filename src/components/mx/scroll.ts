/**
 * 程式捲動的行為。CSS 的「減少動態效果」管不到 JS 的 `behavior: 'smooth'`，
 * 所以手機版自己捲東西（點刻度滑到那張卡、再點一次分頁回到頂端）都問這一支。
 */
export const scrollBehavior = (): ScrollBehavior =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
