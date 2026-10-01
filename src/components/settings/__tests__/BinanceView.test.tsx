import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { api } from '../../../api';
import BinanceView, { type BinanceFormState } from '../BinanceView';

function renderView(onChanged: (configured: boolean) => void) {
  function Host() {
    const [state, setState] = useState<BinanceFormState>({ busy: false, canSubmit: false });
    return <>
      <BinanceView formId="binance-test" onState={setState} onChanged={onChanged} />
      <button type="submit" form="binance-test" disabled={!state.canSubmit}>儲存</button>
    </>;
  }
  return render(<Host />);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('幣安金鑰設定', () => {
  it('可更換已設定的金鑰，成功後清空輸入，不查詢餘額', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'binanceStatus').mockResolvedValue({ configured: true });
    const save = vi.spyOn(api, 'binanceCredentials').mockResolvedValue({ configured: true });
    const plan = vi.spyOn(api, 'binancePlan');
    const changed = vi.fn();
    renderView(changed);
    await screen.findByText('已設定');
    expect(screen.getByLabelText('API Key')).toHaveValue('');
    expect(screen.getByLabelText('Secret Key')).toHaveValue('');
    await user.type(screen.getByLabelText('API Key'), ' EXAMPLE_KEY ');
    await user.type(screen.getByLabelText('Secret Key'), ' EXAMPLE_SECRET ');
    await user.click(screen.getByRole('button', { name: '儲存' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith('EXAMPLE_KEY', 'EXAMPLE_SECRET'));
    expect(await screen.findByRole('status')).toHaveTextContent('已儲存幣安 API Key');
    expect(screen.getByLabelText('API Key')).toHaveValue('');
    expect(screen.getByLabelText('Secret Key')).toHaveValue('');
    expect(changed).toHaveBeenCalledWith(true);
    expect(plan).not.toHaveBeenCalled();
  });

  it('儲存失敗顯示錯誤，保留輸入且不自動重送', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'binanceStatus').mockResolvedValue({ configured: false });
    const save = vi.spyOn(api, 'binanceCredentials').mockRejectedValue(new Error('本機設定無法儲存'));
    const changed = vi.fn();
    renderView(changed);
    await screen.findByText('尚未設定');
    await user.type(screen.getByLabelText('API Key'), 'EXAMPLE_KEY');
    await user.type(screen.getByLabelText('Secret Key'), 'EXAMPLE_SECRET');
    await user.click(screen.getByRole('button', { name: '儲存' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('本機設定無法儲存');
    expect(screen.getByLabelText('API Key')).toHaveValue('EXAMPLE_KEY');
    expect(save).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
  });
});
