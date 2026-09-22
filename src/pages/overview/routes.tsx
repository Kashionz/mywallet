import type { MoreItem } from '../../components/wb/MoreMenu';
import MobileOverview from '../mobile/MobileOverview';
import type { ScreenProps } from '../types';
import { overviewActions } from './actions';
import DesktopOverview from './DesktopOverview';

/**
 * 總覽群組的子分頁。桌機：全部／淨值走勢／持股／目標偏離／現金流／AI 健檢
 * （同一個 hero ＋ 下面換內容）；手機：今天／結構／走勢／AI。
 *
 * 不 lazy：總覽是開 App 第一個看到的畫面，多一段「載入分頁中」只是閃一下。
 */
export default function OverviewScreen(props: ScreenProps) {
  return props.isMobile ? <MobileOverview {...props} /> : <DesktopOverview {...props} />;
}

/** 手機 hero 右上「⋯」：跟桌機 hero 的「⋯」同一份清單 */
export function overviewMenu(props: ScreenProps): MoreItem[] {
  return overviewActions(props);
}
