interface Props {
  checked: boolean;
  /** 無障礙名稱，例如「薪資 啟用狀態」 */
  label: string;
  /** 開關右邊的字；預設 啟用／停用 */
  onText?: string;
  offText?: string;
  /** 省略 = 唯讀（只顯示狀態） */
  onChange?: (next: boolean) => void;
  disabled?: boolean;
  title?: string;
}

/** 34×19 的開關，右邊跟著「啟用／停用」。role=switch。 */
export default function Switch({
  checked,
  label,
  onText = '啟用',
  offText = '停用',
  onChange,
  disabled = false,
  title,
}: Props) {
  const readOnly = !onChange;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="wb-switch"
      disabled={disabled || readOnly}
      data-readonly={readOnly || undefined}
      title={title}
      onClick={() => onChange?.(!checked)}
    >
      <span className="track" aria-hidden="true">
        <span className="knob" />
      </span>
      <span className="txt">{checked ? onText : offText}</span>
    </button>
  );
}
