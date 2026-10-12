import MoreMenu from '../../components/wb/MoreMenu';
import TargetsSplit from '../../components/wb/TargetsSplit';
import { twdMoney } from '../../format';
import { driftWarn, goalCaption, goalText, headlineRow } from '../../selectors/rebalance';
import WbHero, { type WbKpi } from '../../components/wb/WbHero';
import type { RebalanceRow } from '../../types';
import type { PageProps } from '../types';
import { saveTargets } from './actions';
import { driftHead, targetsMenu } from './menus';
import TargetsBoard from './parts/TargetsBoard';

/** hero 第一個 KPI：要搬多少錢、往哪個方向（「NT$68,680 · 建議賣出台股」） */
function moveKpi(row: RebalanceRow): WbKpi {
  const over = row.action === 'reduce';
  const caption =
    row.key === 'cash' ? (over ? '現金比目標多' : '現金比目標少') : `建議${over ? '賣出' : '買進'}${row.label}`;
  return { key: 'move', value: twdMoney(Math.abs(row.amount)), caption, tone: 'warn' };
}

/**
 * 投資 › 目標配置（桌機）。hero 講結論：哪一類超配／低配幾個百分點、要搬多少錢；
 * 都在容許範圍內就說已達標。下面兩張卡（`TargetsBoard`）：左邊每一類的現在 vs 目標，
 * 目標可以直接在列上調；右邊逐檔的再平衡建議。
 *
 * 「調整目標」開的視窗留著：常用比例與「關閉建議」在那裡。
 */
export default function TargetsPage({ snap, canEdit, open, apply, handleConflict }: PageProps) {
  if (!snap) return null;
  const r = snap.rebalance;
  const head = driftHead(r);
  const top = r.enabled ? headlineRow(r) : null;
  const warn = r.enabled && driftWarn(r);
  // 需要調整時直接講是哪一類超配／低配；達標時主數字是最大的那個偏離
  const what = !head || !top ? '偏離' : warn ? `${top.label}${top.driftPct > 0 ? '超配' : '低配'}` : '最大偏離';

  const kpis: WbKpi[] = [
    ...(r.enabled && top
      ? [warn ? moveKpi(top) : { key: 'ok', value: '已達標', caption: `各類都在目標 ±${r.band}pp 以內` }]
      : []),
    { key: 'goal', value: r.enabled ? goalText(r) : '—', caption: goalCaption(r) },
  ];

  return (
    <div className="wb-page iv-page iv-targets">
      <WbHero
        eyebrow={`投資 › 目標配置 · ${what}`}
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
        valueTitle={head ? `${head.label}實際比重與目標差幾個百分點；±${r.band}pp 以內算達標` : undefined}
        kpis={kpis}
        actions={
          <>
            <MoreMenu items={targetsMenu(open, canEdit, r, false)} />
            {canEdit && r.enabled && (
              <button
                type="button"
                className="pill"
                title="常用比例、關閉建議"
                onClick={() => open({ kind: 'targets' })}
              >
                調整目標
              </button>
            )}
          </>
        }
      />
      {r.enabled ? (
        <TargetsBoard
          rebalance={r}
          onSave={canEdit ? saveTargets({ snap, apply, handleConflict }) : undefined}
          onSimulate={() => open({ kind: 'rebalanceSim' })}
        />
      ) : (
        <TargetsSplit
          rebalance={r}
          title="類別配置"
          showStatus={false}
          onEditTargets={canEdit ? () => open({ kind: 'targets' }) : undefined}
        />
      )}
    </div>
  );
}
