import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { StockRow } from '../../types';
import { holdingCurrencyPrice, sheetLabel } from '../../format';
import { cx } from '../form';
import { Tile } from '../mx/Kit';
import { Icon } from '../mx/icons';
import { identityStyle } from '../wb/identityStyle';
import { useIsMobile } from '../../hooks/useMediaQuery';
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

/** 清單至少留兩列高（px）：再矮就看不出是一張清單 */
const LIST_MIN = 88;

/**
 * 底部彈出裡清單的位置：鍵盤開著時看得到的內容區只剩一小截，清單往下長就被釘住的
 * 操作列蓋掉（點下去點到的是「儲存」）。打開時把股票欄捲到內容區頂端，清單高度
 * 夾到欄位下緣到內容區底的那一段。桌機的置中卡片不動（CSS 的 232px 上限）。
 */
function fitListInSheet(wrap: HTMLElement, list: HTMLElement) {
  const body = wrap.closest<HTMLElement>('.modal-body');
  if (!body || !wrap.closest('.modal--sheet')) return;
  const offset = wrap.getBoundingClientRect().top - body.getBoundingClientRect().top;
  if (offset > 4) body.scrollTop += offset - 4;
  const room = body.getBoundingClientRect().bottom - wrap.getBoundingClientRect().bottom - 13;
  // CSS 的上限（沒有鍵盤時照原本的高度），只在看得到的空間更小時往下夾
  list.style.removeProperty('max-height');
  const cssMax = Number.parseFloat(getComputedStyle(list).maxHeight) || Number.POSITIVE_INFINITY;
  const fit = Math.max(LIST_MIN, Math.floor(room));
  if (fit < cssMax) list.style.maxHeight = `${fit}px`;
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
  const wrap = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const mobile = useIsMobile();
  /** 手機：已經選好一檔又點回來，還沒打字 —— 多半是要換一檔，清單要給全部而不是只剩它自己 */
  const [fresh, setFresh] = useState(false);

  const q = value.trim();
  const hit = useMemo(() => stocks.find((s) => s.symbol === q) ?? null, [stocks, q]);
  // 不設上限：舊版賣出是一個列出**全部**持股的下拉，第 9 檔之後不能只靠打字才找得到。
  // 清單本身有最大高度、會捲動（上下鍵移動時把那一列捲進來）。
  const options = useMemo(() => {
    if (!q) return stocks;
    if (mobile && fresh && hit) return [hit, ...stocks.filter((s) => s !== hit)];
    const lower = q.toLowerCase();
    return stocks.filter((s) => s.symbol.toLowerCase().startsWith(lower) || s.name.toLowerCase().includes(lower));
  }, [stocks, q, mobile, fresh, hit]);

  const reopen = () => {
    setOpen(true);
    if (!mobile || open || !hit) return;
    setFresh(true);
    // 全選：直接打字就能取代，不用先退格四次
    input.current?.select();
  };

  const expanded = open && options.length > 0;
  const optionId = (i: number) => `${listId}-opt-${i}`;

  // aria-activedescendant 不會移動捲軸：上下鍵走到清單外的那一列時自己捲進來
  useEffect(() => {
    if (!expanded || active < 0) return;
    document.getElementById(`${listId}-opt-${active}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [expanded, active, listId]);

  // 彈出裡：打開時把清單放進看得到的那一截；鍵盤高度變了（visualViewport resize）再算一次
  useLayoutEffect(() => {
    const w = wrap.current;
    const l = list.current;
    if (!expanded || !w || !l) return;
    const fit = () => fitListInSheet(w, l);
    fit();
    const vv = window.visualViewport;
    vv?.addEventListener('resize', fit);
    return () => {
      vv?.removeEventListener('resize', fit);
      l.style.removeProperty('max-height');
    };
  }, [expanded]);

  const pick = (s: StockRow) => {
    onPick(s.symbol);
    setOpen(false);
    setActive(-1);
    // 手機：選完就到下一格（股數）。等清單收掉、數字帶進去再移
    if (mobile) {
      const form = input.current?.form;
      requestAnimationFrame(() => form?.querySelector<HTMLInputElement>('.rec-qty input')?.focus());
    }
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
    const px = `現價 ${holdingCurrencyPrice(hit.price, hit)}${hit.hasLivePrice ? '' : '（估）'}`;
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
      ref={wrap}
      className={cx('rec-stock', expanded && 'is-open', !hit && q && options.length === 0 && 'is-new')}
      onMouseDown={(e) => {
        // 點框裡任何地方（名稱、現價）都把焦點放進輸入框
        if (e.target !== input.current) {
          e.preventDefault();
          input.current?.focus();
          reopen();
        }
      }}
    >
      {mobile && (
        // 選到之前是放大鏡，選到之後換成那一檔的字牌（跟持股清單同一個顏色）
        <span className="mx-stock-lead" style={hit ? identityStyle(hit.symbol) : undefined} aria-hidden="true">
          {hit ? <Tile text={hit.symbol} color="var(--identity)" /> : <Icon name="search" />}
        </span>
      )}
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
          setFresh(false);
          setOpen(true);
          setActive(-1);
        }}
        onClick={reopen}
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

      {mobile && value && (
        <button
          type="button"
          className="mx-stock-clear"
          aria-label="清除股票"
          // 輸入框不失焦，鍵盤才不會收起來又彈出
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={() => {
            onChange('');
            setFresh(false);
            setOpen(true);
            input.current?.focus();
          }}
        >
          <Icon name="close" />
        </button>
      )}

      <ul ref={list} id={listId} role="listbox" aria-label="持股" className="rec-stock-list" hidden={!expanded}>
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
              {/* 選中的那一檔排第一，用勾跟其他的分開 */}
              {mobile && s === hit && <Icon name="check" className="mx-i tick" />}
              <span className="meta">
                {mode === 'sell' ? sheetLabel(s.shares) : holdingCurrencyPrice(s.price, s)}
              </span>
            </li>
          ))}
      </ul>
    </div>
  );
}
