import type { AsideDatum } from '../../selectors/shell';

/*
 * 第二層清單下半部的情境側欄：內容跟著群組換
 * （總覽＝即將發生、投資＝今日變動最大、資金＝帳戶、收支＝本月分類）。
 *
 * 每一項是同一種小卡：名稱＋右側金額、下方細進度條＋說明。
 * 有 `onClick` 的項目是按鈕（資金的帳戶可以點選切換），其餘只是資訊。
 */

/**
 * `tone`：金額與進度條的語意色（default = 主色）；`barColor` 覆寫進度條填色；
 * `ratio` 是 0..1 的進度條長度。
 */
export interface AsideItem extends AsideDatum {
  selected?: boolean;
  onClick?: () => void;
}

interface Props {
  title: string;
  items: readonly AsideItem[];
  /** 清單是空的時候那一行字（「近期沒有待辦」）；省略 = 空的就什麼都不放 */
  empty?: string;
}

export default function ContextAside({ title, items, empty }: Props) {
  if (!title) return null;
  return (
    <section className="wb-aside" aria-label={title}>
      <h3 className="wb-aside-title">{title}</h3>
      <div className="wb-aside-list">
        {items.length === 0 && empty && <p className="wb-aside-empty">{empty}</p>}
        {items.map((it) => {
          const body = (
            <>
              <span className="row1">
                <span className="name">{it.name}</span>
                <span className="amt">{it.amount}</span>
              </span>
              <span className="row2">
                <span className="track">
                  <span
                    className="fill"
                    style={{
                      width: `${Math.max(0, Math.min(1, it.ratio)) * 100}%`,
                      ...(it.barColor ? { background: it.barColor } : null),
                    }}
                  />
                </span>
                <span className="sub">{it.sub}</span>
              </span>
            </>
          );
          const cls = `wb-aside-item${it.tone && it.tone !== 'default' ? ` ${it.tone}` : ''}${it.onClick ? ' is-clickable' : ''}`;
          return it.onClick ? (
            <button
              key={it.key}
              type="button"
              className={cls}
              aria-pressed={it.selected ?? false}
              title={it.title}
              onClick={it.onClick}
            >
              {body}
              <span className="aside-chev" aria-hidden="true">›</span>
            </button>
          ) : (
            <div key={it.key} className={cls} title={it.title}>
              {body}
            </div>
          );
        })}
      </div>
    </section>
  );
}
