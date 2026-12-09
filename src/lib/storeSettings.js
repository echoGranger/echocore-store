import { supabase } from './supabase';
import { STORE_SETTINGS_CLIENT_SELECT, stripStoreSecrets } from './storeSecrets';

const DEFAULT_SETTINGS = {
  id: 1,
  shamcash_enabled: false,
  shamcash_api_base_url: 'https://api.shamcash-api.com/v1',
  shamcash_api_token: '',
  shamcash_account_id: '',
  shamcash_merchant_name: 'ECHOCORE Store',
  shamcash_qr_image_url: '',
  shamcash_pay_code: '',
  shamcash_manual_fallback: false,
  syriatel_enabled: false,
  syriatel_qr_image_url: '',
  syriatel_pay_code: '',
  mastercard_enabled: false,
  theme: {},
  home_layout: [],
};

export async function fetchPaymentMethods() {
  const { data, error } = await supabase.rpc('get_payment_methods');
  if (error) {
    console.error('get_payment_methods:', error);
    return { shamcash: true, mastercard: false, shamcashMerchantName: 'ECHOCORE Store', g2bulkCatalogOnly: true };
  }
  return data || { shamcash: false, mastercard: false };
}

export async function fetchStoreSettings() {
  const { data, error } = await supabase
    .from('store_settings')
    .select(STORE_SETTINGS_CLIENT_SELECT)
    .eq('id', 1)
    .maybeSingle();

  if (error) {
    if (error.message?.includes('store_settings') || error.code === 'PGRST205') {
      throw new Error('Run setup_store_settings.sql in Supabase SQL Editor first.');
    }
    if (error.message?.includes('theme') || error.message?.includes('home_layout')) {
      throw new Error('Run setup_store_settings.sql in Supabase SQL Editor to enable store settings.');
    }
    throw error;
  }

  // Never surface API keys / tokens in the browser (use edge secrets + masked admin RPCs)
  return stripStoreSecrets({ ...DEFAULT_SETTINGS, ...data, shamcash_api_token: '' });
}

export async function saveStoreSettings(settings) {
  let existing = DEFAULT_SETTINGS;
  try {
    existing = await fetchStoreSettings();
  } catch {
    // table may not exist yet during first-time setup
  }

  const payload = {
    id: 1,
    shamcash_enabled: settings.shamcash_enabled ?? existing.shamcash_enabled ?? DEFAULT_SETTINGS.shamcash_enabled,
    shamcash_api_base_url: (settings.shamcash_api_base_url ?? existing.shamcash_api_base_url ?? DEFAULT_SETTINGS.shamcash_api_base_url).replace(/\/$/, ''),
    shamcash_account_id: settings.shamcash_account_id !== undefined
      ? (settings.shamcash_account_id?.trim() || null)
      : (existing.shamcash_account_id?.trim() || null),
    shamcash_merchant_name: (settings.shamcash_merchant_name ?? existing.shamcash_merchant_name ?? DEFAULT_SETTINGS.shamcash_merchant_name).trim() || 'ECHOCORE Store',
    shamcash_qr_image_url: settings.shamcash_qr_image_url !== undefined
      ? (settings.shamcash_qr_image_url?.trim() || null)
      : (existing.shamcash_qr_image_url?.trim() || null),
    shamcash_pay_code: settings.shamcash_pay_code !== undefined
      ? (settings.shamcash_pay_code?.trim() || null)
      : (existing.shamcash_pay_code?.trim() || null),
    shamcash_manual_fallback: settings.shamcash_manual_fallback ?? existing.shamcash_manual_fallback ?? DEFAULT_SETTINGS.shamcash_manual_fallback,
    syriatel_enabled: settings.syriatel_enabled ?? existing.syriatel_enabled ?? DEFAULT_SETTINGS.syriatel_enabled,
    syriatel_qr_image_url: settings.syriatel_qr_image_url !== undefined
      ? (settings.syriatel_qr_image_url?.trim() || null)
      : (existing.syriatel_qr_image_url?.trim() || null),
    syriatel_pay_code: settings.syriatel_pay_code !== undefined
      ? (settings.syriatel_pay_code?.trim() || null)
      : (existing.syriatel_pay_code?.trim() || null),
    mastercard_enabled: settings.mastercard_enabled ?? existing.mastercard_enabled ?? DEFAULT_SETTINGS.mastercard_enabled,
    theme: settings.theme !== undefined ? (settings.theme || {}) : (existing.theme || {}),
    home_layout: settings.home_layout !== undefined ? (settings.home_layout || []) : (existing.home_layout || []),
    updated_at: new Date().toISOString(),
  };

  // Token is never re-read into the client. Only write when admin pastes a new non-empty value
  // (omit field otherwise so existing DB secret is preserved).
  const nextToken = settings.shamcash_api_token;
  if (nextToken !== undefined && nextToken !== null && String(nextToken).trim()) {
    payload.shamcash_api_token = String(nextToken).trim();
  }

  const { data, error } = await supabase
    .from('store_settings')
    .upsert(payload, { onConflict: 'id' })
    .select(STORE_SETTINGS_CLIENT_SELECT)
    .single();

  if (error) throw error;
  return stripStoreSecrets({ ...data, shamcash_api_token: '' });
}

/**
 * Manual USDT settings live in their own query: until the USDT migration is applied the columns
 * don't exist, and the rest of the settings must keep loading. Returns null when unavailable.
 */
export async function fetchUsdtSettings() {
  const { data, error } = await supabase
    .from('store_settings')
    .select('usdt_manual_enabled,usdt_trc20_address,usdt_bep20_address')
    .eq('id', 1)
    .maybeSingle();
  if (error) return null;
  return {
    enabled: !!data?.usdt_manual_enabled,
    TRC20: data?.usdt_trc20_address || '',
    BEP20: data?.usdt_bep20_address || '',
  };
}

export async function saveUsdtSettings({ enabled, TRC20, BEP20 }) {
  const { data, error } = await supabase
    .from('store_settings')
    .update({
      usdt_manual_enabled: !!enabled,
      usdt_trc20_address: String(TRC20 || '').trim() || null,
      usdt_bep20_address: String(BEP20 || '').trim() || null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', 1)
    .select('usdt_manual_enabled,usdt_trc20_address,usdt_bep20_address')
    .single();
  if (error) throw error;
  return {
    enabled: !!data.usdt_manual_enabled,
    TRC20: data.usdt_trc20_address || '',
    BEP20: data.usdt_bep20_address || '',
  };
}
