import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { StockRow } from '../../types';
import { sheetLabel, stockPrice } from '../../format';
import { cx } from '../form';
import { textWidthCh } from './recordUtils';

interface Props {
  /** Field 給的 id（欄名的 htmlFor 指向它） */
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  value: string;
  /** 打字：只換文字，不帶現價、不選批次（跟舊版的代碼輸入框一樣） */
  onChange: (text: string) => void;
  /** 從清單選一檔：帶現價、只有一批時自動選批次（舊版 pickSymbol） */
  onPick: (symbol: string) => void;
  stocks: readonly StockRow[];
  /** 賣出只能從持股裡挑；買進可以打任何代號（新股票） */
  mode: 'buy' | 'sell';
  autoFocus?: boolean;
}


/**
 * 記一筆的「股票」欄：看起來是一個輸入框，裡面是 **代號（粗體等寬）＋ 名稱**，
 * 右邊是現價（設計稿）。
 *
 * 打代號或名稱會在下面列出符合的持股（role=combobox ＋ listbox）：上下鍵移動、
 * Enter 選、Esc 收起清單（這時 Esc 不會關掉整個視窗，見 Modal 的 onEscapeKeyDown）。
 * 買進時打一個持股裡沒有的代號是合法的（新股票），右邊會標「新代碼」。
 */
export default function StockCombobox({
  id,
  value,
  onChange,
  onPick,
  stocks,
  mode,
  autoFocus,
  ...aria
}: Props) {
  const auto = useId().replace(/:/g, '');
  const inputId = id ?? `rec-stock-${auto}`;
  const listId = `${inputId}-list`;
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);

  const q = value.trim();
  const hit = useMemo(() => stocks.find((s) => s.symbol === q) ?? null, [stocks, q]);
  // 不設上限：舊版賣出是一個列出**全部**持股的下拉，第 9 檔之後不能只靠打字才找得到。
  // 清單本身有最大高度、會捲動（上下鍵移動時把那一列捲進來）。
  const options = useMemo(() => {
    if (!q) return stocks;
    const lower = q.toLowerCase();
    return stocks.filter((s) => s.symbol.toLowerCase().startsWith(lower) || s.name.toLowerCase().includes(lower));
  }, [stocks, q]);

  const expanded = open && options.length > 0;
  const optionId = (i: number) => `${listId}-opt-${i}`;

  // aria-activedescendant 不會移動捲軸：上下鍵走到清單外的那一列時自己捲進來
  useEffect(() => {
    if (!expanded || active < 0) return;
    document.getElementById(`${listId}-opt-${active}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [expanded, active, listId]);

  const pick = (s: StockRow) => {
    onPick(s.symbol);
    setOpen(false);
    setActive(-1);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!expanded) {
        setOpen(true);
        setActive(e.key === 'ArrowDown' ? 0 : options.length - 1);
        return;
      }
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      setActive((cur) => (cur + delta + options.length) % options.length);
      return;
    }
    if (e.key === 'Enter' && expanded) {
      e.preventDefault();
      const chosen = options[active] ?? (options.length === 1 ? options[0] : undefined);
      if (chosen) pick(chosen);
      else setOpen(false);
      return;
    }
    if (e.key === 'Escape' && expanded) {
      // Modal 看到展開中的 combobox 就不關視窗；這裡只收清單
      setOpen(false);
      setActive(-1);
    }
  };

  const placeholder = mode === 'sell' ? '選擇持股' : '代碼或名稱';
  const width = Math.max(4, textWidthCh(value || placeholder));

  let meta: string | null = null;
  if (hit) {
    const px = `現價 ${stockPrice(hit.price, hit.isEtf)}${hit.hasLivePrice ? '' : '（估）'}`;
    meta = mode === 'sell' ? `持有 ${sheetLabel(hit.shares)} · ${px}` : px;
  } else if (q && options.length === 0) {
    // 還有持股以它開頭時是「還在打」，不急著下結論
    meta = mode === 'sell' ? '不在持股' : '新代碼';
  }

  // 框裡的名稱與現價（「台積電」「現價 1,180」「新代碼」）也要念得到：掛在 aria-describedby
  const nameId = `${inputId}-name`;
  const metaId = `${inputId}-meta`;
  const describedBy =
    [aria['aria-describedby'], hit ? nameId : null, meta ? metaId : null].filter(Boolean).join(' ') || undefined;

  return (
    <div
      className={cx('rec-stock', expanded && 'is-open', !hit && q && options.length === 0 && 'is-new')}
      onMouseDown={(e) => {
        // 點框裡任何地方（名稱、現價）都把焦點放進輸入框
        if (e.target !== input.current) {
          e.preventDefault();
          input.current?.focus();
          setOpen(true);
        }
      }}
    >
      <input
        ref={input}
        id={inputId}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-activedescendant={expanded && active >= 0 ? optionId(active) : undefined}
        {...aria}
        aria-describedby={describedBy}
        className="rec-stock-code"
        style={{ width: `calc(${width}ch + 4px)` }}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        autoFocus={autoFocus}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onClick={() => setOpen(true)}
        onBlur={() => {
          setOpen(false);
          setActive(-1);
        }}
        onKeyDown={onKeyDown}
      />
      {hit && (
        <span id={nameId} className="rec-stock-name">
          {hit.name}
        </span>
      )}
      {meta && (
        <span id={metaId} className="rec-stock-meta">
          {meta}
        </span>
      )}

      <ul id={listId} role="listbox" aria-label="持股" className="rec-stock-list" hidden={!expanded}>
        {expanded &&
          options.map((s, i) => (
            <li
              key={s.id}
              id={optionId(i)}
              role="option"
              aria-selected={i === active}
              className={cx('rec-stock-opt', i === active && 'is-active')}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(s)}
            >
              <span className="code">{s.symbol}</span>
              <span className="name">{s.name}</span>
              <span className="meta">
                {mode === 'sell' ? sheetLabel(s.shares) : stockPrice(s.price, s.isEtf)}
              </span>
            </li>
          ))}
      </ul>
    </div>
  );
}
