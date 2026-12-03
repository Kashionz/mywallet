import { describe, expect, it } from 'vitest';
import {
  ccyAmount,
  compactTwd,
  fixedNum,
  money,
  money2,
  pct,
  ratePct,
  ratioPct,
  sheetsDecimal,
  signed,
  signedPct,
  trimPct,
  twdMoney,
  twdPerShare,
  twdPrice,
  twdSigned,
  twdTradePrice,
} from '../format';

describe('ccyAmount：原幣金額，全 App 同一個規則', () => {
  it('台幣整數、顯示幣別', () => {
    expect(ccyAmount(18_000, 'TWD')).toBe('NT$18,000');
    expect(ccyAmount(-18_000, 'TWD', { signed: true })).toBe('−NT$18,000');
    expect(ccyAmount(1_500, '', { signed: true })).toBe('+NT$1,500');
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
    expect(ccyAmount(1500, 'TWD', { code: false })).toBe('1,500');
  });

  it('沒有數字 → —', () => {
    expect(ccyAmount(null, 'USD')).toBe('—');
    expect(ccyAmount(Number.NaN, 'TWD')).toBe('—');
  });
});

describe('負零與非有限數：四捨五入後是 0 的不帶號，Infinity 顯示「—」', () => {
  it('money / money2：-0、-0.4、-0.001 都是 0；負數用 U+2212', () => {
    expect(money(-0)).toBe('0');
    expect(money(-0.4)).toBe('0');
    expect(money(-1234)).toBe('−1,234');
    expect(money2(-0.001)).toBe('0.00');
    expect(money2(-12.5)).toBe('−12.50');
    expect(ccyAmount(-0, 'USD')).toBe('USD 0.00');
    expect(ccyAmount(-0.001, 'USD')).toBe('USD 0.00');
  });

  it('signed：正負號看四捨五入後的值，±0.5 對稱', () => {
    expect(signed(-0.5)).toBe('−1');
    expect(signed(0.5)).toBe('+1');
    expect(signed(-0.4)).toBe('0');
    expect(signed(-0)).toBe('0');
    expect(signed(-1300)).toBe('−1,300');
    expect(twdSigned(-1300)).toBe('−NT$1,300');
    expect(twdSigned(0)).toBe('NT$0');
    expect(twdMoney(-1300)).toBe('−NT$1,300');
  });

  it('台幣單價與每股股利保留各自的精度', () => {
    expect(twdPrice(188)).toBe('NT$188.00');
    expect(twdTradePrice(188.05)).toBe('NT$188.05');
    expect(twdTradePrice(188, true)).toBe('NT$188.00');
    expect(twdPerShare(7)).toBe('NT$7.00');
    expect(twdPerShare(null)).toBe('—');
  });

  it('pct / ratioPct：-0.004% 與 -0.0001 不會變成「−0.00%」「-0.0%」', () => {
    expect(pct(-0.004)).toBe('0.00%');
    expect(pct(-0.4)).toBe('−0.40%');
    expect(ratioPct(-0.0001)).toBe('0.0%');
    expect(ratioPct(-0.1)).toBe('−10.0%');
  });

  it('Infinity / -Infinity → —', () => {
    expect(pct(Infinity)).toBe('—');
    expect(ratioPct(Infinity)).toBe('—');
    expect(money(-Infinity)).toBe('—');
    expect(signed(Infinity)).toBe('—');
    expect(ccyAmount(Infinity, 'USD')).toBe('—');
  });

  it('統一格式化輔助：signedPct / ratePct / trimPct / fixedNum / sheetsDecimal / compactTwd', () => {
    expect(signedPct(86.44, 1)).toBe('+86.4%');
    expect(signedPct(-0.04, 1)).toBe('0.0%');
    expect(signedPct(-3.2, 1)).toBe('−3.2%');
    expect(ratePct(0.1426, 3)).toBe('0.143%');
    expect(ratePct(8, 1)).toBe('8.0%');
    expect(trimPct(15.0, 2)).toBe('15%');
    expect(trimPct(7.25, 2)).toBe('7.25%');
    expect(fixedNum(70, 1)).toBe('70.0');
    expect(sheetsDecimal(1250, 3)).toBe('1.250');
    expect(compactTwd(0)).toBe('0');
    expect(compactTwd(2_000_000)).toBe('200萬');
    expect(compactTwd(150_000_000)).toBe('1.5億');
    expect(compactTwd(null)).toBe('—');
  });
});
