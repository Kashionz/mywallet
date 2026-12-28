/**
 * 表單零件（記一筆、設定等 Modal 共用）。樣式在 styles.css 的
 * `/* ===== phase4:modal-core ===== *\/` 區塊，class 一律 `fm-` 開頭。
 */
export { default as Field, type FieldProps, type FieldControlProps } from './Field';
export {
  TextInput,
  NumberInput,
  Select,
  Textarea,
  type TextInputProps,
  type NumberInputProps,
  type SelectProps,
  type TextareaProps,
} from './inputs';
export { default as Chips, type ChipsProps, type ChipOption } from './Chips';
export { default as FormSegmented, type FormSegmentedProps, type SegmentOption } from './FormSegmented';
export { default as Tabs, TabPanel, tabId, panelId, type TabsProps, type TabItem, type TabPanelProps } from './Tabs';
export { default as SummaryBlock, type SummaryBlockProps } from './SummaryBlock';
export { default as Disclosure, type DisclosureProps } from './Disclosure';
export { default as SelectInput, type SelectInputProps } from './SelectInput';
export { default as DateInput, type DateInputProps } from './DateInput';
export { useFieldError, type FieldError } from './useFieldError';
export { useDirty } from './useDirty';
export { cx } from './cx';
