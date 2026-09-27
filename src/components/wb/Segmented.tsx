import SegThumb from './SegThumb';

interface Option<T extends string> {
  value: T;
  label: string;
}

interface Props<T extends string> {
  options: readonly Option<T>[];
  value: T;
  onChange: (value: T) => void;
  /** 'sm'：卡片標題列裡的小藥丸；'lg'：hero 旁邊的 */
  size?: 'sm' | 'lg';
  label: string;
}

/** 藥丸組 segmented：底 .06、選中白底加一點陰影 */
export default function Segmented<T extends string>({ options, value, onChange, size = 'sm', label }: Props<T>) {
  return (
    <div className={`wb-seg ${size}`} role="group" aria-label={label}>
      <SegThumb activeSelector='[aria-pressed="true"]' dep={value} />
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
