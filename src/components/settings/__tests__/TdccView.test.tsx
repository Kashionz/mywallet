import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TdccView from '../TdccView';
import { api, ApiError, TIMEOUT_MESSAGE } from '../../../api';
import type { TdccStatus } from '../../../types';

const base: TdccStatus = {
  status: 'unconfigured',
  configured: false,
  hasSession: false,
  secretStoreAvailable: true,
  cryptoAvailable: true,
  awaitingOtp: false,
  otpChannel: null,
  otpExpiresAt: null,
  otpResendAvailableAt: null,
  lastSyncAt: null,
  lastErrorCode: null,
  lastError: null,
  lastErrorAt: null,
};

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('TdccView', () => {
  it('connect sends credentials once and clears the password field afterwards', async () => {
    const user = userEvent.setup();
    const awaiting: TdccStatus = { ...base, status: 'awaiting_otp', configured: true, awaitingOtp: true, otpChannel: 'email', otpExpiresAt: Date.now() / 1000 + 300, otpResendAvailableAt: Date.now() / 1000 + 60 };
    const connect = vi.spyOn(api, 'tdccConnect').mockResolvedValue(awaiting);
    const onChanged = vi.fn();
    render(<TdccView status={base} onChanged={onChanged} />);

    await user.type(screen.getByLabelText('身分證字號'), 'a123456789');
    const pw = screen.getByLabelText(/集保 e 存摺密碼/);
    await user.type(pw, 'secret');
    await user.click(screen.getByRole('button', { name: '連線並寄送驗證碼' }));

    await waitFor(() => expect(connect).toHaveBeenCalledWith('A123456789', 'secret'));
    expect(connect).toHaveBeenCalledTimes(1);
    expect(onChanged).toHaveBeenCalledWith(awaiting);
    expect((pw as HTMLInputElement).value).toBe('');
  });

  it('connect timeout stops loading, explains pending backend work, and clears password', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'tdccConnect').mockRejectedValue(new ApiError(TIMEOUT_MESSAGE));
    render(<TdccView status={base} onChanged={vi.fn()} />);

    await user.type(screen.getByLabelText('身分證字號'), 'a123456789');
    const pw = screen.getByLabelText(/集保 e 存摺密碼/);
    await user.type(pw, 'secret');
    await user.click(screen.getByRole('button', { name: '連線並寄送驗證碼' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('集保連線等待逾時'));
    expect(screen.getByRole('button', { name: '連線並寄送驗證碼' })).toBeEnabled();
    expect((pw as HTMLInputElement).value).toBe('');
  });

  it('reconnect with a stored identity asks only for the password', async () => {
    const user = userEvent.setup();
    const connect = vi.spyOn(api, 'tdccConnect').mockResolvedValue({ ...base, status: 'healthy', configured: true, hasSession: true });
    render(<TdccView status={{ ...base, status: 'needs_action', configured: true }} onChanged={vi.fn()} />);
    expect(screen.queryByLabelText('身分證字號')).toBeNull();
    await user.type(screen.getByLabelText(/集保 e 存摺密碼/), 'secret');
    await user.click(screen.getByRole('button', { name: '登入集保' }));
    await waitFor(() => expect(connect).toHaveBeenCalledWith('', 'secret'));
  });

  it('can switch to a different ID number', async () => {
    const user = userEvent.setup();
    const connect = vi.spyOn(api, 'tdccConnect').mockResolvedValue({ ...base, status: 'healthy', configured: true, hasSession: true });
    render(<TdccView status={{ ...base, status: 'needs_action', configured: true }} onChanged={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: '更換身分證字號' }));
    await user.type(screen.getByLabelText('身分證字號'), 'b123456789');
    await user.type(screen.getByLabelText(/集保 e 存摺密碼/), 'secret');
    await user.click(screen.getByRole('button', { name: '登入集保' }));
    await waitFor(() => expect(connect).toHaveBeenCalledWith('B123456789', 'secret'));
  });

  it('otp step: resend is disabled during cooldown and submit sends the code', async () => {
    const user = userEvent.setup();
    const awaiting: TdccStatus = { ...base, status: 'awaiting_otp', configured: true, awaitingOtp: true, otpChannel: 'email', otpExpiresAt: Date.now() / 1000 + 300, otpResendAvailableAt: Date.now() / 1000 + 45 };
    const otp = vi.spyOn(api, 'tdccOtp').mockResolvedValue({ ...base, status: 'healthy', configured: true, hasSession: true });
    render(<TdccView status={awaiting} onChanged={vi.fn()} />);

    expect(screen.getByRole('button', { name: /重新寄送（/ })).toBeDisabled();
    await user.type(screen.getByLabelText('驗證碼'), '123456');
    await user.click(screen.getByRole('button', { name: '送出驗證碼' }));
    await waitFor(() => expect(otp).toHaveBeenCalledWith('123456'));
  });

  it('healthy: offers logout and forget-device, never shows identifiers', () => {
    render(<TdccView status={{ ...base, status: 'healthy', configured: true, hasSession: true, lastSyncAt: Date.now() / 1000 - 60 }} onChanged={vi.fn()} />);
    expect(screen.getByRole('button', { name: '登出' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '中斷並忘記這台裝置' })).toBeInTheDocument();
    expect(screen.queryByLabelText('身分證字號')).toBeNull();
  });

  it('missing cryptography blocks the connect button with an explanation', () => {
    render(<TdccView status={{ ...base, cryptoAvailable: false }} onChanged={vi.fn()} />);
    expect(screen.getByRole('button', { name: '連線並寄送驗證碼' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent(/cryptography/);
  });
});
