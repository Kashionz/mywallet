import type { ReactNode } from 'react';

/*
 * 工作台表格（ARIA 版的 table）共用的兩個小零件。
 *
 * 表格是 div ＋ role（欄寬用 CSS grid 排），所以結構要自己守：
 * - role="table" 底下只能有 row／rowgroup —— 通知列、表尾放在表格**外面**；
 * - rowgroup 底下只能有 row —— 「讀取中…」「沒有紀錄」也要包成一列一格；
 * - 每一列的格子數要跟表頭的欄數一樣 —— 列尾的操作鈕也是一格，表頭要有對應的
 *   「操作」欄（畫面上看不到，操作鈕本來就是浮在列上的）。
 * 不然螢幕閱讀器在表格模式裡會跳過刪除鈕，或把欄位對錯。
 */

/** 表頭裡對應列尾操作鈕的那一欄（只給螢幕閱讀器） */
export function ToolsHead() {
  return (
    <span role="columnheader" className="visually-hidden">
      操作
    </span>
  );
}

interface EmptyRowProps {
  /** 表格的欄數（含操作欄） */
  cols: number;
  children: ReactNode;
}

/** 表身裡「讀取中…／還沒有紀錄」那一行：一列、一格、橫跨所有欄 */
export function EmptyRow({ cols, children }: EmptyRowProps) {
  return (
    <div role="row">
      <div role="cell" aria-colspan={cols} className="wb-empty">
        {children}
      </div>
    </div>
  );
}
