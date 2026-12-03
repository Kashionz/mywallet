import { RANGES, type RangeId } from '../../../selectors/history';
import SegThumb from '../../../components/wb/SegThumb';

interface Props {
  value: RangeId;
  onChange: (next: RangeId) => void;
}

/** 走勢區間 30D／90D／1Y／ALL：選中的加粗 ＋ 主色底線（不是藥丸） */
export default function RangeTabs({ value, onChange }: Props) {
  return (
    <div className="ov-ranges" role="group" aria-label="走勢區間">
      {/* 選中的白底滑到新的區間（共用的分段滑片） */}
      <SegThumb activeSelector="button[aria-pressed='true']" dep={value} />
      {RANGES.map((r) => (
        <button key={r.id} type="button" aria-pressed={r.id === value} onClick={() => onChange(r.id)}>
          {r.label}
        </button>
      ))}
    </div>
  );
}
