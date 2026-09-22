import { useEffect, useState } from 'react';
import { timeAgo } from '../format';

interface Props {
  timestamp: number;
  className?: string;
  /** 放在相對時間前面的字 */
  prefix?: string;
  /**
   * 多久重畫一次。第二層清單底部是「12 秒前」這種秒級顯示，要跳得夠快才不會
   * 看起來卡住；其他地方 30 秒一次就夠了。
   */
  tickMs?: number;
}

export default function RelativeTime({
  timestamp,
  className = 'side-stamp',
  prefix = '更新於 ',
  tickMs = 30_000,
}: Props) {
  const [, tick] = useState(0);

  useEffect(() => {
    if (!timestamp) return;
    const id = window.setInterval(() => tick((value) => value + 1), tickMs);
    return () => window.clearInterval(id);
  }, [timestamp, tickMs]);

  return <span className={className}>{timestamp ? `${prefix}${timeAgo(timestamp)}` : '載入中…'}</span>;
}
