import { useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { Field, TextInput, cx } from '../form';
import { onRadioKey, tabStop } from '../form/roving';
import { Icon, categoryIcon, type IconName } from '../mx/icons';
import { fixedCategoryColor } from '../../pages/flow/parts/categoryColors';

/** 一列五個：320px 寬時每格還有 59px */
const COLS = 5;
/** 收合時兩列。最後兩格是「全部」與「自訂」，所以放得下八個分類 */
const COLLAPSED = COLS * 2 - 2;

/** 收入的分類在 categoryIcon 裡幾乎都是同一個箭頭，這裡各給一個認得出來的 */
const INCOME_ICONS: Record<string, IconName> = { 物品出售: 'bag', 薪資: 'wallet', 租金: 'home', 年金: 'bank', 津貼: 'heart' };

interface Props {
  options: readonly string[];
  /** 使用者的分類清單：決定每一類固定的顏色，跟收支頁的圓環與流水同一份 */
  order: readonly string[];
  value: string;
  income: boolean;
  onPick: (value: string) => void;
  adding: boolean;
  onAdding: (on: boolean) => void;
  newCategory: string;
  onNewCategory: (value: string) => void;
  hint?: ReactNode;
  error?: ReactNode;
}

/**
 * 手機記一筆的分類：圖示格，點一下就選好，不用開下拉。
 *
 * 照使用者自己排的順序（位置固定才記得住手勢），多過兩列先收起來；選中的那個
 * 一定看得到 —— 編輯舊紀錄時它可能排在很後面。
 */
export default function CategoryGrid({
  options, order, value, income, onPick, adding, onAdding, newCategory, onNewCategory, hint, error,
}: Props) {
  const [all, setAll] = useState(false);
  const fold = options.length > COLLAPSED + 1;
  const head = options.slice(0, COLLAPSED);
  const shown = !fold || all ? options : value && !head.includes(value) && options.includes(value) ? [...head.slice(0, -1), value] : head;
  const picked = adding ? '' : value;
  const stop = tabStop(shown, picked, () => true);

  const cancel = () => {
    onAdding(false);
    onNewCategory('');
  };
  const onNewKey = (e: KeyboardEvent<HTMLInputElement>) => {
    // Esc 只收掉這格輸入，不關整張記一筆
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    cancel();
  };

  return (
    <Field label="分類" kind="group" hint={hint} error={error} className="mx-cat">
      <GridBody>
        {(aria) => (
          <>
            <div className="mx-cat-grid">
              <div {...aria} role="radiogroup" className="mx-cat-set" onKeyDown={(e) => onRadioKey(e, shown, picked, () => true, onPick)}>
                {shown.map((c) => {
                  const on = c === picked;
                  return (
                    <button
                      key={c}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      data-value={c}
                      tabIndex={c === stop ? 0 : -1}
                      className={cx('mx-cat-opt', on && 'is-on')}
                      style={{ '--c': fixedCategoryColor(c, order) } as CSSProperties}
                      onClick={() => onPick(c)}
                    >
                      <span className="mx-cat-ic"><Icon name={(income && INCOME_ICONS[c]) || categoryIcon(c)} /></span>
                      <span className="t">{c}</span>
                    </button>
                  );
                })}
              </div>
              {fold && (
                <button type="button" className="mx-cat-opt is-tool" aria-expanded={all} onClick={() => setAll((v) => !v)}>
                  <span className={cx('mx-cat-ic', all && 'is-up')}><Icon name="down" /></span>
                  <span className="t">{all ? '收合' : `全部 ${options.length}`}</span>
                </button>
              )}
              {!adding && (
                <button type="button" className="mx-cat-opt is-tool" aria-label="其他分類" onClick={() => onAdding(true)}>
                  <span className="mx-cat-ic"><Icon name="plus" /></span>
                  <span className="t">自訂</span>
                </button>
              )}
            </div>
            {adding && (
              <div className="mx-cat-new">
                <TextInput
                  autoFocus
                  aria-label="新分類名稱"
                  value={newCategory}
                  onChange={(e) => onNewCategory(e.target.value)}
                  placeholder="新分類的名稱"
                  onKeyDown={onNewKey}
                />
                <button type="button" aria-label="取消新分類" onClick={cancel}><Icon name="close" /></button>
              </div>
            )}
          </>
        )}
      </GridBody>
    </Field>
  );
}

/** Field 會把 aria-* 補在子元件上；真正的 radiogroup 在裡面一層，轉手交給它 */
function GridBody({ children, ...aria }: { children: (aria: object) => ReactNode }) {
  return <div className="mx-cat-body">{children(aria)}</div>;
}
