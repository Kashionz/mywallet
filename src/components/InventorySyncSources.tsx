import type { ReactNode } from 'react';
import type { AccountProvider, Connection } from '../types';
import { Chips, Field } from './form';

export type InventorySyncSource = AccountProvider | 'binance';

/** 能同步台股庫存的券商與畫面上的名字（順序即 chip 順序） */
export const ACCOUNT_PROVIDER_LABELS: Record<AccountProvider, string> = { sinopac: '永豐', fubon: '富邦' };

interface Props {
  source: InventorySyncSource;
  connection?: Connection;
  disabled?: boolean;
  hint?: ReactNode;
  /** 有編輯權限時才提供跨來源切換；沒給就只顯示目前這一個 */
  onChange?: (source: InventorySyncSource) => void;
  /** 只列券商（遠端的股票庫存同步：幣安從自己的視窗切） */
  brokersOnly?: boolean;
}

type SourceState = 'ok' | 'off' | 'missing' | null;

/** 一家券商的連線狀態（chip 上的小點與下面那一行）；沒有連線資訊（幣安、舊後端）= null */
function stateOf(connection: Connection | undefined, value: InventorySyncSource): { state: SourceState; text: string } {
  if (value === 'binance') return { state: null, text: '' };
  const st = connection?.providers?.[value];
  if (!st) return { state: null, text: '' };
  if (!st.sdk_installed) return { state: 'missing', text: `${st.label}：SDK 未安裝，無法同步` };
  if (!st.logged_in) return { state: 'off', text: `${st.label}：${st.message || '未登入'}` };
  return { state: 'ok', text: `${st.label}：已登入` };
}

export default function InventorySyncSources({ source, connection, disabled, hint, onChange, brokersOnly }: Props) {
  const brokers = (Object.keys(ACCOUNT_PROVIDER_LABELS) as AccountProvider[]).map((value) => {
    const st = connection?.providers?.[value];
    const label = ACCOUNT_PROVIDER_LABELS[value];
    const { state } = stateOf(connection, value);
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
  const current = stateOf(connection, source);

  return (
    <Field
      label="同步來源"
      kind="group"
      hint={
        <>
          {current.state && (
            <span className={`sy-src-state is-${current.state}`}>
              <i className={`sy-src-dot is-${current.state}`} aria-hidden="true" />
              {current.text}
            </span>
          )}
          {hint}
        </>
      }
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
