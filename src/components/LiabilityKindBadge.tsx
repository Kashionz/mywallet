import type { LiabilityKind } from '../types';

const LABEL: Record<LiabilityKind, string> = {
  card: '信用卡',
  loan: '貸款',
};

/** 卡片：橫向卡片外框 */
function IconCard() {
  return (
    <svg
      className="kind-ico"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2.5" y="5.5" width="19" height="13" rx="2.5" />
      <path d="M2.5 10h19" />
      <path d="M6.5 14.5h4" />
    </svg>
  );
}

/** 貸款：文件＋線條，與卡片造型區隔 */
function IconLoan() {
  return (
    <svg
      className="kind-ico"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M7 3.5h7.5L19 8v12.5H7z" />
      <path d="M14.5 3.5V8H19" />
      <path d="M10 12.5h6" />
      <path d="M10 16h4" />
    </svg>
  );
}

interface Props {
  kind: LiabilityKind;
  /** 表單分段鈕用較大一點 */
  size?: 'sm' | 'md';
}

/**
 * 負債種類標籤。信用卡／貸款用不同色與圖示，方便掃表。
 * 不用 --up / --down（那是台股漲跌慣例）。
 */
export default function LiabilityKindBadge({ kind, size = 'sm' }: Props) {
  return (
    <span className={`kind-badge kind-${kind} kind-${size}`}>
      {kind === 'card' ? <IconCard /> : <IconLoan />}
      <span className="kind-label">{LABEL[kind]}</span>
    </span>
  );
}

export { LABEL as LIABILITY_KIND_LABEL };
