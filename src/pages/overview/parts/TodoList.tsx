import { useId, useState } from 'react';
import { Masked } from '../../../components/TotalsPrivacy';
import { ccyAmount } from '../../../format';
import type { ScreenProps } from '../../types';
import { featuredTodo, TODO_VISIBLE, type TodoIcon, type TodoItem, type TodoTarget } from '../todos';
import Collapse from '../../../components/Collapse';

const ICON_PATHS: Record<TodoIcon, string> = {
  sync: 'M13 8a5 5 0 1 1-1.5-3.5M13 2.5V5h-2.5',
  card: 'M2.5 4.5h11a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1zM1.5 7.5h13',
  coin: 'M8 2.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11zM8 5v6M6.4 6.6c0-.8.7-1.3 1.6-1.3s1.6.5 1.6 1.2c0 1.7-3.2.8-3.2 2.6 0 .8.7 1.3 1.6 1.3s1.6-.5 1.6-1.3',
  target: 'M8 2.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11zM8 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4z',
  income: 'M8 13V3.5M4.5 7 8 3.5 11.5 7M3 13.5h10',
  wait: 'M8 2.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11zM8 5v3l2 1.5',
};

function Icon({ name }: { name: TodoIcon }) {
  return (
    <svg className="td-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

function Value({ item }: { item: TodoItem }) {
  if (item.amount) {
    const text = ccyAmount(item.amount.value, item.amount.currency);
    return <span className="td-v num">{item.amount.value === null ? text : <Masked>{text}</Masked>}</span>;
  }
  if (item.value) return <span className={`td-v num${item.kind === 'drift' ? ' warn' : ''}`}>{item.value}</span>;
  return null;
}

interface Props extends Pick<ScreenProps, 'open' | 'goto'> {
  items: readonly TodoItem[];
  /** 手機：一次全部列出（沒有右欄高度的限制） */
  all?: boolean;
}

/**
 * 待辦清單：最急、有動作的那一項帶底色與按鈕；其餘整列可點（點了去做那件事）。
 * 超過 {@link TODO_VISIBLE} 項時先收著，標題列的「全部」展開。
 */
export default function TodoList({ items, open, goto, all = false }: Props) {
  const [expanded, setExpanded] = useState(false);
  const titleId = useId();
  const featured = featuredTodo(items);
  const count = items.filter((i) => i.kind !== 'placeholder').length;
  const more = !all && items.length > TODO_VISIBLE;
  const head = more ? items.slice(0, TODO_VISIBLE) : items;
  const rest = more ? items.slice(TODO_VISIBLE) : [];

  const run = (t: TodoTarget | undefined) => {
    if (!t) return;
    if ('open' in t) open(t.open);
    else goto(t.goto);
  };

  const renderItem = (item: (typeof items)[number]) =>
    item === featured ? (
            <li key={item.key} className={`td-item is-act kind-${item.kind}`}>
              <span className="td-ic">
                <Icon name={item.icon} />
              </span>
              <span className="td-t">
                <b>{item.title}</b>
                <small>
                  {/* 帶底色那一項的右邊是按鈕，金額寫進副標 */}
                  {item.amount && item.amount.value !== null && (
                    <>
                      <span className="num">
                        <Masked>{ccyAmount(item.amount.value, item.amount.currency)}</Masked>
                      </span>
                      {' · '}
                    </>
                  )}
                  {item.sub}
                </small>
              </span>
              <button type="button" className="td-btn" title={item.hint} onClick={() => run(item.target)}>
                {item.actionLabel}
              </button>
            </li>
          ) : (
            <li key={item.key} className={`td-item kind-${item.kind}`}>
              {item.target ? (
                <button type="button" className="td-row" title={item.hint} onClick={() => run(item.target)}>
                  <span className="td-ic">
                    <Icon name={item.icon} />
                  </span>
                  <span className="td-t">
                    <b>{item.title}</b>
                    <small>{item.sub}</small>
                  </span>
                  <Value item={item} />
                </button>
              ) : (
                <div className="td-row is-static">
                  <span className="td-ic">
                    <Icon name={item.icon} />
                  </span>
                  <span className="td-t">
                    <b>{item.title}</b>
                    <small>{item.sub}</small>
                  </span>
                  <span className="td-v num">—</span>
                </div>
              )}
            </li>
          );

  return (
    <section className="td" aria-labelledby={titleId}>
      <div className="oh-sec-head">
        <h2 id={titleId} className="oh-h">
          待辦
          {count > 0 && <span className="td-count num">{count}</span>}
        </h2>
        {more && (
          <button type="button" className="oh-link" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
            {expanded ? '收起' : `全部 ${items.length}`}
          </button>
        )}
      </div>

      {items.length === 0 && <p className="td-empty">目前沒有待辦。帳單、股利與同步狀態有變化時會列在這裡。</p>}

      <ul className="td-list">{head.map(renderItem)}</ul>
      {/* 超過的幾項：「全部」展開時平滑長出來，「收起」時收回去 */}
      <Collapse open={rest.length > 0 && (!more || expanded)}>
        <ul className="td-list td-list--more">{rest.map(renderItem)}</ul>
      </Collapse>
    </section>
  );
}
