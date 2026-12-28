import type { ReactNode } from 'react';
import type { AccountProvider, Connection } from '../types';
import { useIsMobile } from '../hooks/useMediaQuery';
import { Chips, Field } from './form';
import { SourceChips } from './sync/SyncKitMobile';

export type InventorySyncSource = AccountProvider | 'binance';

/** 能同步台股庫存的券商與畫面上的名字（順序即 chip 順序） */
export const ACCOUNT_PROVIDER_LABELS: Record<AccountProvider, string> = { sinopac: '永豐', fubon: '富邦' };

interface Props {
  source: InventorySyncSource;
  connection?: Connection;
  disabled?: boolean;
  /** 手機：正在套用。查詢中還是可以換來源，套用中不行 */
  applying?: boolean;
  hint?: ReactNode;
  /** 有編輯權限時才提供跨來源切換；沒給就只顯示目前這一個 */
  onChange?: (source: InventorySyncSource) => void;
  /** 只列券商（遠端的股票庫存同步：幣安從自己的視窗切） */
  brokersOnly?: boolean;
}

type SourceState = 'ok' | 'off' | 'missing' | null;

/**
 * 一家券商的連線狀態，只畫成 chip 上的小點（滑過有 title）；不在下面另外寫一行
 * 「富邦：尚未登入」—— 查詢失敗時狀態列會講清楚要先登入。沒有連線資訊（幣安、舊後端）= null
 */
function stateOf(connection: Connection | undefined, value: InventorySyncSource): SourceState {
  if (value === 'binance') return null;
  const st = connection?.providers?.[value];
  if (!st) return null;
  if (!st.sdk_installed) return 'missing';
  if (!st.logged_in) return 'off';
  return 'ok';
}

export default function InventorySyncSources({ source, connection, disabled, applying, hint, onChange, brokersOnly }: Props) {
  const mobile = useIsMobile();
  const brokers = (Object.keys(ACCOUNT_PROVIDER_LABELS) as AccountProvider[]).map((value) => {
    const st = connection?.providers?.[value];
    const label = ACCOUNT_PROVIDER_LABELS[value];
    const state = stateOf(connection, value);
    return {
      value,
      // 小點只是視覺提示；無障礙名稱維持券商名（狀態由下面那一行講）
      label: (
        <span className="sy-src">
          {state && <i className={`sy-src-dot is-${state}`} aria-hidden="true" />}
          {label}
        </span>
      ),
      ariaLabel: label,
      disabled: st ? !st.sdk_installed : false,
      title: st && !st.sdk_installed ? `${label}：SDK 未安裝，無法同步` : st?.message,
    };
  });
  const options = [...brokers, ...(brokersOnly ? [] : [{ value: 'binance' as const, label: '幣安現貨' }])].filter(
    (option) => onChange || option.value === source,
  );

  // 手機不寫欄名：標題就是「同步庫存」，一排券商名不會看錯，差異清單因此早一截出現
  if (mobile) {
    return (
      <SourceChips<InventorySyncSource>
        label="同步來源"
        options={options}
        value={source}
        blocked={applying}
        onChange={(next) => onChange?.(next)}
      />
    );
  }

  return (
    <Field
      label="同步來源"
      kind="group"
      hint={hint}
    >
      <Chips<InventorySyncSource>
        options={options}
        value={source}
        disabled={disabled}
        onChange={(next) => {
          if (next) onChange?.(next);
        }}
      />
    </Field>
  );
}
