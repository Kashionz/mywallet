import { toneClass } from '../../../selectors/holdings';
import type { SummaryStat } from '../../../components/wb/PageSummary';

/**
 * 手機版的摘要數字列：桌機 `PageSummary` 的那幾個數字，三格一排。
 *
 * 手機頂端的 hero 是整個投資群組共用的（市值），交易／股息這一頁自己的代表數字
 * （今年已實現、今年股息）放這裡，內容順序才跟桌機一樣：先數字、後明細。
 */
export default function MobileStats({ label, stats }: { label: string; stats: readonly SummaryStat[] }) {
  return (
    <dl className="iv-mstats" aria-label={label}>
      {stats.map((s) => (
        <div key={s.key} title={s.title}>
          <dt>{s.caption}</dt>
          <dd className={`num${toneClass(s.tone)}`}>{s.value}</dd>
        </div>
      ))}
    </dl>
  );
}
