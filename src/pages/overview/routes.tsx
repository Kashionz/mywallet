import type { MoreItem } from '../../components/wb/MoreMenu';
import MobileOverview from '../mobile/MobileOverview';
import type { ScreenProps } from '../types';
import { overviewActions } from './actions';
import DesktopOverview from './DesktopOverview';

/**
 * 總覽群組的子分頁：首頁／AI 健檢。
 *
 * 不 lazy：總覽是開 App 第一個看到的畫面，多一段「載入分頁中」只是閃一下。
 */
export default function OverviewScreen(props: ScreenProps) {
  const ai = props.sub === 'ai';
  return props.isMobile ? (
    <MobileOverview {...props} section={ai ? 'ai' : 'home'} />
  ) : (
    <DesktopOverview {...props} section={ai ? 'ai' : 'home'} />
  );
}

/** 手機 hero 右上「⋯」：跟桌機 hero 的「⋯」同一份清單 */
export function overviewMenu(props: ScreenProps): MoreItem[] {
  return overviewActions(props);
}
