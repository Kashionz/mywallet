import type { Group } from '../nav';
import type { MoreItem } from '../components/wb/MoreMenu';
import type { ScreenProps } from './types';
import OverviewScreen, { overviewMenu } from './overview/routes';
import InvestScreen, { investMenu } from './invest/routes';
import FundsScreen, { fundsMenu } from './funds/routes';
import FlowScreen, { flowMenu } from './flow/routes';

/**
 * 群組 → 子分頁路由。每個群組的畫面與手機「⋯」選單住在 `pages/{group}/routes.tsx`，
 * App 只決定現在是哪個群組 —— 加一個子分頁不用動 App。
 */
export function GroupScreen({ group, ...props }: ScreenProps & { group: Group }) {
  switch (group) {
    case 'overview':
      return <OverviewScreen {...props} />;
    case 'invest':
      return <InvestScreen {...props} />;
    case 'funds':
      return <FundsScreen {...props} />;
    case 'flow':
      return <FlowScreen {...props} />;
  }
}

export function groupMenu(group: Group, props: ScreenProps): MoreItem[] {
  switch (group) {
    case 'overview':
      return overviewMenu(props);
    case 'invest':
      return investMenu(props);
    case 'funds':
      return fundsMenu(props);
    case 'flow':
      return flowMenu(props);
  }
}
