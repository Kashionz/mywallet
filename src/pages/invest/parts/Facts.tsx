import type { Fact } from '../../../selectors/trades';

const valueClass = (f: Fact) =>
  [f.text ? 'txt' : 'num', f.tone && f.tone !== 'flat' ? f.tone : ''].filter(Boolean).join(' ');

/** 桌機展開列：一排「標籤 值」，值等寬（文字類除外） */
export function FactStrip({ facts }: { facts: readonly Fact[] }) {
  return (
    <div className="iv-facts">
      {facts.map((f) => (
        <span key={f.key} className={`iv-fact${f.key === 'note' ? ' note' : ''}`}>
          <span className="k">{f.label}</span>
          <b className={valueClass(f)}>{f.value}</b>
        </span>
      ))}
    </div>
  );
}
