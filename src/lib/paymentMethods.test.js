import { describe, expect, it } from 'vitest';
import {
  buildPaymentMethods,
  getOrderPaymentMethodLabel,
  getTopupMethods,
  getUsdtExplorerUrl,
  getUsdtNetworks,
  hasAnyTopupReady,
  isPaymentMethodReady,
  isValidUsdtAddress,
  isValidUsdtHash,
  normalizeUsdtHash,
} from './paymentMethods';

const sam = { walletMode: 'api', shamcash: true, samShamcashApiReady: true };
const usdt = { usdtManual: true, usdtAddresses: { TRC20: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE' } };
const HEX = 'a'.repeat(64);

describe('top-up methods', () => {
  it('offers ShamCash only through Sam API', () => {
    expect(isPaymentMethodReady('ShamCash', sam)).toBe(true);
    expect(isPaymentMethodReady('ShamCash', { ...sam, walletMode: 'manual' })).toBe(false);
    expect(isPaymentMethodReady('ShamCash', { ...sam, samShamcashApiReady: false })).toBe(false);
  });

  it('offers USDT only when switched on with an address', () => {
    expect(isPaymentMethodReady('USDT', usdt)).toBe(true);
    expect(isPaymentMethodReady('USDT', { ...usdt, usdtManual: false })).toBe(false);
    expect(isPaymentMethodReady('USDT', { usdtManual: true, usdtAddresses: {} })).toBe(false);
    expect(getUsdtNetworks({ usdtAddresses: { BEP20: ' 0xabc ', TRC20: '' } })).toEqual([{ id: 'BEP20', address: '0xabc' }]);
  });

  it('never offers Binance, Syriatel or the old manual ShamCash', () => {
    const cfg = { ...sam, ...usdt, binance: true, syriatel: true, shamcashManualFallback: true };
    expect(getTopupMethods({}, cfg).map((m) => m.id)).toEqual(['ShamCash', 'USDT']);
    expect(isPaymentMethodReady('binance', cfg)).toBe(false);
    expect(isPaymentMethodReady('ShamCashManual', cfg)).toBe(false);
  });

  it('checkout offers balance plus a top-up only when one is ready', () => {
    expect(buildPaymentMethods({}, 'en', sam, { isCheckout: true, includeBalance: true, currentBalance: 5 }).map((m) => m.id))
      .toEqual(['balance', 'WalletRecharge']);
    expect(buildPaymentMethods({}, 'en', {}, { isCheckout: true, includeBalance: true }).map((m) => m.id))
      .toEqual(['balance']);
    expect(hasAnyTopupReady({})).toBe(false);
  });

  it('keeps readable labels for past orders', () => {
    expect(getOrderPaymentMethodLabel('binance')).toBe('Binance Pay');
    expect(getOrderPaymentMethodLabel('ShamCashManual')).toBe('ShamCash (manual)');
    expect(getOrderPaymentMethodLabel('USDT', { topupUsdtName: 'USDT' })).toBe('USDT');
  });
});

describe('USDT hashes and addresses', () => {
  it('normalises like the server', () => {
    expect(normalizeUsdtHash('TRC20', ` 0x${HEX.toUpperCase()} `)).toBe(HEX);
    expect(normalizeUsdtHash('BEP20', HEX)).toBe(`0x${HEX}`);
  });

  it('validates per network', () => {
    expect(isValidUsdtHash('TRC20', HEX)).toBe(true);
    expect(isValidUsdtHash('BEP20', HEX)).toBe(true);
    expect(isValidUsdtHash('TRC20', 'abc')).toBe(false);
    expect(isValidUsdtHash('ERC20', HEX)).toBe(false);
    expect(isValidUsdtAddress('TRC20', 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE')).toBe(true);
    expect(isValidUsdtAddress('BEP20', '0x' + '1'.repeat(40))).toBe(true);
    expect(isValidUsdtAddress('BEP20', 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE')).toBe(false);
  });

  it('links to the right explorer', () => {
    expect(getUsdtExplorerUrl('TRC20', HEX)).toBe(`https://tronscan.org/#/transaction/${HEX}`);
    expect(getUsdtExplorerUrl('BEP20', HEX)).toBe(`https://bscscan.com/tx/0x${HEX}`);
    expect(getUsdtExplorerUrl('BEP20', '')).toBeNull();
  });
});
