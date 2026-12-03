import type { ReactNode } from 'react';
import { toneClass } from '../../selectors/holdings';
import { useTotalsHidden } from '../../privacy';
import { Masked } from '../TotalsPrivacy';
import type { WbKpi } from './WbHero';

export type SummaryStat = WbKpi;

interface Props {
  /** 主數字是什麼（「市值」「本月淨流入」）。也是這個區塊的無障礙名稱 */
  label: string;
  value: ReactNode;
  /** 主數字跟著共用的「隱藏總資產」設定遮罩；隱藏時一併移除金額提示 */
  maskValue?: boolean;
  /** 主數字右邊的次要數字（2～4 個） */
  stats?: readonly SummaryStat[];
  /** 右側動作（主要動作用 `.pill.primary`，其餘收進 ⋯） */
  actions?: ReactNode;
  /** 滑過主數字時的說明 */
  valueTitle?: string;
  /** 下方一行提示（例如匯率是備援值） */
  note?: ReactNode;
}

/**
 * 2026-12 改版的頁面摘要列，取代 WbHero。
 *
 * 頁名已經在頁首（PageHeader 的 h1 ＋ 分頁標籤），這裡**不再放「群組 › 子頁」小標題**，
 * 也不是 h1。主數字 40px（不是 54px），左邊一個標籤、右邊一排次要數字，最右是動作。
 * 只有這一頁真的有一個代表數字時才用；沒有就直接從內容開始。
 */
export default function PageSummary({ label, value, maskValue = false, stats = [], actions, valueTitle, note }: Props) {
  const hidden = useTotalsHidden();
  return (
    <section className="ps" aria-label={label}>
      <div className="ps-row">
        <div className="ps-main">
          <span className="ps-label">{label}</span>
          <span className="ps-value num" title={maskValue && hidden ? undefined : valueTitle}>
            {maskValue ? <Masked>{value}</Masked> : value}
          </span>
        </div>
        {stats.length > 0 && (
          <dl className="ps-stats">
            {stats.map((s) => (
              <div key={s.key} className="ps-stat" title={s.title}>
                <dt>{s.caption}</dt>
                <dd className={`num${toneClass(s.tone)}`}>{s.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {actions && <div className="ps-actions">{actions}</div>}
      </div>
      {note && <p className="ps-note">{note}</p>}
    </section>
  );
}
