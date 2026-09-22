import { RANGES, type RangeId } from '../../../selectors/history';

interface Props {
  value: RangeId;
  onChange: (next: RangeId) => void;
}

/** 走勢區間 30D／90D／1Y／ALL：選中的加粗 ＋ 主色底線（不是藥丸） */
export default function RangeTabs({ value, onChange }: Props) {
  return (
    <div className="ov-ranges" role="group" aria-label="走勢區間">
      {RANGES.map((r) => (
        <button key={r.id} type="button" aria-pressed={r.id === value} onClick={() => onChange(r.id)}>
          {r.label}
        </button>
      ))}
    </div>
  );
}
