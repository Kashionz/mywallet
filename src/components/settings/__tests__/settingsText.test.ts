import { describe, expect, it } from 'vitest';
import type { CloudStatus, ProviderStatus } from '../../../types';
import {
  cloudSummary,
  discountLabel,
  intervalOptions,
  providerRole,
  providerStatusText,
} from '../settingsText';

const provider = (over: Partial<ProviderStatus> = {}): ProviderStatus => ({
  provider: 'sinopac',
  label: '永豐金',
  sdk_installed: true,
  logged_in: false,
  message: '',
  accounts: [],
  ...over,
});

const cloud = (over: Partial<CloudStatus> = {}): CloudStatus => ({
  enabled: true,
  baseUrl: 'https://wallet.example.com',
  lastPushAt: 1_788_000_000,
  lastError: '',
  alert: false,
  ...over,
});

describe('providerRole：帳務永遠只走永豐，模式只決定行情由誰供應', () => {
  it.each([
    ['sinopac', 'auto', '帳務＋行情'],
    ['sinopac', 'sinopac', '帳務＋行情'],
    ['sinopac', 'fubon', '帳務'],
    ['fubon', 'auto', '行情備援'],
    ['fubon', 'fubon', '行情'],
    ['fubon', 'sinopac', '不使用'],
  ] as const)('%s／%s → %s', (code, mode, text) => {
    expect(providerRole(code, mode)).toBe(text);
  });
});

describe('providerStatusText', () => {
  it('設計稿的兩句：已登入的永豐、沒登入的富邦', () => {
    expect(providerStatusText(provider({ logged_in: true }), 'sinopac', 'auto')).toBe('已登入 · 帳務＋行情');
    expect(providerStatusText(provider({ provider: 'fubon' as never }), 'fubon', 'auto')).toBe('行情備援 · 未啟用');
  });

  it('沒裝 SDK 講出來（不是「未啟用」）', () => {
    expect(providerStatusText(provider({ sdk_installed: false }), 'fubon', 'auto')).toBe('行情備援 · 未安裝 SDK');
  });

  it('手機只剩一個詞：已登入或角色', () => {
    expect(providerStatusText(provider({ logged_in: true }), 'sinopac', 'auto', true)).toBe('已登入');
    expect(providerStatusText(provider(), 'fubon', 'auto', true)).toBe('行情備援');
  });

  it('還沒問到狀態 → null（畫面顯示讀取中）', () => {
    expect(providerStatusText(undefined, 'sinopac', 'auto')).toBeNull();
  });
});

describe('discountLabel：只是換個講法，不算費用', () => {
  it('0.28 → 2.8 折、0.6 → 6 折、0.65 → 6.5 折', () => {
    expect(discountLabel(0.28)).toBe('2.8 折');
    expect(discountLabel(0.6)).toBe('6 折');
    expect(discountLabel(0.65)).toBe('6.5 折');
  });

  it('1（沒有折扣）不寫成「10 折」；沒有值 → —', () => {
    expect(discountLabel(1)).toBe('無折扣');
    expect(discountLabel(undefined)).toBe('—');
    expect(discountLabel(0)).toBe('—');
  });
});

describe('cloudSummary', () => {
  it('沒啟用／舊後端沒有 cloud 欄位 → 未啟用', () => {
    expect(cloudSummary(undefined)).toEqual({ text: '未啟用', tone: 'off' });
    expect(cloudSummary(cloud({ enabled: false }))).toEqual({ text: '未啟用', tone: 'off' });
  });

  it('版本落後比推送失敗優先（後果是欄位會不見）', () => {
    const drift = { required: 3, actual: 2, message: '請部署' };
    expect(cloudSummary(cloud({ alert: true, schemaDrift: drift }))).toEqual({ text: '版本落後', tone: 'err' });
  });

  it('連續失敗 → err；短暫失敗 → warn；推過 → 正常；從沒推過 → warn', () => {
    expect(cloudSummary(cloud({ alert: true, lastError: 'x' })).text).toBe('連不上');
    expect(cloudSummary(cloud({ lastError: 'timeout' }))).toEqual({ text: '重新連線中', tone: 'warn' });
    expect(cloudSummary(cloud())).toEqual({ text: '正常', tone: 'ok' });
    expect(cloudSummary(cloud({ lastPushAt: null }))).toEqual({ text: '尚未推送', tone: 'warn' });
  });
});

describe('intervalOptions', () => {
  it('常用三個值；目前值在裡面就不重複', () => {
    expect(intervalOptions(1800)).toEqual([900, 1800, 3600]);
    expect(intervalOptions(null)).toEqual([900, 1800, 3600]);
  });

  it('config.ini 手寫的秒數也列出來（依大小排）', () => {
    expect(intervalOptions(60)).toEqual([60, 900, 1800, 3600]);
    expect(intervalOptions(7200)).toEqual([900, 1800, 3600, 7200]);
  });
});
