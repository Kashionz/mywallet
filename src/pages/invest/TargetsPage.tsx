import MoreMenu from '../../components/wb/MoreMenu';
import TargetsSplit from '../../components/wb/TargetsSplit';
import { goalText } from '../../selectors/rebalance';
import WbHero from '../../components/wb/WbHero';
import type { PageProps } from '../types';
import { driftHead, targetsMenu } from './menus';

/**
 * 投資 › 目標配置（桌機）：hero 是台股偏離幾個百分點，下面是跟總覽 › 目標偏離
 * 同一組兩張卡（目標條 ＋ 再平衡建議）。舊頁面的再平衡試算收在 ⋯。
 */
export default function TargetsPage({ snap, canEdit, open }: PageProps) {
  if (!snap) return null;
  const r = snap.rebalance;
  const head = driftHead(r);

  return (
    <div className="wb-page iv-page iv-targets">
      <WbHero
        eyebrow="投資 › 目標配置 · 偏離"
        value={
          head ? (
            <span className={`iv-pp${head.warn ? ' warn' : ''}`}>
              {head.sign}
              {head.value}
              <span className="u">pp</span>
            </span>
          ) : (
            '—'
          )
        }
        valueTitle={head ? `台股實際比重與目標差幾個百分點；±${r.band}pp 以內算達標` : undefined}
        kpis={[{ key: 'goal', value: r.enabled ? goalText(r) : '—', caption: '台股 / 現金 目標' }]}
        actions={
          <>
            <MoreMenu items={targetsMenu(open, canEdit, r, false)} />
            {canEdit && r.enabled && (
              <button type="button" className="pill primary" onClick={() => open({ kind: 'targets' })}>
                調整目標
              </button>
            )}
          </>
        }
      />
      <TargetsSplit
        rebalance={r}
        title="類別配置"
        showStatus={false}
        onEditTargets={canEdit ? () => open({ kind: 'targets' }) : undefined}
      />
    </div>
  );
}
