import { CircleDollarSign, Wallet, WalletCards } from 'lucide-react';

/**
 * Customers pay in two ways:
 *  - from their balance (every purchase is a balance purchase);
 *  - by topping the balance up: ShamCash through Sam API (automatic), or a manual USDT transfer an admin approves.
 * Older methods (Syriatel, manual ShamCash, Binance Pay) only remain as labels for past orders and requests.
 */

/** Wallets paid through a Sam API invoice. */
export const MANUAL_WALLET_METHODS = ['ShamCash', 'SyriatelCash'];
/** Top-ups an admin approves by hand after checking the customer's proof. */
export const MANUAL_APPROVAL_METHODS = ['USDT', 'ShamCashManual'];
export const USDT_NETWORKS = ['TRC20', 'BEP20'];

export const PAYMENT_METHOD_DEFS = {
  balance: {
    id: 'balance',
    icon: WalletCards,
    color: 'text-emerald-400',
    nameKey: 'payFromBalance',
  },
  ShamCash: {
    id: 'ShamCash',
    icon: Wallet,
    logoSrc: '/shamcash-logo.svg',
    color: 'text-green-500',
    nameKey: 'shamCash',
    descKey: 'topupShamcashDesc',
  },
  USDT: {
    id: 'USDT',
    icon: CircleDollarSign,
    logoSrc: '/usdt-logo.svg',
    color: 'text-emerald-400',
    nameKey: 'topupUsdtName',
    descKey: 'topupUsdtDesc',
  },
  WalletRecharge: {
    id: 'WalletRecharge',
    icon: Wallet,
    color: 'text-green-500',
    nameKey: 'walletRechargeTitle',
    descKey: 'walletRechargeDesc',
  },
};

export function getWalletMode(paymentConfig = {}) {
  return paymentConfig.walletMode === 'api' ? 'api' : 'manual';
}

export function isApiWalletMode(paymentConfig = {}) {
  return getWalletMode(paymentConfig) === 'api';
}

export function isManualWalletMethod(methodId) {
  return MANUAL_WALLET_METHODS.includes(methodId);
}

export function isManualApprovalMethod(methodId) {
  return MANUAL_APPROVAL_METHODS.includes(methodId);
}

export function isApiWalletMethod(methodId, paymentConfig = {}) {
  return isManualWalletMethod(methodId) && isApiWalletMode(paymentConfig);
}

/** USDT networks the store has an address for: [{ id: 'TRC20', address }]. */
export function getUsdtNetworks(paymentConfig = {}) {
  const addresses = paymentConfig.usdtAddresses || {};
  return USDT_NETWORKS
    .filter((id) => typeof addresses[id] === 'string' && addresses[id].trim())
    .map((id) => ({ id, address: addresses[id].trim() }));
}

export function isPaymentMethodReady(methodId, paymentConfig = {}) {
  if (methodId === 'balance' || methodId === 'WalletRecharge') return true;
  if (methodId === 'ShamCash') {
    return paymentConfig.shamcash !== false
      && isApiWalletMode(paymentConfig)
      && !!paymentConfig.samShamcashApiReady;
  }
  if (methodId === 'USDT') {
    return !!paymentConfig.usdtManual && getUsdtNetworks(paymentConfig).length > 0;
  }
  return false;
}

export function hasAnyTopupReady(paymentConfig = {}) {
  return isPaymentMethodReady('ShamCash', paymentConfig) || isPaymentMethodReady('USDT', paymentConfig);
}

/** Back-compat name used by older views. */
export const hasAnyManualWalletReady = hasAnyTopupReady;

/** Ways to top up the balance, in display order. Unready methods are left out. */
export function getTopupMethods(t = {}, paymentConfig = {}) {
  return ['ShamCash', 'USDT']
    .filter((id) => isPaymentMethodReady(id, paymentConfig))
    .map((id) => {
      const def = PAYMENT_METHOD_DEFS[id];
      return { ...def, name: t[def.nameKey] || id, desc: t[def.descKey] || '' };
    });
}

/**
 * Checkout choices: pay from balance, or top up first. Kept for the cart checkout,
 * which still renders a method list.
 */
export function buildPaymentMethods(t = {}, _lang, paymentConfig = {}, options = {}) {
  const { includeBalance = false, currentBalance = 0, isCheckout = false } = options;
  if (!isCheckout) return getTopupMethods(t, paymentConfig);

  const methods = [];
  if (includeBalance) {
    const def = PAYMENT_METHOD_DEFS.balance;
    methods.push({ ...def, name: t[def.nameKey] || 'Balance', disabled: currentBalance <= 0 });
  }
  if (hasAnyTopupReady(paymentConfig)) {
    const def = PAYMENT_METHOD_DEFS.WalletRecharge;
    methods.push({ ...def, name: t[def.nameKey] || 'Top up', desc: t[def.descKey] || '', disabled: false });
  }
  return methods;
}

export function getDefaultPaymentMethod(methods = []) {
  const usable = methods.filter((m) => !m.disabled && !m.comingSoon);
  return (usable.find((m) => m.id === 'ShamCash') || usable[0])?.id || 'ShamCash';
}

/**
 * Human-readable payment method for admin/profile lists (never raw "balance").
 */
export function getOrderPaymentMethodLabel(method, t = {}) {
  const id = String(method || '').trim();
  if (!id) return '—';
  const lower = id.toLowerCase();
  if (id === 'balance') return t.adminOrdersPaymentBalance || t.payFromBalance || t.balance || 'Balance';
  if (id === 'admin_gift') return t.orderPaymentGift || t.adminGiftTitle || 'Admin gift';
  if (id === 'ShamCashManual') return t.shamcashManualMethod || 'ShamCash (manual)';
  if (lower === 'shamcash') return t.adminOrdersPaymentShamcash || t.shamCash || 'ShamCash';
  if (lower === 'syriatelcash') return t.adminOrdersPaymentSyriatel || t.syriatelCash || 'Syriatel Cash';
  if (lower === 'usdt') return t.topupUsdtName || 'USDT';
  if (lower === 'binance') return 'Binance Pay';
  if (lower === 'mastercard') return t.mastercard || 'Card';
  const def = PAYMENT_METHOD_DEFS[id];
  if (def?.nameKey && t[def.nameKey]) return t[def.nameKey];
  return id;
}

/** Block-explorer link for a USDT transaction hash, or null. */
export function getUsdtExplorerUrl(network, hash) {
  const value = String(hash || '').trim();
  if (!value) return null;
  if (network === 'TRC20') return `https://tronscan.org/#/transaction/${value.replace(/^0x/i, '')}`;
  if (network === 'BEP20') return `https://bscscan.com/tx/${/^0x/i.test(value) ? value : `0x${value}`}`;
  return null;
}

/** Same normalisation as the server: no spaces, lower case, BEP20 with 0x, TRC20 without. */
export function normalizeUsdtHash(network, value) {
  let hash = String(value || '').replace(/\s+/g, '').toLowerCase();
  if (!hash) return '';
  if (network === 'TRC20') hash = hash.replace(/^0x/, '');
  if (network === 'BEP20' && /^[0-9a-f]{64}$/.test(hash)) hash = `0x${hash}`;
  return hash;
}

export function isValidUsdtHash(network, value) {
  const hash = normalizeUsdtHash(network, value);
  if (network === 'TRC20') return /^[0-9a-f]{64}$/.test(hash);
  if (network === 'BEP20') return /^0x[0-9a-f]{64}$/.test(hash);
  return false;
}

export function isValidUsdtAddress(network, value) {
  const address = String(value || '').trim();
  if (network === 'TRC20') return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address);
  if (network === 'BEP20') return /^0x[0-9a-fA-F]{40}$/.test(address);
  return false;
}
