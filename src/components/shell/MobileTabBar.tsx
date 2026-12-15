import { GROUPS, type Group } from '../../nav';
import { GroupGlyph, PlusGlyph } from '../../navIcons';

/**
 * 手機底部：四個群組 tab，中間是記帳的 ＋（FAB）。
 * 點 tab 回到該群組第一個子頁，跟桌機的窄軌一樣。
 */

interface Props {
  group: Group;
  onGroup: (group: Group) => void;
  /** 省略 = 不能記帳，FAB 不顯示（位置保留，tab 不會擠在一起） */
  onRecord?: () => void;
}

export default function MobileTabBar({ group, onGroup, onRecord }: Props) {
  const tab = (id: Group) => {
    const def = GROUPS.find((g) => g.id === id)!;
    return (
      <button
        key={id}
        type="button"
        className="m-tab"
        data-group={id}
        aria-current={group === id ? 'page' : undefined}
        onClick={() => onGroup(id)}
      >
        <GroupGlyph group={id} />
        <span>{def.label}</span>
      </button>
    );
  };

  return (
    <nav className="m-tabbar" aria-label="主選單">
      {tab('overview')}
      {tab('invest')}
      <div className="m-fab-wrap">
        {onRecord && (
          <button
            type="button"
            className="m-fab"
            title="記一筆"
            aria-label="記一筆"
            data-focus-key="record"
            onClick={onRecord}
          >
            <PlusGlyph strokeWidth={2.3} />
          </button>
        )}
      </div>
      {tab('funds')}
      {tab('flow')}
    </nav>
  );
}
