import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Profile, ProfilePatch } from '../types';

const profile = vi.fn<() => Promise<Profile>>();
const setProfile = vi.fn<(patch: ProfilePatch) => Promise<Profile>>();

vi.mock('../api', async (importActual) => {
  const actual = await importActual<typeof import('../api')>();
  return { ...actual, api: { profile: () => profile(), setProfile: (p: ProfilePatch) => setProfile(p) } };
});

const { ApiError } = await import('../api');
const { NAME_DEBOUNCE_MS, REFRESH_MS, startProfileSync } = await import('../profileSync');
const dn = await import('../displayName');

const IMG = 'data:image/jpeg;base64,AAAA';
const IMG2 = 'data:image/jpeg;base64,BBBB';
const server = (p: Partial<Profile>): Profile => ({ displayName: '', avatar: '', updatedAt: null, ...p });
const flush = () => vi.advanceTimersByTimeAsync(0);

let stop: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  dn.resetDisplayNameForTests();
  dn.applyServerProfile({ avatar: '' });
  profile.mockReset();
  setProfile.mockReset();
  setProfile.mockImplementation(async (p) => server({ ...p, updatedAt: 't-push' }));
});

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
});

describe('profileSync', () => {
  it('套用後端那份（另一台電腦改的）', async () => {
    profile.mockResolvedValue(server({ displayName: '小明', avatar: IMG, updatedAt: 't1' }));
    stop = startProfileSync();
    await flush();
    expect(dn.getLocalProfile()).toEqual({ displayName: '小明', avatar: IMG });
    expect(setProfile).not.toHaveBeenCalled();
  });

  it('後端從沒設定過：把這台電腦的推上去', async () => {
    dn.setDisplayName('家裡的帳本');
    dn.setAvatar(IMG);
    profile.mockResolvedValue(server({}));
    stop = startProfileSync();
    await flush();
    expect(setProfile).toHaveBeenCalledWith({ displayName: '家裡的帳本', avatar: IMG });
  });

  it('改名稱：停手才推一次，換頭貼馬上推', async () => {
    profile.mockResolvedValue(server({ updatedAt: 't1' }));
    stop = startProfileSync();
    await flush();
    dn.setDisplayName('小');
    dn.setDisplayName('小明 ');
    await vi.advanceTimersByTimeAsync(NAME_DEBOUNCE_MS - 1);
    expect(setProfile).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(setProfile).toHaveBeenCalledTimes(1);
    expect(setProfile).toHaveBeenLastCalledWith({ displayName: '小明' });

    dn.setAvatar(IMG);
    await flush();
    expect(setProfile).toHaveBeenLastCalledWith({ avatar: IMG });
    dn.removeAvatar();
    await flush();
    expect(setProfile).toHaveBeenLastCalledWith({ avatar: '' });
  });

  it('推不上去（離線）就留著，下次整理再推；不拿後端的蓋掉', async () => {
    profile.mockResolvedValue(server({ avatar: IMG2, updatedAt: 't1' }));
    stop = startProfileSync();
    await flush();
    setProfile.mockRejectedValueOnce(new ApiError('無法連線到後端'));
    dn.setAvatar(IMG);
    await flush();
    expect(dn.getLocalProfile().avatar).toBe(IMG);

    profile.mockResolvedValue(server({ avatar: IMG2, updatedAt: 't2' }));
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(setProfile).toHaveBeenLastCalledWith({ avatar: IMG });
    expect(dn.getLocalProfile().avatar).toBe(IMG);
  });

  it('後端說資料不對（4xx）或舊版沒有這支（404）：不重送', async () => {
    profile.mockResolvedValue(server({ updatedAt: 't1' }));
    stop = startProfileSync();
    await flush();
    setProfile.mockRejectedValueOnce(new ApiError('頭貼格式不對', 400));
    dn.setAvatar(IMG);
    await flush();
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(setProfile).toHaveBeenCalledTimes(1);
  });

  it('後端那份沒變就不動；變了才寫回來', async () => {
    profile.mockResolvedValue(server({ displayName: 'A', updatedAt: 't1' }));
    stop = startProfileSync();
    await flush();
    dn.applyServerProfile({ displayName: '本機暫時的' });
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(dn.getLocalProfile().displayName).toBe('本機暫時的');

    profile.mockResolvedValue(server({ displayName: 'B', updatedAt: 't2' }));
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(dn.getLocalProfile().displayName).toBe('B');
  });

  it('後端連不上：畫面照樣用這台電腦的', async () => {
    dn.setDisplayName('離線也在');
    profile.mockRejectedValue(new ApiError('無法連線到後端'));
    stop = startProfileSync();
    await flush();
    expect(dn.getLocalProfile().displayName).toBe('離線也在');
    expect(setProfile).not.toHaveBeenCalled();
  });
});
