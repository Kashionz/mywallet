import { describe, expect, it } from 'vitest';
import { ccyAmount } from '../format';

describe('ccyAmount：原幣金額，全 App 同一個規則', () => {
  it('台幣整數、不寫幣別', () => {
    expect(ccyAmount(18_000, 'TWD')).toBe('18,000');
    expect(ccyAmount(-18_000, 'TWD', { signed: true })).toBe('−18,000');
    expect(ccyAmount(1_500, '', { signed: true })).toBe('+1,500');
  });

  it('外幣兩位小數、前面寫幣別', () => {
    expect(ccyAmount(12.5, 'USD')).toBe('USD 12.50');
    expect(ccyAmount(-12.5, 'usd', { signed: true })).toBe('USD −12.50');
    expect(ccyAmount(1234.56, 'USD', { signed: true })).toBe('USD +1,234.56');
    expect(ccyAmount(0.001, 'USD', { signed: true })).toBe('USD 0.00');
  });

  it('code: false 不寫幣別（畫面上已經講了是哪個幣別）', () => {
    expect(ccyAmount(-12.5, 'USD', { signed: true, code: false })).toBe('−12.50');
    expect(ccyAmount(12.5, 'USD', { code: false })).toBe('12.50');
  });

  it('沒有數字 → —', () => {
    expect(ccyAmount(null, 'USD')).toBe('—');
    expect(ccyAmount(Number.NaN, 'TWD')).toBe('—');
  });
});
