import { useEffect, useState } from 'react';
import { timeAgo } from '../format';

interface Props {
  timestamp: number;
}

export default function RelativeTime({ timestamp }: Props) {
  const [, tick] = useState(0);

  useEffect(() => {
    if (!timestamp) return;
    const id = window.setInterval(() => tick((value) => value + 1), 30_000);
    return () => window.clearInterval(id);
  }, [timestamp]);

  return (
    <p className="side-stamp">
      {timestamp ? `更新於 ${timeAgo(timestamp)}` : '載入中…'}
    </p>
  );
}
