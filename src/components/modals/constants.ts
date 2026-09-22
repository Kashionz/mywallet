/**
 * Modal 表單共用的常數。
 *
 * 階段 4 由三條平行的 track 同時寫，同一份幣別清單在五個檔案各抄了一次、
 * 備註上限也是 —— 之後加一個幣別就得記得改五個地方。放這裡一份。
 */

/** 幣別下拉的選項（現金、負債、消費、固定收支共用） */
export const CURRENCIES = ['TWD', 'JPY', 'USD', 'EUR', 'CNY', 'HKD', 'GBP', 'AUD'] as const;

/** 備註欄的字數上限 */
export const NOTE_MAX = 300;

/**
 * 分類 chips 幾個以內用 chips、再多就換原生下拉。
 *
 * 跟帳戶／負債的 `CHIP_MAX`（6）分開：分類是使用者自己維護的一份清單，
 * 全新安裝的預設值就有 20 個，比帳戶容易爆。
 */
export const CATEGORY_CHIP_MAX = 8;
