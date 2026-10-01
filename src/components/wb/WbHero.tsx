import type { ReactNode } from 'react';
import { toneClass, type Trend } from '../../selectors/holdings';
import { useTotalsHidden } from '../../privacy';
import { Masked } from '../TotalsPrivacy';

export interface WbKpi {
  key: string;
  value: ReactNode;
  /** 滑過數字時的說明 */
  title?: string;
  /** 文字說明；數字部分請用 `<span className="num">` 包起來（等寬） */
  caption: ReactNode;
  /** 漲跌（只給損益類的數字）；`warn` = 要注意的金額（待領、快到期），不是漲跌 */
  tone?: Trend | 'warn';
}

interface Props {
  eyebrow: ReactNode;
  value: ReactNode;
  /** 主數字跟著共用的「隱藏總資產」設定遮罩；隱藏時一併移除金額提示 */
  maskValue?: boolean;
  kpis?: readonly WbKpi[];
  /** 右上的按鈕列 */
  actions?: ReactNode;
  /** 滑過主數字時的說明（放在主數字上，不放整個 header —— 否則按鈕也會跳出來） */
  valueTitle?: string;
  /** hero 下方的一行提示（例如匯率是備援值） */
  note?: ReactNode;
}

/**
 * 子分頁的 hero：eyebrow ＋ 54px 主數字 ＋ KPI，右上是動作鈕。
 * （總覽的 62px hero 是另一個元件，版面不同。）
 */
export default function WbHero({ eyebrow, value, maskValue = false, kpis = [], actions, valueTitle, note }: Props) {
  const hidden = useTotalsHidden();
  return (
    <header className="wb-hero">
      <div className="wb-hero-main">
        {/* 這一頁的頁首（螢幕報讀器用標題跳轉時從這裡開始），外觀照舊是 eyebrow */}
        <h1 className="wb-eyebrow">{eyebrow}</h1>
        <div className="wb-hero-row">
          <div className="wb-big" title={maskValue && hidden ? undefined : valueTitle}>
            {maskValue ? <Masked>{value}</Masked> : value}
          </div>
          {kpis.map((k) => (
            <div key={k.key} className="wb-kpi" title={k.title}>
              <span className={`v${toneClass(k.tone)}`}>{k.value}</span>
              <span className="c">{k.caption}</span>
            </div>
          ))}
        </div>
        {note && <div className="wb-hero-note">{note}</div>}
      </div>
      {actions && <div className="wb-hero-actions">{actions}</div>}
    </header>
  );
}
