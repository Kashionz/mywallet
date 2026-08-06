import { money } from '../../format';
import AnimatedNumber from '../AnimatedNumber';

interface Props {
  total: number;
  busy: boolean;
  onRefresh: () => void;
  onSettings?: () => void;
  alert?: boolean;
}

export default function MobileTopBar({
  total,
  busy,
  onRefresh,
  onSettings,
  alert = false,
}: Props) {
  return (
    <header className="mobile-top">
      <div className="mobile-top-total" title={`總資產 TWD ${money(total)}`}>
        <span className="l">總資產</span>
        <span className="v">
          <AnimatedNumber value={total} />
        </span>
      </div>
      <div className="mobile-top-actions">
        <button
          type="button"
          className="btn ghost icon"
          title="重新整理"
          aria-label="重新整理"
          disabled={busy}
          onClick={onRefresh}
        >
          ⟳
        </button>
        {onSettings && (
          <button
            type="button"
            className="btn ghost icon mobile-top-settings"
            title="設定"
            aria-label="設定"
            onClick={onSettings}
          >
            ⚙
            {alert && <span className="dot-alert" aria-hidden="true" />}
          </button>
        )}
      </div>
    </header>
  );
}
