import type { LiabilityKind } from '../types';

const LABEL: Record<LiabilityKind, string> = {
  card: '信用卡',
  loan: '貸款',
};

interface Props {
  kind: LiabilityKind;
  /** 表單分段鈕用較大一點 */
  size?: 'sm' | 'md';
}

/**
 * 負債種類標籤。信用卡／貸款用不同色區分，方便掃表。
 * 不用 --up / --down（那是台股漲跌慣例）。不加圖示。
 */
export default function LiabilityKindBadge({ kind, size = 'sm' }: Props) {
  return (
    <span className={`kind-badge kind-${kind} kind-${size}`}>{LABEL[kind]}</span>
  );
}

export { LABEL as LIABILITY_KIND_LABEL };
