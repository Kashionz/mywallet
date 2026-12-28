import { MonthStepper } from '../../../components/wb/Stepper';
import { monthBounds, monthLabel, type FlowRow } from '../../../selectors/cashflow';
import { useFlowMonth } from '../../../state/flowMonth';

/**
 * 收支群組的月份切換「‹ 9 月 ›」：流水、分類、現金流（摘要列右側）共用同一個月。
 * 範圍是最早有紀錄的月 ～ 本月（或更晚有紀錄的月）。
 */
export default function FlowMonth({ flow }: { flow: readonly FlowRow[] | null }) {
  const [month, current, setMonth] = useFlowMonth();
  const bounds = monthBounds(flow ?? [], current);
  return (
    <MonthStepper className="fl-month" month={month} min={bounds.min} max={bounds.max} onChange={setMonth}>
      {monthLabel(month, current)}
    </MonthStepper>
  );
}
