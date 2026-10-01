import type { ReactNode } from 'react';
import type { Connection } from '../types';
import { Chips, Field } from './form';

export type InventorySyncSource = 'sinopac' | 'binance';

interface Props {
  source: InventorySyncSource;
  connection?: Connection;
  disabled?: boolean;
  hint?: ReactNode;
  /** 本機且有編輯權限時才提供跨來源切換；遠端只保留永豐 */
  onChange?: (source: InventorySyncSource) => void;
}

export default function InventorySyncSources({ source, connection, disabled, hint, onChange }: Props) {
  const sinopac = connection?.providers?.sinopac;
  const options = [
    {
      value: 'sinopac' as const,
      label: '永豐',
      disabled: sinopac ? !sinopac.sdk_installed : false,
      title: sinopac && !sinopac.sdk_installed ? '永豐：SDK 未安裝，無法同步' : sinopac?.message,
    },
    { value: 'binance' as const, label: '幣安現貨' },
  ].filter((option) => onChange || option.value === source);

  return (
    <Field label="同步來源" kind="group" hint={hint}>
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
