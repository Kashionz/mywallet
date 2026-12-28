import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Expense, ExpenseKind } from '../../types';
import { Chips, Disclosure, Field, FormSegmented, Select, Textarea, TextInput, useDirty } from '../form';
import { CATEGORY_CHIP_MAX, CURRENCIES, NOTE_MAX } from '../modals/constants';
import { CurrencyAmount, FormError } from '../modals/parts';
import { Cells, DateCell, StageAmount, fitOneLine } from '../modals/mobile';
import { useIsMobile } from '../../hooks/useMediaQuery';
import CategoryGrid from './CategoryGrid';
import type { FormState } from './TradeForm';
import { groupDigits, localToday, num, topMerchants } from './recordUtils';

/** 分類下拉裡「自己打一個」那一個選項的值 */
const NEW_CATEGORY = '__new__';

/**
 * 單筆收入的建議分類。支出分類（餐飲、房租…）套不上「賣掉舊筆電」。
 * 這份不進「管理分類」：那份清單是消費用的。清單外的名字仍可用「＋」只記在這一筆。
 */
const INCOME_CATEGORIES = ['物品出售', '薪資', '租金', '年金', '津貼', '其他'];

interface Props {
  formId: string;
  /** 有值 = 編輯這一筆 */
  row?: Expense | null;
  /**
   * 消費分類（expense_categories.json；「管理分類」維護的那份）。
   * **null = 支出流水帳還沒讀到（讀取中或讀取失敗）**，不是「沒有分類」——
   * 那時分類欄講狀態、給重試，不擺一排空的 chips。
   */
  categories: string[] | null;
  /** 分類讀取失敗的訊息（categories 是 null 時才有意義） */
  categoriesError?: string;
  /** 重抓支出流水帳（分類清單跟著它回來） */
  onRetryCategories?: () => void;
  /** 最近的消費，用來挑「對象」的常用 chips */
  expenses: readonly Expense[];
  autoFocus?: boolean;
  /** `opts.addCategory`：分類是用「＋」新打的消費分類，存檔時一併加進分類清單 */
  onSave: (payload: Record<string, unknown>, opts?: { addCategory?: boolean }) => Promise<void>;
  onState: (state: FormState) => void;
}

/**
 * 記一筆 › 收支（也是「編輯消費／編輯收入」的表單）。
 *
 * 同一張表單用最上面的「支出／收入」分方向。收入是單筆進帳（賣掉東西、臨時一筆），
 * 不是固定收入的每月確認。兩種都不動現金。
 *
 * 版面（2026-12 改版，桌機手機同一份）：支出／收入 → 金額（26px 大輸入，獨佔一列）
 * → 項目 → 分類 chips → 對象 chips → 日期 → 「更多」（備註）。日期跟金額不是同一件事，
 * 不並排；預設今天，放在填完主要內容之後。
 * 消費流水帳**沒有帳戶欄位、也不動現金**，所以設計稿的「付款帳戶」那排換成
 * 「對象」（商家）：最近最常用的 4 個 ＋ 自由輸入（已核可的偏離）。
 * 分類的「＋」打開一格輸入框記一個清單外的分類；消費存檔時一併加進分類清單（收入的分類是固定的，不加）。
 * 幣別收在金額欄左邊，備註收在「更多」。
 *
 * 手機是另一個排法（同一份狀態與檢查）：方向 → 置中的超大金額 → 分類圖示格 →
 * 一張白面放項目／對象／日期／備註。分類不管幾個都是圖示格，不換下拉。
 */
export default function ExpenseForm({
  formId,
  row,
  categories,
  categoriesError = '',
  onRetryCategories,
  expenses,
  autoFocus,
  onSave,
  onState,
}: Props) {
  const [kind, setKind] = useState<ExpenseKind>(row?.kind === 'income' ? 'income' : 'expense');
  const [date, setDate] = useState(row?.date ?? localToday());
  const [title, setTitle] = useState(row?.title ?? '');
  const [category, setCategory] = useState(row?.category ?? '');
  const [adding, setAdding] = useState(false);
  const [newCategory, setNewCategory] = useState('');
  const [merchant, setMerchant] = useState(row?.merchant ?? '');
  const [currency, setCurrency] = useState(row?.currency ?? 'TWD');
  const [amount, setAmount] = useState(row?.amount ? groupDigits(String(row.amount)) : '');
  const [note, setNote] = useState(row?.note ?? '');
  const [busy, setBusy] = useState(false);
  // `field` 有值 = 這則錯誤屬於某一格（畫在那一格下面、順便掛 aria-invalid）；
  // 空字串 = 整張表單的錯（送出失敗），畫在最下面。
  const [error, setError] = useState<{ field: string; message: string } | null>(null);

  const mobile = useIsMobile();
  const income = kind === 'income';
  const noun = income ? '收入' : '消費';
  const categoryOptions = useMemo(() => {
    const base = income ? INCOME_CATEGORIES : (categories ?? []);
    // 編輯時把這一筆自己的分類留在清單裡（例如清單外的「外食」）。換了方向就不要把
    // 餐飲留在收入分類、或把物品出售留在消費分類裡。
    const own = row && (row.kind === 'income' ? 'income' : 'expense') === kind ? row.category : '';
    return Array.from(new Set([...base, own].map((v) => v.trim()).filter(Boolean)));
  }, [categories, income, kind, row]);
  const categoriesPending = categories === null;
  // 還沒選過就是清單第一個（分類清單可能比表單晚到，所以不在 useState 裡定死）
  const pickedCategory = category || categoryOptions[0] || '';
  const effectiveCategory = adding ? newCategory.trim() : pickedCategory;

  const merchants = useMemo(() => {
    const top = topMerchants(expenses.filter((item) => (item.kind === 'income' ? 'income' : 'expense') === kind), 4);
    // 手機只留一列放得下的：折成兩三行的話，選填的「對象」會變成整張表單最高的一格
    return mobile ? fitOneLine(top, window.innerWidth - 64) : top;
  }, [expenses, kind, mobile]);
  const merchantIsChip = merchants.includes(merchant.trim());

  const errorFor = (field: string) => (error?.field === field ? error.message : undefined);
  /** 改動某一格就把那一格的錯誤收掉（別的格子的留著） */
  const clear = (field: string) => setError((cur) => (cur?.field === field ? null : cur));
  const fail = (field: string, message: string) => setError({ field, message });

  const dirty = useDirty([title, amount, merchant, note, newCategory]);
  useEffect(() => {
    onState({ canSubmit: !busy, busy, dirty });
  }, [busy, dirty, onState]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const value = num(amount);
    // 手機照畫面由上到下檢查：金額是最上面那一格，先講項目的話要按兩次才看完
    if (mobile && !(value > 0)) return fail('amount', `${noun}金額必須大於 0`);
    if (!date) return fail('date', `請選擇${noun}日期`);
    if (!title.trim()) return fail('title', `請輸入${noun}項目`);
    if (!(value > 0)) return fail('amount', `${noun}金額必須大於 0`);
    // 打開了「其他分類」卻沒打字：以前會悄悄送出「其他」，把使用者剛剛選的那個
    // 分類換掉。寧可擋下來問一次，也不要在流水帳裡寫一個他沒選過的分類。
    if (adding && !newCategory.trim()) return fail('category', '請填新分類名稱，或點一顆分類');
    // 分類清單還沒讀到：不能叫人「選或新增」一個多半已經存在的分類
    if (!income && !effectiveCategory && categoriesPending) {
      return fail(
        'category',
        categoriesError
          ? '分類清單讀取失敗，請按「重試」，或用「＋」填這一筆的分類'
          : '分類清單還在讀取中，請稍候，或用「＋」填這一筆的分類',
      );
    }
    if (!effectiveCategory) return fail('category', '請選擇或新增一個分類');
    setBusy(true);
    setError(null);
    try {
      await onSave({
        kind,
        date,
        title: title.trim(),
        category: effectiveCategory,
        merchant: merchant.trim(),
        currency,
        amount: value,
        note: note.trim(),
      }, { addCategory: adding && !income });
    } catch (e2) {
      setError({ field: '', message: e2 instanceof Error ? e2.message : '儲存失敗' });
    } finally {
      setBusy(false);
    }
  };

  const dateField = (
    <Field label="日期" error={errorFor('date')} className="rx-half">
      <TextInput
        type="date"
        mono
        value={date}
        onChange={(e) => {
          setDate(e.target.value);
          clear('date');
        }}
      />
    </Field>
  );

  const amountField = (
    <Field label="金額" error={errorFor('amount')}>
      <CurrencyAmount
        big
        amount={amount}
        onAmount={(v) => {
          setAmount(v);
          clear('amount');
        }}
        currency={currency}
        onCurrency={setCurrency}
        currencies={CURRENCIES}
        autoFocus={autoFocus}
      />
    </Field>
  );

  const changeKind = (next: ExpenseKind) => {
    setKind(next);
    setCategory(row && (row.kind === 'income' ? 'income' : 'expense') === next ? row.category : '');
    setAdding(false);
    setNewCategory('');
    clear('category');
  };

  const kindField = (
    <Field label="收支" kind="group" className="rx-side">
      <FormSegmented<ExpenseKind>
        options={[
          { value: 'expense', label: '支出' },
          { value: 'income', label: '收入' },
        ]}
        value={kind}
        onChange={changeKind}
      />
    </Field>
  );

  const titleField = (
    <Field label="項目" error={errorFor('title')}>
      <TextInput
        value={title}
        onChange={(e) => {
          setTitle(e.target.value);
          clear('title');
        }}
        placeholder={income ? '例如：舊筆電' : '例如：晚餐 · 拉麵'}
      />
    </Field>
  );

  const categoryProps = {
    options: categoryOptions,
    value: pickedCategory,
    onPick: (v: string) => {
      setCategory(v);
      setAdding(false);
      setNewCategory('');
      clear('category');
    },
    adding,
    onAdding: (on: boolean) => {
      setAdding(on);
      clear('category');
    },
    newCategory,
    onNewCategory: (v: string) => {
      setNewCategory(v);
      clear('category');
    },
    error: errorFor('category'),
  };
  const customHint = income ? '只用在這一筆。' : undefined;
  const categoryStatus =
    !income && categoriesPending ? (
      categoriesError ? (
        <span className="rec-cat-status err" role="alert">
          分類讀取失敗：{categoriesError}
          {onRetryCategories && (
            <>
              {' '}
              <button type="button" className="fm-link" onClick={onRetryCategories}>
                重試
              </button>
            </>
          )}
        </span>
      ) : (
        <span className="rec-cat-status" role="status">
          讀取分類中…
        </span>
      )
    ) : undefined;

  const merchantField = (
    <Field label="對象" kind="group" className={mobile ? 'mx-party' : 'rec-field-chips'}>
      <Chips
        variant="accent2"
        deselectable
        options={merchants.map((m) => ({ value: m, label: m }))}
        value={merchantIsChip ? merchant.trim() : ''}
        onChange={(v) => setMerchant(v)}
      >
        <TextInput
          className="rec-inline-input"
          aria-label="其他對象"
          value={merchantIsChip ? '' : merchant}
          onChange={(e) => setMerchant(e.target.value)}
          placeholder={merchants.length ? '其他對象' : income ? '買家、管道；可留空' : '商家、收款人；可留空'}
        />
      </Chips>
    </Field>
  );

  const noteBlock = (
    <Disclosure summary={note.trim() ? '備註（已填）' : '備註'} defaultOpen={Boolean(row?.note)}>
      <Field label="備註" aside={<span className="num">{note.length} / {NOTE_MAX}</span>}>
        <Textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="補充保固、用途或其他細節…"
          rows={3}
          maxLength={NOTE_MAX}
        />
      </Field>
    </Disclosure>
  );

  const formError = <FormError>{error && !error.field ? error.message : ''}</FormError>;

  if (mobile) {
    return (
      <form id={formId} className="rec-form mx-spend" onSubmit={submit} noValidate aria-label={income ? '收入' : '消費'}>
        {kindField}
        <StageAmount
          label="金額"
          error={errorFor('amount')}
          amount={amount}
          onAmount={(v) => {
            setAmount(v);
            clear('amount');
          }}
          currency={currency}
          onCurrency={setCurrency}
          currencies={CURRENCIES}
          autoFocus={autoFocus}
        />
        <CategoryGrid
          {...categoryProps}
          order={income ? INCOME_CATEGORIES : (categories ?? [])}
          income={income}
          hint={adding ? (customHint ?? '存檔時會一併加進分類清單，下次記帳就能直接點選。') : categoryStatus}
        />
        <Cells>
          {titleField}
          {merchantField}
          <DateCell
            value={date}
            error={errorFor('date')}
            onChange={(v) => {
              setDate(v);
              clear('date');
            }}
          />
          {noteBlock}
        </Cells>
        {formError}
      </form>
    );
  }

  return (
    <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label={income ? '收入' : '消費'}>
      {kindField}

      {/* 方向先選，避免一筆賣掉的東西被記成消費；金額是唯一的大輸入框 */}
      {amountField}
      {titleField}
      <CategoryField {...categoryProps} customHint={customHint} status={categoryStatus} />
      {merchantField}
      {dateField}
      {noteBlock}
      {formError}
    </form>
  );
}

interface CategoryProps {
  options: readonly string[];
  /** 目前選中的清單內分類 */
  value: string;
  onPick: (value: string) => void;
  /** 正在自己打一個清單外的分類 */
  adding: boolean;
  onAdding: (on: boolean) => void;
  newCategory: string;
  onNewCategory: (value: string) => void;
  error?: ReactNode;
  /** 分類清單還沒讀到時的那一行（讀取中／讀取失敗 ＋ 重試）；清單到了就是 undefined */
  status?: ReactNode;
  /** 正在自己打分類時的說明。收入不導去消費的「管理分類」。 */
  customHint?: string;
}

/**
 * 分類欄：清單短的時候是 chips ＋「＋」，長的時候換成下拉。
 *
 * 分類是使用者自己維護的一份清單，**全新安裝的預設值就有 20 個**
 * （`backend/expense_logic.DEFAULT_CATEGORIES`）—— 全攤成 chips 會在手機上排成
 * 六列、吃掉三分之一的內容區。門檻跟固定收入的分類欄同一個常數。
 *
 * 兩種模式都留著「自己打一個」：下拉多一個尾巴選項，chips 是那顆「＋」。
 * 進了自由輸入一定要有回得去的路（× 或 Esc）—— 只靠 `title` 屬性寫「點任一個分類
 * 可收回」在觸控上等於沒寫。
 */
function CategoryField({
  options,
  value,
  onPick,
  adding,
  onAdding,
  newCategory,
  onNewCategory,
  error,
  status,
  customHint,
}: CategoryProps) {
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (adding) input.current?.focus();
  }, [adding]);

  const cancel = () => {
    onAdding(false);
    onNewCategory('');
  };

  const hint = adding ? (customHint ?? '存檔時會一併加進分類清單，下次記帳就能直接點選。') : status;

  // 分類多到改用下拉時，新分類是一整格輸入框（跟下拉同寬同高）；
  // 只有接在 chips 後面時才用膠囊形的小輸入框。放在直排的 Field 裡用膠囊樣式，
  // flex-basis 會變成高度，整格被撐成一個圓。
  const inList = options.length > CATEGORY_CHIP_MAX;
  const newInput = (
    <TextInput
      ref={input}
      className={inList ? undefined : 'rec-inline-input'}
      aria-label="新分類名稱"
      value={newCategory}
      onChange={(e) => onNewCategory(e.target.value)}
      placeholder={inList ? '輸入分類名稱' : '新分類'}
      onKeyDown={(e) => {
        // Esc 先收掉這格輸入，不要一路冒泡上去關掉整個記一筆
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          cancel();
        }
      }}
    />
  );

  if (inList) {
    if (adding) {
      return (
        <Field
          label="分類"
          hint={hint}
          error={error}
          aside={
            <button type="button" className="fm-link" onClick={cancel}>
              改從清單選
            </button>
          }
        >
          {newInput}
        </Field>
      );
    }
    return (
      <Field label="分類" hint={hint} error={error}>
        <Select
          value={value}
          onChange={(e) => {
            if (e.target.value === NEW_CATEGORY) onAdding(true);
            else onPick(e.target.value);
          }}
        >
          {options.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
          <option value={NEW_CATEGORY}>＋ 其他分類…</option>
        </Select>
      </Field>
    );
  }

  return (
    <Field label="分類" kind="group" className="rec-field-chips" hint={hint} error={error}>
      <Chips
        options={options.map((c) => ({ value: c, label: c }))}
        value={adding ? '' : value}
        onChange={(v) => {
          if (!v) return;
          onPick(v);
        }}
      >
        {adding ? (
          <>
            {newInput}
            <button
              type="button"
              className="fm-chip fm-chip-add"
              aria-label="取消新分類"
              title="取消新分類，改回從清單選"
              onClick={cancel}
            >
              ×
            </button>
          </>
        ) : (
          <button
            type="button"
            className="fm-chip fm-chip-add"
            aria-label="其他分類"
            title="清單外的分類"
            onClick={() => onAdding(true)}
          >
            ＋
          </button>
        )}
      </Chips>
    </Field>
  );
}
