import { describe, expect, it } from 'vitest';
import { normalizeTransactionRef } from './transactionRef';

describe('normalizeTransactionRef', () => {
  it('converts Arabic-Indic and Persian digits', () => {
    expect(normalizeTransactionRef('٢٠٢٢٣٥٢٠١')).toBe('202235201');
    expect(normalizeTransactionRef('۲۰۲۲۳')).toBe('20223');
  });

  it('strips spaces, # and direction marks', () => {
    expect(normalizeTransactionRef(' #2022 3520 1 ')).toBe('202235201');
    expect(normalizeTransactionRef('‏202235201‎')).toBe('202235201');
  });

  it('trims punctuation at the ends but keeps inner characters', () => {
    expect(normalizeTransactionRef('.TXN_98765.')).toBe('TXN_98765');
    expect(normalizeTransactionRef('(TXN-1)')).toBe('TXN-1');
  });

  it('returns empty text for empty input', () => {
    expect(normalizeTransactionRef(null)).toBe('');
    expect(normalizeTransactionRef('  # ')).toBe('');
  });
});
