import { useEffect } from 'react';

/**
 * 掛上就關掉自己所在的 modal。給「開著的時候資料不見了」用 —— 那一筆被同步、
 * 別的裝置刪掉，或唯讀時開到會寫入的視窗：正常關掉，不要留一個看不到的 modal
 * （`Pending` 還停在那個 kind，下一個視窗就開不起來）。
 */
export default function CloseNow({ close }: { close: () => void }) {
  useEffect(() => {
    close();
  }, [close]);
  return null;
}
