import { useCallback, useEffect, useState } from 'react';
import { formatSypAmount, getSypPerUsd, sypForUsd } from './rechargeCurrency';

/**
 * The currency the customer reads prices in (USD or SYP). One choice for the whole store:
 * picking SYP on the buy page also shows SYP on the top-up page and the cart, and it is remembered.
 * Balances and prices stay in USD underneath; SYP is a conversion at the store's Sam API rate.
 */
const STORAGE_KEY = 'echocore-display-currency';
const EVENT = 'echocore:display-currency';

function readStored() {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'SYP' ? 'SYP' : 'USD';
  } catch {
    return 'USD';
  }
}

export function formatUsdDisplay(value) {
  const num = Number.parseFloat(value);
  return `$${(Number.isFinite(num) ? num : 0).toFixed(2)}`;
}

export function formatSypDisplay(usd, rate, t = {}) {
  return `${formatSypAmount(sypForUsd(usd, rate))} ${t.currencySypUnit || 'SYP'}`;
}

export function useDisplayCurrency(paymentConfig = {}, t = {}) {
  const rate = getSypPerUsd(paymentConfig);
  const [stored, setStored] = useState(readStored);

  useEffect(() => {
    const sync = () => setStored(readStored());
    window.addEventListener(EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const setCurrency = useCallback((code) => {
    try {
      localStorage.setItem(STORAGE_KEY, code === 'SYP' ? 'SYP' : 'USD');
    } catch { /* private mode: still switch for this page */ }
    setStored(code === 'SYP' ? 'SYP' : 'USD');
    window.dispatchEvent(new Event(EVENT));
  }, []);

  const currency = stored === 'SYP' && rate ? 'SYP' : 'USD';
  const usd = (value) => formatUsdDisplay(value);
  const syp = (value) => (rate ? formatSypDisplay(value, rate, t) : '');

  return {
    rate,
    canSwitch: !!rate,
    currency,
    setCurrency,
    /** The amount in the chosen currency: the big number. */
    big: (value) => (currency === 'SYP' ? syp(value) : usd(value)),
    /** The same amount in the other currency, for the small line ('' when there is no rate). */
    other: (value) => (rate ? (currency === 'SYP' ? usd(value) : syp(value)) : ''),
    usd,
    syp,
    /** Converts an amount typed in the chosen currency back to USD (rounded to cents). */
    toUsd: (typed) => {
      const num = Number.parseFloat(typed);
      if (!Number.isFinite(num)) return 0;
      return currency === 'SYP' ? Math.round((num / rate) * 100) / 100 : Math.round(num * 100) / 100;
    },
  };
}
