import MoreMenu from '../../components/wb/MoreMenu';
import PageSummary, { type SummaryStat } from '../../components/wb/PageSummary';
import { twdMoney } from '../../format';
import { driftWarn, goalCaption, goalText, headlineRow } from '../../selectors/rebalance';
import type { RebalanceRow } from '../../types';
import type { PageProps } from '../types';
import { saveTargets } from './actions';
import { driftHead, targetsMenu } from './menus';
import TargetsBoard from './parts/TargetsBoard';

/** 摘要列第一個次要數字：要搬多少錢、往哪個方向（「NT$68,680 · 建議賣出台股」） */
function moveStat(row: RebalanceRow): SummaryStat {
  const over = row.action === 'reduce';
  const caption =
    row.key === 'cash' ? (over ? '現金比目標多' : '現金比目標少') : `建議${over ? '賣出' : '買進'}${row.label}`;
  return { key: 'move', value: twdMoney(Math.abs(row.amount)), caption, tone: 'warn' };
}

/**
 * 投資 › 配置的上半部（桌機）：摘要列 ＋ 目標配置。
 *
 * 摘要列講結論：哪一類超配／低配幾個百分點、要搬多少錢；都在容許範圍內就說已達標。
 * 沒設目標時沒有代表數字，不放摘要列，直接是「設定目標」的空狀態。
 *
 * 下面（`TargetsBoard`）：左欄每一類的現在 vs 目標，目標可以直接在列上調；右欄逐檔的
 * 再平衡建議與「試算」。「調整目標」開的視窗留著：常用比例與「關閉建議」在那裡。
 *
 * 整頁（配置分析、再平衡監控）由 `AllocationPage` 組起來；這裡不包頁面外框。
 */
export default function TargetsPage({ snap, canEdit, open, apply, handleConflict }: PageProps) {
  if (!snap) return null;
  const r = snap.rebalance;

  if (!r.enabled) {
    return (
      <section className="iv-sec iv-tg-empty" aria-label="目標配置">
        <div className="iv-sec-head">
          <h2 className="iv-sec-title">目標配置</h2>
        </div>
        <div className="iv-empty">
          <p>
            還沒有設定目標配置。設好各類（台股、海外股、加密貨幣、現金）的目標比例後，這裡會列出偏離多少、
            每一檔建議調整多少。
          </p>
          {canEdit ? (
            <button type="button" className="pill primary" onClick={() => open({ kind: 'targets' })}>
              設定目標
            </button>
          ) : (
            <p>請在桌面版 App 設定。</p>
          )}
        </div>
      </section>
    );
  }

  const head = driftHead(r);
  const top = headlineRow(r);
  const warn = driftWarn(r);
  // 需要調整時直接講是哪一類超配／低配；達標時主數字是最大的那個偏離
  const what = !head || !top ? '目標偏離' : warn ? `${top.label}${top.driftPct > 0 ? '超配' : '低配'}` : '最大偏離';

  const stats: SummaryStat[] = [
    ...(top
      ? [warn ? moveStat(top) : { key: 'ok', value: '已達標', caption: `各類都在目標 ±${r.band}pp 以內` }]
      : []),
    { key: 'goal', value: goalText(r), caption: goalCaption(r) },
  ];

  return (
    <>
      <PageSummary
        label={what}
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
        stats={stats}
        actions={
          <>
            <MoreMenu items={targetsMenu(open, canEdit, r, false)} />
            {canEdit && (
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
      <TargetsBoard
        rebalance={r}
        onSave={canEdit ? saveTargets({ snap, apply, handleConflict }) : undefined}
        onSimulate={() => open({ kind: 'rebalanceSim' })}
      />
    </>
  );
}
