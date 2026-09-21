import { money2, pct } from '../format';

const PALETTE = Array.from({ length: 8 }, (_, index) => `var(--chart-${index + 1})`);

interface Slice {
  name: string;
  amount: number;
}

interface Props {
  currency: string;
  slices: Slice[];
}

function pointAt(angle: number, radius: number) {
  const radians = ((angle - 90) * Math.PI) / 180;
  return {
    x: 100 + radius * Math.cos(radians),
    y: 100 + radius * Math.sin(radians),
  };
}

function wedgePath(startAngle: number, endAngle: number, radius = 88) {
  const start = pointAt(startAngle, radius);
  const end = pointAt(endAngle, radius);
  const largeArc = endAngle - startAngle > 180 ? 1 : 0;
  return `M 100 100 L ${start.x} ${start.y} A ${radius} ${radius} 0 ${largeArc} 1 ${end.x} ${end.y} Z`;
}

export default function ExpenseCategoryPie({ currency, slices }: Props) {
  const total = slices.reduce((sum, slice) => sum + slice.amount, 0);
  let angle = 0;

  const wedges = slices.map((slice, index) => {
    const share = total > 0 ? slice.amount / total : 0;
    const startAngle = angle;
    const endAngle = angle + share * 360;
    angle = endAngle;
    return { ...slice, share, startAngle, endAngle, color: PALETTE[index % PALETTE.length] };
  });

  return (
    <div className="expense-pie-layout">
      <div className="expense-pie">
        <svg viewBox="0 0 200 200" role="img" aria-label={`${currency} 消費分類圓餅圖，合計 ${money2(total)}`}>
          {wedges.length === 1
            ? <circle cx="100" cy="100" r="88" fill={wedges[0].color} />
            : wedges.map((slice) => <path
              key={slice.name}
              d={wedgePath(slice.startAngle, slice.endAngle)}
              fill={slice.color}
            >
              <title>{`${slice.name}：${money2(slice.amount)} ${currency}（${pct(slice.share * 100).replace('+', '')}）`}</title>
            </path>)}
        </svg>
        <div className="expense-pie-caption">
          <strong>{currency}</strong>
          <span>{money2(total)}</span>
        </div>
      </div>

      <div className="expense-pie-legend" aria-label="分類圖例">
        {wedges.map((slice) => <div className="expense-pie-legend-row" key={slice.name}>
          <span className="expense-pie-swatch" style={{ background: slice.color }} />
          <span className="expense-pie-name">{slice.name}</span>
          <strong>{money2(slice.amount)}</strong>
          <span>{pct(slice.share * 100).replace('+', '')}</span>
        </div>)}
      </div>
    </div>
  );
}
