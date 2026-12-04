import type { ReactNode } from 'react';
import { avatarInitial, useAvatar, useDisplayName } from '../../displayName';

/**
 * 頭像：有頭貼就畫圖片，沒有就是顯示名稱的第一個字（主色淡底）。
 * 側欄帳號鈕、帳號選單、設定都用這一個。純裝飾，名稱另外有文字。
 */
export default function Avatar({ size = 'md', children }: { size?: 'md' | 'lg' | 'xl'; children?: ReactNode }) {
  const name = useDisplayName();
  const src = useAvatar();
  return (
    <span className={`sb-avatar is-${size}${src ? ' has-img' : ''}`} aria-hidden="true">
      {src ? <img src={src} alt="" draggable={false} /> : avatarInitial(name)}
      {children}
    </span>
  );
}
