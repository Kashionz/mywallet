import { useId, type CSSProperties, type ReactNode } from 'react';

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  display: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
}

/**
 * 有標題列（左欄名、右目前值）的滑桿，可帶一行說明。軌道左段是主色（`--fill`）。
 * 樣式在 styles.css 的 `.sim-slider`。
 */
export default function RangeSlider({ label, value, min, max, step, onChange, display, hint, disabled }: SliderProps) {
  const id = useId();
  const fill = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <div className="sim-slider">
      <div className="sim-slider-top">
        <label htmlFor={id}>{label}</label>
        <span className="num">{display}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        style={{ '--fill': `${fill}%` } as CSSProperties}
        onChange={(e) => onChange(Number(e.currentTarget.value))}
      />
      {hint && <small className="sim-slider-hint">{hint}</small>}
    </div>
  );
}
