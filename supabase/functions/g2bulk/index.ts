import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { parseG2BulkGameMeta, parseRegionFromText } from './regionMeta.ts';
import {
  formatCatalogueOfferName,
  resolvePointsName,
} from './gameCurrency.ts';
import { normalizeRoundStep, priceFromCost, resolveSyncedPrice } from './markupPricing.ts';
import { fulfillmentGate } from './orderGate.ts';
import {
  loadIgdbAutoCoverConfig,
  maybeApplyIgdbAutoCover,
} from './igdbCover.ts';

const G2BULK_BASE = 'https://api.g2bulk.com/v1';
/** G2Bulk docs: poll every 2–5 s. Median top-up time can be ~3 min — do not hard-fail on short waits. */
const G2BULK_POLL_INTERVAL_MS = 3_000;
/** Stay under typical edge wall-clock; if still pending, leave order as fulfilling for a later retry. */
const G2BULK_POLL_TIMEOUT_MS = 40_000;
const SKIP_GAME_CODES = new Set(['test', 'demo', 'sandbox']);
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-g2bulk-cron-secret',
};

function isCronAuthorized(req: Request): boolean {
  const secret = Deno.env.get('G2BULK_CRON_SECRET')?.trim();
  const header = req.headers.get('x-g2bulk-cron-secret')?.trim();
  return !!(secret && header && timingSafeEqualStr(secret, header));
}

function timingSafeEqualStr(a: string, b: string) {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

// Exact match against this function's own service-role secret only. Every
// internal caller (crons, sam-api, scripts) sends SUPABASE_SERVICE_ROLE_KEY.
// Never decode an unverified JWT payload here: its signature is not checked,
// so `{"role":"service_role"}` would be trivially forgeable.
function isServiceRoleAuthorized(req: Request, _supabaseUrl: string) {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return false;
  const envServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim();
  return !!envServiceKey && timingSafeEqualStr(token, envServiceKey);
}

type Json = Record<string, unknown>;

function jsonResponse(body: Json, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

/** True when URL looks like an admin upload (Supabase storage), not G2Bulk CDN. */
function looksLikeCustomStoreImage(url: unknown): boolean {
  const s = String(url || '').trim();
  if (!s) return false;
  if (/g2bulk/i.test(s)) return false;
  return /\/storage\/v1\/object\//i.test(s)
    || /product-images/i.test(s)
    || /supabase\.co/i.test(s);
}

/**
 * Update game on sync: always refresh catalog metadata; never overwrite
 * admin-locked cover (image_url) or logo when image_custom / logo_custom.
 */
async function updateGamePreservingCustomImages(
  serviceClient: ReturnType<typeof createClient>,
  gameId: string,
  gameRow: Record<string, unknown>,
) {
  const { data: existing } = await serviceClient
    .from('games')
    .select('image_url, logo_url, image_custom, logo_custom')
    .eq('id', gameId)
    .maybeSingle();

  const row = { ...gameRow };
  const imageLocked = !!(existing as { image_custom?: boolean } | null)?.image_custom
    || looksLikeCustomStoreImage((existing as { image_url?: string } | null)?.image_url);
  const logoLocked = !!(existing as { logo_custom?: boolean } | null)?.logo_custom
    || looksLikeCustomStoreImage((existing as { logo_url?: string } | null)?.logo_url);

  if (imageLocked) {
    delete row.image_url;
  }
  if (logoLocked) {
    delete row.logo_url;
  }

  // If columns exist and we detected custom URL without flag, heal the flag
  if (imageLocked && !(existing as { image_custom?: boolean } | null)?.image_custom) {
    row.image_custom = true;
  }
  if (logoLocked && !(existing as { logo_custom?: boolean } | null)?.logo_custom) {
    row.logo_custom = true;
  }

  const { error } = await serviceClient.from('games').update(row).eq('id', gameId);
  return error;
}

/**
 * Update offer on sync: always refresh cost/metadata; reprice only when
 * pricing_mode is auto/margin (or missing). fixed + is_sale keep customer price.
 * Admin custom offer/sale images are never overwritten.
 */
async function updateOfferPreservingPricing(
  serviceClient: ReturnType<typeof createClient>,
  offerId: string,
  offerRow: Record<string, unknown>,
  storeMarkupPercent: number,
  roundStep: number = 0,
  prefetchedExisting: Record<string, unknown> | null = null,
) {
  let existing = prefetchedExisting;
  if (!existing) {
    const { data } = await serviceClient
      .from('offers')
      .select('is_sale, pricing_mode, pricing_margin_percent, price, image_url, sale_image_url, image_custom, sale_image_custom')
      .eq('id', offerId)
      .maybeSingle();
    existing = (data as Record<string, unknown> | null) ?? null;
  }

  const row = { ...offerRow };
  // Never overwrite admin pricing policy from catalog sync.
  delete row.pricing_mode;
  delete row.pricing_margin_percent;

  const cost = Number(offerRow.g2bulk_cost_usd);
  const resolved = resolveSyncedPrice(
    existing,
    Number.isFinite(cost) ? cost : 0,
    storeMarkupPercent,
    roundStep,
  );

  if (resolved.preservePrice) {
    delete row.price;
  } else {
    row.price = resolved.price;
  }

  // Preserve admin-set pack / sale images
  const imageLocked = !!(existing as { image_custom?: boolean } | null)?.image_custom
    || looksLikeCustomStoreImage((existing as { image_url?: string } | null)?.image_url);
  const saleImageLocked = !!(existing as { sale_image_custom?: boolean } | null)?.sale_image_custom
    || !!(existing as { sale_image_url?: string } | null)?.sale_image_url;

  if (imageLocked) delete row.image_url;
  if (saleImageLocked) delete row.sale_image_url;
  // Never invent sale_image from sync
  delete row.sale_image_url;

  const { error } = await serviceClient.from('offers').update(row).eq('id', offerId);
  return error;
}

/** @deprecated name kept for call-site searchability during deploy */
async function updateOfferPreservingSale(
  serviceClient: ReturnType<typeof createClient>,
  offerId: string,
  offerRow: Record<string, unknown>,
  storeMarkupPercent = 15,
  roundStep = 0,
  prefetchedExisting: Record<string, unknown> | null = null,
) {
  return updateOfferPreservingPricing(serviceClient, offerId, offerRow, storeMarkupPercent, roundStep, prefetchedExisting);
}

async function readJson(req: Request) {
  try {
    return await req.json();
  } catch {
    return {};
  }
}

async function g2bulkFetch(
  apiKey: string,
  path: string,
  init: RequestInit = {},
  idempotencyKey?: string,
  timeoutMs = 12000,
) {
  const headers = new Headers(init.headers);
  headers.set('X-API-Key', apiKey);
  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (idempotencyKey) {
    headers.set('X-Idempotency-Key', idempotencyKey);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  try {
    res = await fetch(`${G2BULK_BASE}${path}`, { ...init, headers, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  let data: Json = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  return { res, data };
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function resolveApiKeyRaw(serviceClient: ReturnType<typeof createClient>) {
  const { data } = await serviceClient
    .from('store_settings')
    .select('g2bulk_api_key')
    .eq('id', 1)
    .maybeSingle();

  const dbKey = (data?.g2bulk_api_key as string | null)?.trim() || null;
  if (dbKey) return dbKey;

  return Deno.env.get('G2BULK_API_KEY')?.trim() || null;
}

async function loadStoreSettingsRow(serviceClient: ReturnType<typeof createClient>) {
  const { data, error } = await serviceClient
    .from('store_settings')
    .select('g2bulk_enabled, g2bulk_markup_percent, g2bulk_catalog_only, g2bulk_catalog_mode, g2bulk_last_sync_at, g2bulk_last_check_at, g2bulk_check_summary, g2bulk_auto_sync_enabled, g2bulk_auto_sync_hour, g2bulk_auto_sync_timezone, g2bulk_auto_approve, g2bulk_block_when_wallet_low, g2bulk_auto_refund_on_fail, g2bulk_pull_selection, g2bulk_price_round_step, g2bulk_api_key')
    .eq('id', 1)
    .maybeSingle();

  if (error || !data) return null;
  return data as Json;
}

function buildSettingsEnvelope(row: Json | null | undefined, envKey: string | null | undefined) {
  const settingsRow = (row || {}) as Record<string, unknown>;
  const apiKey = String(settingsRow.g2bulk_api_key ?? '').trim();
  const envKeyTrimmed = String(envKey ?? '').trim();
  const apiKeySource = apiKey
    ? (envKeyTrimmed ? 'both' : 'db')
    : (envKeyTrimmed ? 'env' : 'none');

  return {
    g2bulk_enabled: settingsRow.g2bulk_enabled === true,
    g2bulk_markup_percent: (() => {
      const n = Number(settingsRow.g2bulk_markup_percent);
      return Number.isFinite(n) ? n : 15;
    })(),

    g2bulk_price_round_step: normalizeRoundStep(settingsRow.g2bulk_price_round_step),
    g2bulk_catalog_only: settingsRow.g2bulk_catalog_only !== false,
    g2bulk_catalog_mode: String(settingsRow.g2bulk_catalog_mode || 'sync'),
    g2bulk_last_sync_at: settingsRow.g2bulk_last_sync_at || null,
    g2bulk_last_check_at: settingsRow.g2bulk_last_check_at || null,
    g2bulk_check_summary: settingsRow.g2bulk_check_summary || {},
    g2bulk_auto_sync_enabled: settingsRow.g2bulk_auto_sync_enabled !== false,
    g2bulk_auto_sync_hour: Number(settingsRow.g2bulk_auto_sync_hour ?? 5),
    g2bulk_auto_sync_timezone: String(settingsRow.g2bulk_auto_sync_timezone || 'Asia/Damascus'),
    g2bulk_auto_approve: true,
    g2bulk_block_when_wallet_low: settingsRow.g2bulk_block_when_wallet_low !== false,
    g2bulk_auto_refund_on_fail: settingsRow.g2bulk_auto_refund_on_fail === true,
    g2bulk_pull_selection: settingsRow.g2bulk_pull_selection || {},
    g2bulk_api_key_set: !!(apiKey || envKeyTrimmed),
    g2bulk_api_key_masked: apiKey
      ? (apiKey.length <= 8 ? '********' : `${apiKey.slice(0, 4)}…${apiKey.slice(-4)}`)
      : null,
    g2bulk_api_key_source: apiKeySource,
    g2bulk_api_key_active_source: apiKey ? 'db' : (envKeyTrimmed ? 'env' : 'none'),
  };
}

function slugify(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'game';
}

function formatSyncError(err: unknown) {
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message: unknown }).message || 'sync failed');
  }
  return 'sync failed';
}

function absImageUrl(url: string | null | undefined) {
  if (!url) return null;
  if (url.startsWith('http')) return url;
  return `https://api.g2bulk.com${url.startsWith('/') ? url : `/${url}`}`;
}

async function loadStorePricingSettings(serviceClient: ReturnType<typeof createClient>) {
  const fallback = 12;
  const { data: settings, error } = await serviceClient
    .from('store_settings')
    .select('g2bulk_markup_percent, g2bulk_price_round_step')
    .eq('id', 1)
    .maybeSingle();

  if (error || !settings) {
    return { markup: fallback, roundStep: 0 };
  }

  const roundStep = normalizeRoundStep(settings.g2bulk_price_round_step);
  // Never treat null/NaN as 0 (Number(null) === 0 would reprice at cost).
  const raw = settings.g2bulk_markup_percent;
  if (raw == null || raw === '') {
    return { markup: fallback, roundStep };
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    return { markup: fallback, roundStep };
  }
  return { markup: n, roundStep };
}

const GAMING_ACCOUNT_KEYWORDS = [
  'xbox', 'playstation', 'psn', 'ps4', 'ps5', 'ps plus', 'psplus',
  'nintendo', 'eshop', 'e-shop', 'switch online',
  'game pass', 'gamepass', 'live gold', 'ultimate',
  'steam wallet', 'steam card', 'steam account', 'steam gift',
  'netflix', 'spotify', 'disney', 'hulu', 'prime video', 'amazon gift', 'amazon card',
  'apple', 'itunes', 'app store', 'apple gift', 'apple card',
  'google play', 'google gift',
  'razer', 'razer gold', 'zgold', 'z gold', 'gold pin',
  'paysafe', 'paysafecard', 'pay safe',
  'blizzard', 'battle.net', 'battlenet', 'battle net',
  'epic games', 'epic gift',
  'origin', 'ea play', 'ea gift',
  'office', 'windows', 'chatgpt', 'openai', 'discord nitro', 'vpn',
  'subscription', 'membership', 'account', 'wallet code', 'store credit',
];

function classifyVoucherSegment(title = '') {
  const normalized = String(title).trim().toLowerCase();
  if (!normalized) return 'gift_card';
  if (GAMING_ACCOUNT_KEYWORDS.some((keyword) => normalized.includes(keyword))) return 'gaming_account';
  if (/xbox|playstation|psn|nintendo|steam|netflix|spotify|itunes|apple|google play|razer|zgold|paysafe|blizzard|battle\.?net|epic games|origin|ea play|amazon/i.test(normalized)) {
    return 'gaming_account';
  }
  return 'gift_card';
}

/**
 * Public supplier list fetch that fails loudly. A 5xx/429/timeout must abort
 * the sync instead of reading as "empty catalog" (which deactivates games and
 * offers across the store).
 */
async function fetchSupplierList(path: string, listKey: string, { allowEmpty = false } = {}) {
  let res: Response;
  try {
    res = await fetch(`${G2BULK_BASE}${path}`, { signal: AbortSignal.timeout(20000) });
  } catch (err) {
    throw new Error(`Supplier ${path} unreachable (${err instanceof Error ? err.message : 'network error'}) — sync aborted, nothing was disabled`);
  }
  const payload = await res.json().catch(() => null) as Json | null;
  const list = payload && Array.isArray(payload[listKey]) ? payload[listKey] as Json[] : null;
  if (!res.ok || !list || (!allowEmpty && list.length === 0)) {
    throw new Error(`Supplier ${path} unavailable (HTTP ${res.status}) — sync aborted, nothing was disabled`);
  }
  return list;
}

/**
 * In-stock product count per G2Bulk category: stock > 0 and a usable price,
 * the same rule the voucher sync uses to keep a product visible in the store.
 * Null when the product list can't be read, so callers show stock as unknown
 * instead of wrongly marking everything empty.
 */
async function fetchCategoryStockCounts(): Promise<Map<number, number> | null> {
  try {
    const products = await fetchSupplierList('/products', 'products');
    const counts = new Map<number, number>();
    for (const product of products) {
      const categoryId = Number(product.category_id);
      if (!Number.isFinite(categoryId)) continue;
      const cost = Number(product.unit_price);
      const inStock = Number(product.stock ?? 0) > 0 && Number.isFinite(cost) && cost > 0;
      counts.set(categoryId, (counts.get(categoryId) || 0) + (inStock ? 1 : 0));
    }
    return counts;
  } catch (err) {
    console.error('category stock unavailable', err);
    return null;
  }
}

/** `empty` = nothing buyable in this category right now (never true when stock is unknown). */
function categoryStockFields(counts: Map<number, number> | null, categoryId: number) {
  if (!counts) return { inStockCount: null, empty: false };
  const inStockCount = counts.get(categoryId) || 0;
  return { inStockCount, empty: inStockCount === 0 };
}

/**
 * Admins can't newly pick an empty category. Ones already chosen stay until the
 * admin unticks them, so a short stock-out never silently drops a choice.
 */
function dropNewlyChosenEmptyCategories(
  selection: Record<string, unknown>,
  previous: Record<string, unknown>,
  emptyIds: Set<number>,
) {
  if (emptyIds.size === 0) return selection;
  const out: Record<string, unknown> = { ...selection };
  for (const [key, value] of Object.entries(selection)) {
    if (!key.endsWith('CategoryIds') || !Array.isArray(value)) continue;
    const before = new Set((Array.isArray(previous[key]) ? previous[key] as unknown[] : []).map(Number));
    out[key] = value.filter((id) => !emptyIds.has(Number(id)) || before.has(Number(id)));
  }
  return out;
}

async function fetchG2GamesPublic() {
  return fetchSupplierList('/games', 'games');
}

function filterValidG2Games(g2Games: Json[]) {
  return g2Games.filter((g) => {
    const code = String(g.code || '').trim().toLowerCase();
    return code && !SKIP_GAME_CODES.has(code);
  });
}

function pushCheckSample(list: Json[], item: Json, max = 8) {
  if (list.length < max) list.push(item);
}

const CATALOG_BATCH_MAX = 8;
const VOUCHER_BATCH_MAX = 20;

async function fetchGameFieldsInfo(code: string): Promise<{ fields: string[]; notes: string; ok: boolean }> {
  try {
    const res = await fetch(`${G2BULK_BASE}/games/fields`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ game: code }),
    });
    const payload = await res.json().catch(() => ({}));
    const info = payload?.info && typeof payload.info === 'object' ? payload.info as Json : payload;
    const fields = Array.isArray(info?.fields)
      ? (info.fields as unknown[]).map((value) => String(value).trim()).filter(Boolean)
      : [];
    const notes = String(info?.notes || payload?.notes || '').trim();
    // Treat HTTP success or any non-empty fields as usable requirements.
    const ok = res.ok || fields.length > 0;
    return { fields, notes, ok };
  } catch {
    return { fields: [], notes: '', ok: false };
  }
}

/** Build servers + topup_fields payload for a game row from G2Bulk public APIs. */
async function fetchTopupRequirements(code: string): Promise<{
  fields: string[];
  notes: string;
  servers: Array<{ id: string; label: string }>;
  fieldsKnown: boolean;
}> {
  const [fieldInfo, serverOptions] = await Promise.all([
    fetchGameFieldsInfo(code),
    fetchGameServersList(code),
  ]);

  const fields = fieldInfo.fields;
  const notes = fieldInfo.notes;
  const fieldsKnown = fieldInfo.ok && fields.length > 0;
  const needsServer = fieldsKnown
    ? fields.some((field) => /server/i.test(field))
    : serverOptions.length > 0;

  return {
    fields: fieldsKnown ? fields : [],
    notes,
    // When fields are known and server is not required, clear stale server lists (e.g. PUBG).
    servers: needsServer ? serverOptions : [],
    fieldsKnown,
  };
}

async function fetchGameServersList(code: string): Promise<Array<{ id: string; label: string }>> {
  try {
    const res = await fetch(`${G2BULK_BASE}/games/servers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ game: code }),
    });
    if (res.status === 403) return [];
    const payload = await res.json().catch(() => ({}));
    const servers = payload?.servers;
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return [];
    return Object.entries(servers as Record<string, unknown>)
      .map(([id, label]) => ({
        id: String(id).trim(),
        label: String(label ?? id).trim(),
      }))
      .filter((row) => row.id);
  } catch {
    return [];
  }
}

function buildTopupDescription(meta: { baseName: string; regionLabel: string }, notes = '') {
  if (notes) return notes;
  if (meta.regionLabel && meta.regionLabel !== 'Global') {
    return `Instant ${meta.baseName} top-up for ${meta.regionLabel} accounts.`;
  }
  return `Instant ${meta.baseName} top-up via EchoCore.`;
}

type PullSelection = {
  topupSyncBaseKeys: string[];
  topupLiveBaseKeys: string[];
  topupBaseKeys: string[];
  accountSyncCategoryIds: number[];
  accountLiveCategoryIds: number[];
  accountCategoryIds: number[];
  giftSyncCategoryIds: number[];
  giftLiveCategoryIds: number[];
  giftCategoryIds: number[];
  carouselBaseKeys: string[];
};

function normalizeIdList(sel: Json, key: string) {
  return Array.isArray(sel[key])
    ? (sel[key] as unknown[]).map((value) => Number(value)).filter((value) => Number.isFinite(value))
    : [];
}

function normalizeCategoryIdSplit(sel: Json, syncKey: string, liveKey: string, legacyKey: string) {
  const syncIds = normalizeIdList(sel, syncKey);
  const liveIds = normalizeIdList(sel, liveKey);
  const legacyIds = normalizeIdList(sel, legacyKey);
  const syncCategoryIds = syncIds.length > 0 || liveIds.length > 0 ? syncIds : legacyIds;
  const liveCategoryIds = liveIds;
  const categoryIds = [...new Set([...syncCategoryIds, ...liveCategoryIds])];
  return { syncCategoryIds, liveCategoryIds, categoryIds };
}

function normalizePullSelection(raw: unknown): PullSelection {
  const sel = (raw && typeof raw === 'object' ? raw : {}) as Json;
  const syncKeys = Array.isArray(sel.topupSyncBaseKeys)
    ? sel.topupSyncBaseKeys.map((value) => String(value).trim()).filter(Boolean)
    : [];
  const liveKeys = Array.isArray(sel.topupLiveBaseKeys)
    ? sel.topupLiveBaseKeys.map((value) => String(value).trim()).filter(Boolean)
    : [];
  const legacyKeys = Array.isArray(sel.topupBaseKeys)
    ? sel.topupBaseKeys.map((value) => String(value).trim()).filter(Boolean)
    : [];
  const topupSyncBaseKeys = syncKeys.length > 0 || liveKeys.length > 0 ? syncKeys : legacyKeys;
  const topupLiveBaseKeys = liveKeys;
  const topupBaseKeys = [...new Set([...topupSyncBaseKeys, ...topupLiveBaseKeys])];

  const accountSplit = normalizeCategoryIdSplit(sel, 'accountSyncCategoryIds', 'accountLiveCategoryIds', 'accountCategoryIds');
  const giftSplit = normalizeCategoryIdSplit(sel, 'giftSyncCategoryIds', 'giftLiveCategoryIds', 'giftCategoryIds');

  return {
    topupSyncBaseKeys,
    topupLiveBaseKeys,
    topupBaseKeys,
    accountSyncCategoryIds: accountSplit.syncCategoryIds,
    accountLiveCategoryIds: accountSplit.liveCategoryIds,
    accountCategoryIds: accountSplit.categoryIds,
    giftSyncCategoryIds: giftSplit.syncCategoryIds,
    giftLiveCategoryIds: giftSplit.liveCategoryIds,
    giftCategoryIds: giftSplit.categoryIds,
    carouselBaseKeys: Array.isArray(sel.carouselBaseKeys)
      ? sel.carouselBaseKeys.map((value) => String(value).trim()).filter(Boolean)
      : [],
  };
}

function deriveCatalogMode(selection: PullSelection) {
  const hasSync = selection.topupSyncBaseKeys.length > 0
    || selection.accountSyncCategoryIds.length > 0
    || selection.giftSyncCategoryIds.length > 0;
  const hasLive = selection.topupLiveBaseKeys.length > 0
    || selection.accountLiveCategoryIds.length > 0
    || selection.giftLiveCategoryIds.length > 0;
  if (hasLive && hasSync) return 'hybrid';
  if (hasLive) return 'live';
  return 'sync';
}

function isEmptyPullSelection(sel: PullSelection) {
  return sel.topupBaseKeys.length === 0
    && sel.accountCategoryIds.length === 0
    && sel.giftCategoryIds.length === 0;
}

function mergePullSelections(saved: PullSelection, db: PullSelection): PullSelection {
  if (isEmptyPullSelection(saved)) {
    return normalizePullSelection(db);
  }
  // Keep product lanes from saved admin picks; carousel follows live DB flags.
  return normalizePullSelection({
    ...saved,
    carouselBaseKeys: db.carouselBaseKeys.length > 0
      ? db.carouselBaseKeys
      : saved.carouselBaseKeys,
  });
}

function slugifyPullKey(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'game';
}

function slugifyUnderscoreKey(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80) || 'game';
}

function buildCatalogKeyIndex(games: Json[]) {
  const keyToCanonical = new Map<string, string>();
  for (const game of games) {
    const code = String(game.code || '').trim();
    if (!code) continue;
    for (const alias of [code, code.toLowerCase(), slugifyPullKey(code), slugifyUnderscoreKey(code)]) {
      if (alias) keyToCanonical.set(alias, code);
    }
  }
  return keyToCanonical;
}

function resolveCatalogBaseKey(key: string, index: Map<string, string>) {
  const raw = String(key || '').trim();
  if (!raw) return '';
  return index.get(raw)
    || index.get(raw.toLowerCase())
    || index.get(slugifyPullKey(raw))
    || index.get(slugifyUnderscoreKey(raw))
    || '';
}

function prunePullSelectionToCatalog(
  selection: PullSelection,
  catalog: { games: Json[]; accounts: Json[]; giftCards: Json[] },
): PullSelection {
  const index = buildCatalogKeyIndex(catalog.games || []);
  const validCodes = new Set(
    (catalog.games || []).map((g) => String(g.code || '').trim()).filter(Boolean),
  );
  const validAccountIds = new Set(
    (catalog.accounts || []).map((row) => Number(row.categoryId)).filter((value) => Number.isFinite(value)),
  );
  const validGiftIds = new Set(
    (catalog.giftCards || []).map((row) => Number(row.categoryId)).filter((value) => Number.isFinite(value)),
  );

  const pruneKeys = (keys: string[]) => [...new Set(
    keys
      .map((value) => resolveCatalogBaseKey(value, index))
      .filter((code) => code && validCodes.has(code)),
  )];

  const pruneIds = (ids: number[], valid: Set<number>) => [...new Set(
    ids.filter((value) => Number.isFinite(value) && valid.has(value)),
  )];

  const allVoucherIds = new Set([...validAccountIds, ...validGiftIds]);
  const pruneCarouselKeys = (keys: string[]) => [...new Set(
    keys
      .map((value) => String(value || '').trim())
      .filter(Boolean)
      .map((key) => {
        if (key.startsWith('voucher:')) {
          const categoryId = Number(key.slice('voucher:'.length));
          if (!Number.isFinite(categoryId) || !allVoucherIds.has(categoryId)) return '';
          return `voucher:${categoryId}`;
        }
        const code = resolveCatalogBaseKey(key, index);
        return code && validCodes.has(code) ? code : '';
      })
      .filter(Boolean),
  )];

  return normalizePullSelection({
    ...selection,
    topupSyncBaseKeys: pruneKeys(selection.topupSyncBaseKeys),
    topupLiveBaseKeys: pruneKeys(selection.topupLiveBaseKeys),
    accountSyncCategoryIds: pruneIds(selection.accountSyncCategoryIds, validAccountIds),
    accountLiveCategoryIds: pruneIds(selection.accountLiveCategoryIds, validAccountIds),
    giftSyncCategoryIds: pruneIds(selection.giftSyncCategoryIds, validGiftIds),
    giftLiveCategoryIds: pruneIds(selection.giftLiveCategoryIds, validGiftIds),
    carouselBaseKeys: pruneCarouselKeys(selection.carouselBaseKeys),
  });
}

function pullSelectionFingerprint(selection: PullSelection) {
  const normalized = normalizePullSelection(selection);
  return JSON.stringify({
    topupSyncBaseKeys: normalized.topupSyncBaseKeys,
    topupLiveBaseKeys: normalized.topupLiveBaseKeys,
    accountSyncCategoryIds: normalized.accountSyncCategoryIds,
    accountLiveCategoryIds: normalized.accountLiveCategoryIds,
    giftSyncCategoryIds: normalized.giftSyncCategoryIds,
    giftLiveCategoryIds: normalized.giftLiveCategoryIds,
    carouselBaseKeys: normalized.carouselBaseKeys,
  });
}

async function buildDatabasePullSelectionFromDb(
  serviceClient: ReturnType<typeof createClient>,
): Promise<PullSelection> {
  const [{ data: topupGames }, { data: voucherGames }] = await Promise.all([
    serviceClient
      .from('games')
      .select('id, slug, g2bulk_game_code, name_en, show_in_carousel, carousel_order')
      .eq('catalog_source', 'g2bulk')
      .eq('redemption_method', 'uid')
      .not('g2bulk_game_code', 'is', null),
    serviceClient
      .from('games')
      .select('g2bulk_source_id, catalog_segment, name_en, show_in_carousel, carousel_order')
      .eq('catalog_source', 'g2bulk')
      .eq('redemption_method', 'redeem_code'),
  ]);

  const topupSyncBaseKeys: string[] = [];
  const carouselRows: { code: string; order: number }[] = [];

  for (const game of topupGames || []) {
    const code = String(game.g2bulk_game_code || '').trim();
    if (!code) continue;
    topupSyncBaseKeys.push(code);
    if (game.show_in_carousel) {
      carouselRows.push({
        code,
        order: Number(game.carousel_order ?? 999),
      });
    }
  }

  const accountSyncCategoryIds: number[] = [];
  const giftSyncCategoryIds: number[] = [];
  for (const row of voucherGames || []) {
    const categoryId = Number(row.g2bulk_source_id);
    if (!Number.isFinite(categoryId)) continue;
    const uiSegment = classifyVoucherSegment(String(row.name_en || ''));
    if (uiSegment === 'gaming_account') accountSyncCategoryIds.push(categoryId);
    else giftSyncCategoryIds.push(categoryId);
    if (row.show_in_carousel) {
      carouselRows.push({
        code: `voucher:${categoryId}`,
        order: Number(row.carousel_order ?? 999),
      });
    }
  }

  carouselRows.sort((a, b) => a.order - b.order);

  return normalizePullSelection({
    topupSyncBaseKeys,
    topupLiveBaseKeys: [],
    accountSyncCategoryIds,
    giftSyncCategoryIds,
    carouselBaseKeys: carouselRows.map((row) => row.code),
  });
}

async function loadPullSelection(serviceClient: ReturnType<typeof createClient>): Promise<PullSelection> {
  const { data } = await serviceClient
    .from('store_settings')
    .select('g2bulk_pull_selection')
    .eq('id', 1)
    .maybeSingle();
  return normalizePullSelection(data?.g2bulk_pull_selection);
}

async function buildPullCatalogPruneSnapshot() {
  const [validGames, categories, stockCounts] = await Promise.all([
    fetchG2GamesPublic().then((rows) => filterValidG2Games(rows)),
    fetchSupplierList('/category', 'categories'),
    fetchCategoryStockCounts(),
  ]);

  const games = validGames
    .filter((g) => !!String(g.code || '').trim())
    .map((g) => {
      const code = String(g.code || '').trim();
      const meta = parseG2BulkGameMeta(code, String(g.name || code));
      const displayName = meta.regionLabel !== 'Global'
        ? `${meta.baseName} (${meta.regionLabel})`
        : meta.baseName;
      return {
        code,
        name: displayName,
        image_url: absImageUrl(g.image_url as string | undefined),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const accounts: Json[] = [];
  const giftCards: Json[] = [];

  for (const category of categories) {
    const categoryId = Number(category.id);
    if (!Number.isFinite(categoryId)) continue;
    const title = String(category.title || `Category ${categoryId}`);
    const segment = classifyVoucherSegment(title);
    const row = {
      categoryId,
      title,
      image_url: absImageUrl(category.image_url as string | undefined),
      productCount: Number(category.product_count ?? 0),
      ...categoryStockFields(stockCounts, categoryId),
    };
    if (segment === 'gaming_account') accounts.push(row);
    else giftCards.push(row);
  }

  accounts.sort((a, b) => String(a.title).localeCompare(String(b.title)));
  giftCards.sort((a, b) => String(a.title).localeCompare(String(b.title)));

  return { games, accounts, giftCards };
}

async function buildPullCatalogLists(serviceClient: ReturnType<typeof createClient>) {
  const [pruneSnapshot, syncedGames, syncedVoucherGames, savedSelection] = await Promise.all([
    buildPullCatalogPruneSnapshot(),
    serviceClient
      .from('games')
      .select('g2bulk_game_code, name_en')
      .eq('catalog_source', 'g2bulk')
      .eq('redemption_method', 'uid')
      .not('g2bulk_game_code', 'is', null),
    serviceClient
      .from('games')
      .select('g2bulk_source_id')
      .eq('catalog_source', 'g2bulk')
      .eq('redemption_method', 'redeem_code'),
    loadPullSelection(serviceClient),
  ]);

  const selection = normalizePullSelection(savedSelection);
  const selectedTopupCodes = new Set(selection.topupSyncBaseKeys);
  const selectedAccountIds = new Set(selection.accountSyncCategoryIds);
  const selectedGiftIds = new Set(selection.giftSyncCategoryIds);

  const syncedCodes = new Set(
    (syncedGames || []).map((row) => String(row.g2bulk_game_code || '').trim()).filter(Boolean),
  );
  const syncedCategoryIds = new Set(
    (syncedVoucherGames || [])
      .map((row) => Number(row.g2bulk_source_id))
      .filter((value) => Number.isFinite(value)),
  );

  const games = pruneSnapshot.games.map((row) => {
    const code = String(row.code || '').trim();
    return {
      ...row,
      synced: syncedCodes.has(code) && selectedTopupCodes.has(code),
    };
  });

  const accounts = pruneSnapshot.accounts.map((row) => {
    const categoryId = Number(row.categoryId);
    return {
      ...row,
      synced: syncedCategoryIds.has(categoryId) && selectedAccountIds.has(categoryId),
    };
  });

  const giftCards = pruneSnapshot.giftCards.map((row) => {
    const categoryId = Number(row.categoryId);
    return {
      ...row,
      synced: syncedCategoryIds.has(categoryId) && selectedGiftIds.has(categoryId),
    };
  });

  return { games, accounts, giftCards };
}

async function isAdmin(userClient: ReturnType<typeof createClient>, userId: string) {
  const { data } = await userClient
    .from('profiles')
    .select('role')
    .eq('id', userId)
    .maybeSingle();
  return data?.role === 'admin';
}

/**
 * Poll voucher delivery per G2Bulk docs:
 * GET /v1/orders/:id/delivery — 200 codes ready, 202 processing, 410 refunded.
 * Also fall back to GET /v1/orders/:id when delivery body shape varies.
 */
async function pollVoucherDelivery(apiKey: string, g2bulkOrderId: number) {
  const deadline = Date.now() + G2BULK_POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const { res, data } = await g2bulkFetch(apiKey, `/orders/${g2bulkOrderId}/delivery`);

    if (res.status === 410) {
      return {
        ok: false as const,
        error: (data.message as string) || 'Order refunded',
        terminal: true as const,
      };
    }

    if (res.status === 200) {
      const items = normalizeDeliveryItems(
        data.delivery_items ?? data.codes ?? data.items ?? data,
      );
      if (items.length > 0) {
        return { ok: true as const, items, data };
      }
      // 200 but empty body — try order detail once
      const detail = await g2bulkFetch(apiKey, `/orders/${g2bulkOrderId}`);
      if (detail.res.ok) {
        const fromDetail = normalizeDeliveryItems(
          detail.data.delivery_items
            ?? detail.data.codes
            ?? detail.data.order?.delivery_items
            ?? detail.data,
        );
        if (fromDetail.length > 0) {
          return { ok: true as const, items: fromDetail, data: detail.data };
        }
        const st = String(detail.data.status || detail.data.order?.status || '').toUpperCase();
        if (st === 'REFUNDED' || st === 'FAILED' || st === 'CANCELLED') {
          return {
            ok: false as const,
            terminal: true as const,
            error: (detail.data.message as string) || `Order ${st.toLowerCase()}`,
          };
        }
      }
    }

    // 202 PROCESSING or empty 200 — keep polling
    await sleep(G2BULK_POLL_INTERVAL_MS);
  }
  // Soft timeout — supplier often still completes; never hard-fail here
  return {
    ok: false as const,
    pending: true as const,
    error: 'Delivery still processing at supplier',
  };
}

/** One-shot fetch of voucher codes (for resume / recovery after soft timeout). */
async function fetchVoucherCodesOnce(apiKey: string, g2bulkOrderId: number) {
  const { res, data } = await g2bulkFetch(apiKey, `/orders/${g2bulkOrderId}/delivery`);
  if (res.status === 410) {
    return {
      ok: false as const,
      terminal: true as const,
      error: (data.message as string) || 'Order refunded',
    };
  }
  if (res.status === 200) {
    const items = normalizeDeliveryItems(data.delivery_items ?? data.codes ?? data.items ?? data);
    if (items.length > 0) return { ok: true as const, items, data };
  }
  const detail = await g2bulkFetch(apiKey, `/orders/${g2bulkOrderId}`);
  if (detail.res.ok) {
    const items = normalizeDeliveryItems(
      detail.data.delivery_items
        ?? detail.data.codes
        ?? detail.data.order?.delivery_items
        ?? detail.data,
    );
    if (items.length > 0) return { ok: true as const, items, data: detail.data };
    const st = String(detail.data.status || detail.data.order?.status || '').toUpperCase();
    if (st === 'REFUNDED' || st === 'FAILED' || st === 'CANCELLED') {
      return {
        ok: false as const,
        terminal: true as const,
        error: (detail.data.message as string) || `Order ${st.toLowerCase()}`,
      };
    }
    if (st === 'COMPLETED' || st === 'SUCCESS') {
      // Completed but codes not in expected shape — still pending parse
      return {
        ok: false as const,
        pending: true as const,
        error: 'Order completed at supplier but codes not yet readable',
      };
    }
  }
  return {
    ok: false as const,
    pending: true as const,
    error: 'Delivery still processing at supplier',
  };
}

function extractGameOrderStatus(data: Json): string {
  const order = (data.order && typeof data.order === 'object') ? data.order as Json : {};
  const nested = (data.data && typeof data.data === 'object') ? data.data as Json : {};
  if (data.is_refunded === true || order.is_refunded === true || nested.is_refunded === true) {
    return 'REFUNDED';
  }
  const candidates = [
    data.status,
    data.order_status,
    data.orderStatus,
    order.status,
    nested.status,
    (nested.order as Json | undefined)?.status,
  ];
  for (const value of candidates) {
    if (value == null || value === '') continue;
    return String(value).trim().toUpperCase();
  }
  return '';
}

function isGameOrderSuccessStatus(status: string) {
  return status === 'COMPLETED' || status === 'SUCCESS' || status === 'DELIVERED';
}

function isGameOrderFailedStatus(status: string) {
  return status === 'FAILED' || status === 'REFUNDED' || status === 'CANCELLED';
}

function pickGameOrderPayload(data: Json, g2bulkOrderId: number): Json {
  const orders = Array.isArray(data.orders)
    ? data.orders
    : Array.isArray((data.data as Json | undefined)?.orders)
      ? ((data.data as Json).orders as unknown[])
      : null;
  if (orders) {
    const match = orders.find((row) => {
      if (!row || typeof row !== 'object') return false;
      const id = Number((row as Json).order_id ?? (row as Json).id);
      return Number.isFinite(id) && id === g2bulkOrderId;
    });
    if (match && typeof match === 'object') return match as Json;
  }
  if (data.order && typeof data.order === 'object') return data.order as Json;
  // Direct status payload often is the order itself
  const directId = Number(data.order_id ?? data.id);
  if (Number.isFinite(directId) && directId === g2bulkOrderId) return data;
  return data;
}

/** One-shot game order lookup (resume / webhook reconcile). */
async function fetchGameOrderStatusOnce(apiKey: string, g2bulkOrderId: number) {
  const bodies = [
    { order_id: g2bulkOrderId },
    { orderId: g2bulkOrderId },
    { id: g2bulkOrderId },
  ];
  let lastData: Json = {};

  for (const body of bodies) {
    try {
      const { res, data } = await g2bulkFetch(apiKey, '/games/order/status', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      lastData = data;
      const status = extractGameOrderStatus(data);
      if (res.ok && isGameOrderSuccessStatus(status)) {
        return { ok: true as const, data: pickGameOrderPayload(data, g2bulkOrderId), status };
      }
      if (isGameOrderFailedStatus(status)) {
        return {
          ok: false as const,
          terminal: true as const,
          error: (data.message as string) || `Top-up ${status.toLowerCase()}`,
          data,
          status,
        };
      }
      if (status === 'PENDING' || status === 'PROCESSING' || status === 'IN_PROGRESS') {
        return {
          ok: false as const,
          pending: true as const,
          error: 'Top-up still processing at supplier',
          data: pickGameOrderPayload(data, g2bulkOrderId),
          status,
        };
      }
    } catch {
      /* try next body shape */
    }
  }

  // Fallback: scan a few pages of history (older top-ups drop off page 1 quickly)
  for (const page of [1, 2, 3]) {
    try {
      const list = await g2bulkFetch(
        apiKey,
        `/games/orders?limit=50&page=${page}`,
        {},
        undefined,
        12000,
      );
      if (!list.res.ok) break;
      const row = pickGameOrderPayload(list.data, g2bulkOrderId);
      const rowId = Number(row.order_id ?? row.id);
      if (!Number.isFinite(rowId) || rowId !== g2bulkOrderId) continue;
      const status = extractGameOrderStatus(row);
      if (isGameOrderSuccessStatus(status)) {
        return { ok: true as const, data: row, status };
      }
      if (isGameOrderFailedStatus(status)) {
        return {
          ok: false as const,
          terminal: true as const,
          error: (row.message as string) || `Top-up ${status.toLowerCase()}`,
          data: row,
          status,
        };
      }
      lastData = row;
      return {
        ok: false as const,
        pending: true as const,
        error: 'Top-up still processing at supplier',
        data: row,
        status: status || 'PENDING',
      };
    } catch {
      /* next page */
    }
  }

  return {
    ok: false as const,
    pending: true as const,
    error: 'Top-up still processing at supplier',
    data: lastData,
  };
}

async function pollGameOrderStatus(apiKey: string, g2bulkOrderId: number) {
  const deadline = Date.now() + G2BULK_POLL_TIMEOUT_MS;

  while (Date.now() < deadline) {
    const once = await fetchGameOrderStatusOnce(apiKey, g2bulkOrderId);
    if (once.ok) return { ok: true as const, data: once.data };
    if ((once as { terminal?: boolean }).terminal) {
      return {
        ok: false as const,
        terminal: true as const,
        error: once.error,
        data: once.data,
      };
    }
    await sleep(G2BULK_POLL_INTERVAL_MS);
  }
  return {
    ok: false as const,
    pending: true as const,
    error: 'Top-up still processing at supplier',
  };
}

/** G2Bulk game top-up webhook payload (no EchoCore `action` field). */
function isG2bulkTopupWebhookPayload(body: Json): boolean {
  if (!body || typeof body !== 'object') return false;
  if (body.action != null && String(body.action).trim() !== '') return false;
  const orderId = body.order_id ?? body.orderId;
  if (orderId == null || orderId === '') return false;
  if (body.status == null || body.status === '') return false;
  // Distinctive top-up fields from docs — avoid treating random POSTs as webhooks
  return !!(
    body.game_code
    || body.game_name
    || body.player_id
    || body.denom_id
    || body.remark
    || body.timestamp
  );
}

function parseEchoCoreOrderIdFromRemark(remark: unknown): string | null {
  const text = String(remark || '').trim();
  if (!text) return null;
  const m = text.match(/echocore-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)
    || text.match(/\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i);
  return m ? m[1] : null;
}

async function handleG2bulkTopupWebhook(
  serviceClient: ReturnType<typeof createClient>,
  body: Json,
) {
  const g2IdRaw = body.order_id ?? body.orderId;
  const g2Id = String(g2IdRaw ?? '').trim();
  const remarkOrderId = parseEchoCoreOrderIdFromRemark(body.remark);

  let order: Json | null = null;

  if (g2Id) {
    const { data } = await serviceClient
      .from('orders')
      .select('id, fulfillment_status, g2bulk_order_id, g2bulk_metadata, status')
      .eq('g2bulk_order_id', g2Id)
      .maybeSingle();
    if (data) order = data as Json;
  }

  if (!order && remarkOrderId) {
    const { data } = await serviceClient
      .from('orders')
      .select('id, fulfillment_status, g2bulk_order_id, g2bulk_metadata, status')
      .eq('id', remarkOrderId)
      .maybeSingle();
    if (data) order = data as Json;
  }

  if (!order?.id) {
    // Acknowledge so G2Bulk does not retry forever for unknown/orphan ids
    return jsonResponse({
      success: true,
      ignored: true,
      message: 'No matching EchoCore order',
      g2bulkOrderId: g2Id || null,
    });
  }

  const orderId = String(order.id);
  if (order.fulfillment_status === 'fulfilled') {
    return jsonResponse({
      success: true,
      skipped: true,
      fulfillmentStatus: 'fulfilled',
      orderId,
      g2bulkOrderId: g2Id,
    });
  }

  // The webhook is unauthenticated, so never trust the posted status. Only act
  // on orders we already placed under this supplier id, and re-read the real
  // status from G2Bulk before changing anything (cron reconciles the rest).
  const g2Num = Number(g2Id);
  if (!g2Id || !Number.isFinite(g2Num) || String(order.g2bulk_order_id ?? '') !== g2Id) {
    return jsonResponse({
      success: true,
      ignored: true,
      message: 'Webhook order id does not match a placed supplier order',
      orderId,
    });
  }
  const apiKey = await resolveApiKeyRaw(serviceClient);
  if (!apiKey) {
    return jsonResponse({ success: false, message: 'G2Bulk API key not configured' }, 503);
  }
  const verified = await fetchGameOrderStatusOnce(apiKey, g2Num);
  const verifiedStatus = String((verified as { status?: string }).status || '').trim().toUpperCase();
  const status = verified.ok || (verified as { terminal?: boolean }).terminal
    ? verifiedStatus
    : 'PROCESSING';
  const verifiedData = (verified.data && typeof verified.data === 'object' ? verified.data : {}) as Json;

  const playerNickname = String(
    verifiedData.player_name || verifiedData.player_nickname || verifiedData.nickname
      || body.player_name || body.player_nickname || body.nickname || '',
  ).trim();
  const supplierAmount = Number(verifiedData.price ?? verifiedData.amount ?? verifiedData.total_price);
  const metaBase: Json = {
    webhook: true,
    webhook_at: new Date().toISOString(),
    supplier_status: status,
    g2bulk_game: body.game_code || body.game || undefined,
    catalogue: body.denom_id || body.catalogue || undefined,
    player_id: body.player_id || undefined,
    player_nickname: playerNickname || undefined,
    supplier_amount_usd: Number.isFinite(supplierAmount) ? supplierAmount : undefined,
    webhook_message: body.message || undefined,
  };

  if (isGameOrderSuccessStatus(status)) {
    const { data: items } = await serviceClient
      .from('order_items')
      .select('id, player_charname, fulfillment_status')
      .eq('order_id', orderId);

    for (const row of items || []) {
      if (row.fulfillment_status === 'fulfilled') continue;
      const itemPatch: Json = { fulfillment_status: 'fulfilled' };
      if (playerNickname && !String(row.player_charname || '').trim()) {
        itemPatch.player_charname = playerNickname;
      }
      await serviceClient.from('order_items').update(itemPatch).eq('id', row.id);
    }

    await serviceClient.rpc('apply_g2bulk_fulfillment', {
      p_order_id: orderId,
      p_fulfillment_status: 'fulfilled',
      p_g2bulk_order_id: g2Id || order.g2bulk_order_id || undefined,
      p_metadata: {
        ...metaBase,
        supplier_completed: true,
      },
    });

    return jsonResponse({
      success: true,
      fulfillmentStatus: 'fulfilled',
      orderId,
      g2bulkOrderId: g2Id,
      via: 'webhook',
    });
  }

  if (isGameOrderFailedStatus(status)) {
    await serviceClient.rpc('apply_g2bulk_fulfillment', {
      p_order_id: orderId,
      p_fulfillment_status: 'failed',
      p_g2bulk_order_id: g2Id || order.g2bulk_order_id || undefined,
      p_error: String((verified as { error?: string }).error || `Top-up ${status.toLowerCase()}`),
      p_metadata: {
        ...metaBase,
        terminal: true,
      },
    });
    return jsonResponse({
      success: true,
      fulfillmentStatus: 'failed',
      orderId,
      g2bulkOrderId: g2Id,
      via: 'webhook',
    });
  }

  // Intermediate status — keep fulfilling
  await serviceClient.rpc('apply_g2bulk_fulfillment', {
    p_order_id: orderId,
    p_fulfillment_status: 'fulfilling',
    p_g2bulk_order_id: g2Id || order.g2bulk_order_id || undefined,
    p_metadata: metaBase,
  });
  return jsonResponse({
    success: true,
    fulfillmentStatus: 'fulfilling',
    orderId,
    g2bulkOrderId: g2Id,
    via: 'webhook',
  });
}

function buildG2bulkCallbackUrl(supabaseUrl: string) {
  return `${supabaseUrl.replace(/\/$/, '')}/functions/v1/g2bulk`;
}

type FulfillItemResult =
  | { ok: true; skipped?: boolean; g2bulkOrderId?: string; deliveryItems?: string[]; metadata?: Json }
  | {
    ok: false;
    error: string;
    /** Supplier still working — do not mark order failed */
    pending?: boolean;
    /** Hard supplier failure (refunded / failed) */
    terminal?: boolean;
    g2bulkOrderId?: string;
  };

type AvailabilityItem = {
  offer_id?: string;
  quantity?: number;
  player_uid?: string | null;
};

function resolveEmbeddedGame(raw: unknown): Json {
  if (Array.isArray(raw)) {
    const first = raw[0];
    return first && typeof first === 'object' ? first as Json : {};
  }
  if (raw && typeof raw === 'object') return raw as Json;
  return {};
}

function parseG2bulkWalletBalance(data: Json): number {
  const candidates = [
    data.balance,
    data.wallet_balance,
    (data.user as Json | undefined)?.balance,
    (data.data as Json | undefined)?.balance,
  ];
  for (const value of candidates) {
    if (value == null || value === '') continue;
    const n = Number(String(value).replace(/[^0-9.\-]/g, ''));
    if (Number.isFinite(n)) return n;
  }
  return Number.NaN;
}

/** Stable reason code stored in g2bulk_metadata for UI mapping. */
const REASON_INSUFFICIENT_SUPPLIER_BALANCE = 'insufficient_supplier_balance';
// Paid order the supplier could not charge yet (store's G2Bulk wallet too low). Nothing was bought,
// so it is safe to buy later: the fulfill cron retries these once the wallet covers them, and the
// admin can retry by hand. Customers see it as "being prepared", never as failed.
const FS_AWAITING_SUPPLIER_FUNDS = 'awaiting_supplier_funds';

/** Machine + human last_error when G2Bulk wallet cannot cover supplier cost. */
const ERR_INSUFFICIENT_SUPPLIER_BALANCE =
  'insufficient_supplier_balance: Store supplier wallet is too low — admin must top up G2Bulk and re-fulfill';

function isInsufficientBalanceMessage(msg: unknown): boolean {
  const s = String(msg || '').toLowerCase();
  if (!s) return false;
  return /insufficient\s+balance|not\s+enough\s+balance|balance\s+too\s+low|insufficient\s+funds|insufficient_supplier_balance|wallet.*(low|insufficient)|not\s+enough\s+funds/.test(s);
}

function telegramEscapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Fire-and-forget low-wallet Telegram alert (store-level config: one bot token,
 * one recipient chat, per-event toggle). Never throws — a Telegram outage must
 * not break the fulfillment write path.
 */
async function notifyTelegramLowWallet(
  serviceClient: ReturnType<typeof createClient>,
  meta: { orderRef?: string; detail?: string },
): Promise<void> {
  try {
    const { data } = await serviceClient
      .from('store_settings')
      .select('telegram_alerts_enabled, telegram_bot_token, telegram_chat_id, telegram_alert_prefs')
      .eq('id', 1)
      .maybeSingle();
    if (!data) return;
    const row = data as {
      telegram_alerts_enabled?: boolean;
      telegram_bot_token?: string | null;
      telegram_chat_id?: string | null;
      telegram_alert_prefs?: Record<string, unknown> | null;
    };
    if (row.telegram_alerts_enabled !== true) return;
    const token = String(row.telegram_bot_token ?? '').trim();
    // Several admin chats allowed: "6392329080, 123456789"
    const chatIds = [...new Set(
      String(row.telegram_chat_id ?? '').split(/[\s,;]+/).filter((id) => /^-?\d+$/.test(id)),
    )];
    if (!token || chatIds.length === 0) return;
    if (row.telegram_alert_prefs?.['lowWallet'] === false) return;

    const text = [
      '<b>G2Bulk wallet is low</b>',
      'Top up the supplier wallet so fulfillment can continue.',
      meta.orderRef ? `Order: ${telegramEscapeHtml(meta.orderRef)}` : '',
      meta.detail ? `Detail: ${telegramEscapeHtml(meta.detail)}` : '',
      '<a href="https://www.echocore412.com/dashboard/apis/g2bulk">Open G2Bulk wallet</a>',
    ].filter(Boolean).join('\n');

    for (const chatId of chatIds) {
      const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 3900), parse_mode: 'HTML' }),
      });
      if (!res.ok) {
        console.error('telegram lowWallet send failed', res.status, await res.text().catch(() => ''));
      }
    }
  } catch (err) {
    console.error('telegram lowWallet send error', err);
  }
}

function sumOrderItemsSupplierCost(items: Json[]): number {
  let total = 0;
  for (const row of items || []) {
    const offer = (row.offers || {}) as Json;
    const qty = Math.max(1, Number(row.quantity) || 1);
    const cost = Number(offer.g2bulk_cost_usd);
    if (Number.isFinite(cost) && cost > 0) total += cost * qty;
  }
  return total;
}

async function fetchSupplierWalletBalance(apiKey: string): Promise<number> {
  try {
    const { res, data } = await g2bulkFetch(apiKey, '/getMe', {}, undefined, 8000);
    if (!res.ok || data.success === false) return Number.NaN;
    return parseG2bulkWalletBalance(data);
  } catch {
    return Number.NaN;
  }
}

function g2bulkErrorText(data: Json): string {
  const parts = [data.message, data.error, data.detail, (data.data as Json | undefined)?.message];
  return parts.filter((p) => p != null && String(p).trim()).map(String).join(' | ');
}

/**
 * A purchase/order POST failure should only hard-fail (→ balance refund) when G2Bulk
 * definitively REJECTED the request (4xx). A 5xx, network drop, or empty response is
 * NOT proof the order failed — the supplier may have already accepted + charged it
 * (the classic "freeze then deliver" case). Treat those as pending so the order stays
 * fulfilling and a later poll/webhook reconciles it instead of refunding a delivered order.
 */
function purchaseHttpIsPending(res: { status: number }): boolean {
  const s = Number(res?.status) || 0;
  return s === 0 || s >= 500;
}

type QuoteResult =
  | {
    ok: true;
    unitCost: number;
    source: 'db' | 'live_product' | 'live_catalogue';
    stock?: number | null;
  }
  | {
    ok: false;
    reason: string;
    offerName?: string;
    detail?: string;
  };

/**
 * Resolve supplier unit cost for availability.
 * Priority: trusted DB cost first (sync), then live G2Bulk as optional upgrade.
 * Live catalogue name mismatches must NOT block when DB still has a valid cost.
 */
async function resolveSupplierQuote(
  apiKey: string,
  offer: Json,
  game: Json,
  g2bulkType: string,
  qty: number,
): Promise<QuoteResult> {
  const offerName = String(offer.name_en || '');
  const dbCost = Number(offer.g2bulk_cost_usd);
  const hasDbCost = Number.isFinite(dbCost) && dbCost > 0;

  if (g2bulkType === 'voucher') {
    const productId = offer.g2bulk_product_id;
    if (productId == null || productId === '') {
      return { ok: false, reason: 'not_mapped', offerName, detail: 'missing g2bulk_product_id' };
    }

    try {
      const { res, data } = await g2bulkFetch(
        apiKey,
        `/products/${encodeURIComponent(String(productId))}`,
        {},
        undefined,
        8000,
      );

      if (res.ok && data.success !== false) {
        let product: Json = {};
        if (Array.isArray(data.products) && data.products[0] && typeof data.products[0] === 'object') {
          product = data.products[0] as Json;
        } else if (data.product && typeof data.product === 'object' && !Array.isArray(data.product)) {
          product = data.product as Json;
        } else if (data.unit_price != null || data.stock != null || data.id != null) {
          product = data;
        }

        const stock = Number(product.stock);
        // Only hard-fail when G2Bulk explicitly reports stock and it is below qty.
        if (Number.isFinite(stock) && stock >= 0 && stock < qty) {
          return {
            ok: false,
            reason: 'out_of_stock',
            offerName,
            detail: `live stock=${stock} qty=${qty}`,
          };
        }

        const liveCost = Number(product.unit_price ?? product.price ?? product.amount);
        if (Number.isFinite(liveCost) && liveCost > 0) {
          return {
            ok: true,
            unitCost: liveCost,
            source: 'live_product',
            stock: Number.isFinite(stock) ? stock : null,
          };
        }
      }
    } catch {
      /* fall through to DB cost */
    }

    if (hasDbCost) {
      return { ok: true, unitCost: dbCost, source: 'db', stock: null };
    }
    return {
      ok: false,
      reason: 'missing_supplier_cost',
      offerName,
      detail: 'voucher: no live unit_price and no g2bulk_cost_usd',
    };
  }

  // Top-up packs: G2Bulk has no classic stock field. DB cost from last sync is enough
  // for the pre-checkout wallet guard. Live catalogue is best-effort only.
  const gameCode = String(game.g2bulk_game_code || '').trim();
  const catalogueName = String(offer.g2bulk_catalogue_name || offer.name_en || '').trim();
  if (!gameCode || !catalogueName) {
    return {
      ok: false,
      reason: 'not_mapped',
      offerName,
      detail: `topup mapping gameCode=${gameCode || '∅'} catalogue=${catalogueName || '∅'}`,
    };
  }

  try {
    const catRes = await fetch(
      `${G2BULK_BASE}/games/${encodeURIComponent(gameCode)}/catalogue`,
    );
    if (catRes.ok) {
      const catPayload = await catRes.json().catch(() => ({})) as Json;
      const catalogues = Array.isArray(catPayload.catalogues)
        ? catPayload.catalogues as Json[]
        : [];
      const catalogueId = offer.g2bulk_catalogue_id != null && offer.g2bulk_catalogue_id !== ''
        ? Number(offer.g2bulk_catalogue_id)
        : null;
      const match = catalogues.find((row) => {
        if (Number.isFinite(catalogueId as number) && Number(row?.id) === catalogueId) return true;
        const name = String(row?.name || '').trim();
        return !!catalogueName && (
          name === catalogueName || name.toLowerCase() === catalogueName.toLowerCase()
        );
      });
      if (match) {
        const liveCost = Number(match.amount ?? match.unit_price ?? match.price);
        if (Number.isFinite(liveCost) && liveCost > 0) {
          return { ok: true, unitCost: liveCost, source: 'live_catalogue', stock: null };
        }
      }
    }
  } catch {
    /* fall through to DB cost */
  }

  if (hasDbCost) {
    return { ok: true, unitCost: dbCost, source: 'db', stock: null };
  }

  return {
    ok: false,
    reason: 'missing_supplier_cost',
    offerName,
    detail: 'topup: no live amount and no g2bulk_cost_usd — re-sync catalog',
  };
}

async function loadManualOfferIds(
  serviceClient: ReturnType<typeof createClient>,
  offerIds: string[],
): Promise<Set<string>> {
  if (!offerIds.length) return new Set();
  const { data } = await serviceClient
    .from('offers')
    .select('id, games!inner(delivery_mode)')
    .in('id', offerIds)
    .eq('games.delivery_mode', 'manual');
  return new Set((data || []).map((row: { id: string }) => String(row.id)));
}

async function evaluateFulfillmentAvailability(
  serviceClient: ReturnType<typeof createClient>,
  apiKey: string | null,
  rawItems: AvailabilityItem[],
  { diagnose = false }: { diagnose?: boolean } = {},
) {
  const steps: Json[] = [];
  const push = (step: string, ok: boolean, extra: Json = {}) => {
    if (diagnose || !ok) steps.push({ step, ok, ...extra });
  };

  const requested = Array.isArray(rawItems) ? rawItems.filter((row) => row?.offer_id) : [];
  if (!requested.length) {
    return { available: false, reason: 'items_required', steps };
  }

  // Products the store owner delivers by hand never depend on the supplier.
  const manualOfferIds = await loadManualOfferIds(serviceClient, requested.map((row) => String(row.offer_id)));
  const items = requested.filter((row) => !manualOfferIds.has(String(row.offer_id)));
  if (!items.length) {
    push('manual_delivery', true);
    return { available: true, reason: 'manual_delivery', steps };
  }

  const settingsRow = await loadStoreSettingsRow(serviceClient);
  // Operational enable = toggle ON, or API key present (toggle left off by mistake
  // must not block every customer from buying when the store is already on G2Bulk).
  if (!apiKey) {
    push('api_key', false);
    return {
      available: false,
      reason: 'supplier_not_configured',
      steps,
      detail: 'No G2Bulk API key — add key in Admin → G2Bulk',
    };
  }
  push('api_key', true);

  if (!settingsRow?.g2bulk_enabled) {
    push('g2bulk_enabled', false, {
      note: 'toggle off but API key present — allowing purchase / stock check',
    });
  } else {
    push('g2bulk_enabled', true);
  }

  const offerIds = items.map((row) => String(row.offer_id));
  const { data: offers, error: offersError } = await serviceClient
    .from('offers')
    .select('id, name_en, g2bulk_cost_usd, g2bulk_type, g2bulk_product_id, g2bulk_catalogue_name, g2bulk_catalogue_id, game_id, games(g2bulk_game_code, redemption_method)')
    .in('id', offerIds);

  if (offersError) {
    push('load_offers', false, { message: offersError.message });
    return {
      available: false,
      reason: 'supplier_unreachable',
      steps,
      detail: offersError.message,
    };
  }
  push('load_offers', true, { count: (offers || []).length });

  let totalSupplierCost = 0;
  const itemQuotes: Json[] = [];

  for (const item of items) {
    const offer = (offers || []).find((row) => String(row.id) === String(item.offer_id)) as Json | undefined;
    if (!offer) {
      return {
        available: false,
        reason: 'offer_not_found',
        steps,
        detail: `offer_id=${item.offer_id} not found`,
      };
    }

    const qty = Math.max(1, Number(item.quantity) || 1);
    const game = resolveEmbeddedGame(offer.games);
    const g2bulkType = String(offer.g2bulk_type || '').trim()
      || (game.redemption_method === 'redeem_code' ? 'voucher' : 'topup');
    const hasMapping = g2bulkType === 'voucher'
      ? !!offer.g2bulk_product_id
      : !!(game.g2bulk_game_code && (offer.g2bulk_catalogue_name || offer.name_en));

    if (!hasMapping) {
      return {
        available: false,
        reason: 'not_mapped',
        offerName: offer.name_en,
        steps,
        detail: `type=${g2bulkType} game_code=${game.g2bulk_game_code || '∅'} product_id=${offer.g2bulk_product_id ?? '∅'}`,
      };
    }

    if (g2bulkType === 'topup' && !String(item.player_uid || '').trim()) {
      return {
        available: false,
        reason: 'player_id_required',
        steps,
        detail: 'UID required for top-up stock check',
      };
    }

    const quote = await resolveSupplierQuote(apiKey, offer, game, g2bulkType, qty);
    if (!quote.ok) {
      push('quote', false, {
        offerId: offer.id,
        reason: quote.reason,
        detail: quote.detail,
      });
      return {
        available: false,
        reason: quote.reason,
        offerName: quote.offerName || offer.name_en,
        steps,
        detail: quote.detail,
      };
    }

    totalSupplierCost += quote.unitCost * qty;
    itemQuotes.push({
      offerId: offer.id,
      offerName: offer.name_en,
      type: g2bulkType,
      unitCost: quote.unitCost,
      source: quote.source,
      stock: quote.stock ?? null,
      qty,
    });
  }
  push('quotes', true, { items: itemQuotes, totalSupplierCost });

  try {
    const { res, data } = await g2bulkFetch(apiKey, '/getMe', {}, undefined, 8000);
    if (!res.ok || data.success === false) {
      push('getMe', false, { status: res.status, body: data });
      return {
        available: false,
        reason: 'supplier_unreachable',
        steps,
        detail: `getMe HTTP ${res.status}`,
        requiredCost: totalSupplierCost,
      };
    }

    const walletBalance = parseG2bulkWalletBalance(data);
    if (!Number.isFinite(walletBalance)) {
      push('getMe', false, { detail: 'balance not parseable', body: data });
      return {
        available: false,
        reason: 'supplier_unreachable',
        steps,
        detail: 'getMe balance missing/unparseable',
        requiredCost: totalSupplierCost,
      };
    }
    push('getMe', true, { walletBalance });

    // Store G2Bulk wallet must cover supplier cost — not customer product "stock".
    // Blocked only when the admin toggle is ON (default). When OFF, checkout is
    // allowed even with a low wallet — failed orders then get refunded instead.
    const blockWhenWalletLow = settingsRow?.g2bulk_block_when_wallet_low !== false;
    if (blockWhenWalletLow && walletBalance + 0.001 < totalSupplierCost) {
      return {
        available: false,
        reason: 'insufficient_supplier_balance',
        walletBalance,
        requiredCost: totalSupplierCost,
        steps,
        detail: `wallet ${walletBalance} < required ${totalSupplierCost}`,
        items: itemQuotes,
      };
    }

    return {
      available: true,
      walletBalance,
      requiredCost: totalSupplierCost,
      items: itemQuotes,
      steps: diagnose ? steps : undefined,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'getMe failed';
    push('getMe', false, { detail: message });
    return {
      available: false,
      reason: 'supplier_unreachable',
      steps,
      detail: message,
      requiredCost: totalSupplierCost,
    };
  }
}

/** Flatten G2Bulk delivery payloads into plain code strings for order_items.delivery_items */
function normalizeDeliveryItems(raw: unknown): string[] {
  const out: string[] = [];
  const push = (value: unknown) => {
    if (value == null) return;
    const text = String(value).trim();
    if (!text || text === '[object Object]') return;
    out.push(text);
  };
  const walk = (node: unknown, depth = 0) => {
    if (node == null || depth > 5) return;
    if (typeof node === 'string' || typeof node === 'number') {
      const text = String(node).trim();
      if (
        (text.startsWith('[') && text.endsWith(']'))
        || (text.startsWith('{') && text.endsWith('}'))
      ) {
        try {
          walk(JSON.parse(text), depth + 1);
          return;
        } catch {
          push(text);
          return;
        }
      }
      push(text);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((entry) => walk(entry, depth + 1));
      return;
    }
    if (typeof node === 'object') {
      const row = node as Record<string, unknown>;
      for (const key of [
        'code', 'pin', 'serial', 'redeem_code', 'redeemCode', 'voucher',
        'value', 'key', 'card_number', 'cardNumber', 'coupon',
      ]) {
        if (row[key] != null) push(row[key]);
      }
      for (const key of ['codes', 'delivery_items', 'deliveryItems', 'items', 'data']) {
        if (row[key] != null) walk(row[key], depth + 1);
      }
    }
  };
  walk(raw);
  return [...new Set(out)];
}

/**
 * Apply an order-level fulfillment state and NEVER leave it silently un-applied.
 * supabase-js returns RPC errors in the result instead of throwing; ignoring them
 * stranded delivered orders in 'fulfilling'. On RPC error, fall back to a direct
 * row update (preserving/merging metadata) so the state always lands.
 */
async function applyFulfillmentResult(
  serviceClient: ReturnType<typeof createClient>,
  orderId: string,
  status: 'fulfilled' | 'failed' | 'fulfilling' | 'skipped',
  {
    g2bulkOrderId,
    deliveryItems,
    metadata,
    error,
  }: {
    g2bulkOrderId?: string | null;
    deliveryItems?: string[] | null;
    metadata?: Json;
    error?: string | null;
  } = {},
): Promise<{ ok: boolean; fallback: boolean }> {
  const rpcParams = {
    p_order_id: orderId,
    p_fulfillment_status: status,
    p_g2bulk_order_id: g2bulkOrderId || undefined,
    p_delivery_items: deliveryItems?.length ? deliveryItems : null,
    p_metadata: metadata || {},
    p_error: error || null,
  };
  const { error: rpcError } = await serviceClient.rpc('apply_g2bulk_fulfillment', rpcParams);
  if (!rpcError) return { ok: true, fallback: false };

  const { data: current } = await serviceClient
    .from('orders')
    .select('g2bulk_metadata, g2bulk_order_id')
    .eq('id', orderId)
    .maybeSingle();
  const prevMeta = (current?.g2bulk_metadata && typeof current.g2bulk_metadata === 'object'
    ? current.g2bulk_metadata as Json
    : {}) as Json;
  const mergedMeta: Json = {
    ...prevMeta,
    ...(metadata || {}),
    ...(error ? { last_error: error, failed_at: new Date().toISOString() } : {}),
  };
  await serviceClient
    .from('orders')
    .update({
      fulfillment_status: status,
      g2bulk_order_id: g2bulkOrderId || current?.g2bulk_order_id || null,
      g2bulk_metadata: mergedMeta,
    })
    .eq('id', orderId);
  return { ok: false, fallback: true };
}

async function fulfillG2bulkOrderItem(
  apiKey: string,
  orderId: string,
  item: Json,
  callbackUrl?: string | null,
  serviceClient?: ReturnType<typeof createClient>,
): Promise<FulfillItemResult> {
  const offer = (item.offers || {}) as Json;
  const game = (offer.games || {}) as Json;
  const g2bulkType = (offer.g2bulk_type as string)
    || (game.redemption_method === 'redeem_code' ? 'voucher' : 'topup');

  const hasMapping = g2bulkType === 'voucher'
    ? !!offer.g2bulk_product_id
    : !!(game.g2bulk_game_code && (offer.g2bulk_catalogue_name || offer.name_en));

  if (!hasMapping) {
    return { ok: true, skipped: true, metadata: { reason: 'no_g2bulk_mapping' } };
  }

  const idempotencyKey = String(item.id || orderId);

  if (g2bulkType === 'voucher') {
    const productId = offer.g2bulk_product_id;
    const { res, data } = await g2bulkFetch(
      apiKey,
      `/products/${productId}/purchase`,
      { method: 'POST', body: JSON.stringify({ quantity: item.quantity || 1 }) },
      // G2Bulk requires a 36-char UUID for idempotency (docs)
      idempotencyKey.length === 36 ? idempotencyKey : undefined,
    );

    if (!res.ok || data.success === false) {
      const errText = g2bulkErrorText(data) || 'Voucher purchase failed';
      if (isInsufficientBalanceMessage(errText)) {
        return {
          ok: false,
          error: ERR_INSUFFICIENT_SUPPLIER_BALANCE,
          terminal: true,
        };
      }
      // G2Bulk 5xx / network blip ("freeze") ≠ definite failure — order may still be
      // charged + delivered. Keep fulfilling so a poll/webhook reconciles (no refund).
      if (purchaseHttpIsPending(res)) {
        return { ok: false, error: errText, pending: true };
      }
      return { ok: false, error: errText };
    }

    let deliveryItems = normalizeDeliveryItems(
      data.delivery_items ?? data.codes ?? data.items ?? null,
    );
    const g2bulkOrderId = data.order_id ?? data.order?.order_id ?? data.id;

    // Persist supplier order id before polling so recovery can always fetch codes
    if (g2bulkOrderId && serviceClient) {
      try {
        await serviceClient.rpc('apply_g2bulk_fulfillment', {
          p_order_id: orderId,
          p_fulfillment_status: 'fulfilling',
          p_g2bulk_order_id: String(g2bulkOrderId),
          p_metadata: {
            type: 'voucher',
            placed_at: new Date().toISOString(),
            product_id: productId,
          },
        });
      } catch {
        /* parent still saves id from result */
      }
    }

    // Always poll for codes when missing — even if status is COMPLETED
    // (some responses return COMPLETED with empty delivery_items shape)
    if (deliveryItems.length === 0 && g2bulkOrderId) {
      const polled = await pollVoucherDelivery(apiKey, Number(g2bulkOrderId));
      if (!polled.ok) {
        return {
          ok: false,
          error: polled.error,
          pending: !!(polled as { pending?: boolean }).pending,
          terminal: !!(polled as { terminal?: boolean }).terminal,
          g2bulkOrderId: String(g2bulkOrderId),
        };
      }
      deliveryItems = normalizeDeliveryItems(polled.items);
    }

    // Never report success without codes for vouchers
    if (deliveryItems.length === 0) {
      return {
        ok: false,
        error: g2bulkOrderId
          ? 'Delivery still processing at supplier'
          : 'Voucher purchase returned no codes',
        pending: !!g2bulkOrderId,
        g2bulkOrderId: g2bulkOrderId ? String(g2bulkOrderId) : undefined,
      };
    }

    return {
      ok: true,
      g2bulkOrderId: String(g2bulkOrderId ?? ''),
      deliveryItems,
      metadata: { type: 'voucher', g2bulk: data },
    };
  }

  const playerId = String(item.player_uid || '').trim();
  if (!playerId) {
    return { ok: false, error: 'Player ID is required for this top-up' };
  }

  const gameCode = game.g2bulk_game_code;
  const catalogueName = offer.g2bulk_catalogue_name || offer.name_en;
  const orderBody: Json = {
    catalogue_name: catalogueName,
    player_id: playerId,
    server_id: item.player_server || undefined,
    charname: item.player_charname || undefined,
    remark: `echocore-${orderId}`,
  };
  if (callbackUrl) orderBody.callback_url = callbackUrl;

  const { res, data } = await g2bulkFetch(
    apiKey,
    `/games/${gameCode}/order`,
    { method: 'POST', body: JSON.stringify(orderBody) },
    idempotencyKey,
  );

  if (!res.ok || data.success === false) {
    const errText = g2bulkErrorText(data) || 'Top-up order failed';
    if (isInsufficientBalanceMessage(errText)) {
      return {
        ok: false,
        error: ERR_INSUFFICIENT_SUPPLIER_BALANCE,
        terminal: true,
      };
    }
    // G2Bulk 5xx / network blip ("freeze") ≠ definite failure — order may still be
    // charged + delivered. Keep fulfilling so a poll/webhook reconciles (no refund).
    if (purchaseHttpIsPending(res)) {
      return { ok: false, error: errText, pending: true };
    }
    return { ok: false, error: errText };
  }

  const g2bulkOrderId = data.order?.order_id ?? data.order_id;
  let finalStatus = String(data.order?.status || data.status || 'PENDING').toUpperCase();

  // Persist supplier order id BEFORE polling so timeouts never lose the link
  // (avoids free multi-topups when poll fails but G2Bulk still completes).
  if (g2bulkOrderId && serviceClient) {
    try {
      await serviceClient.rpc('apply_g2bulk_fulfillment', {
        p_order_id: orderId,
        p_fulfillment_status: 'fulfilling',
        p_g2bulk_order_id: String(g2bulkOrderId),
        p_metadata: {
          placed_at: new Date().toISOString(),
          catalogue: catalogueName,
          player_id: playerId,
          g2bulk_game: gameCode,
        },
      });
    } catch {
      /* continue; parent will still try to save id from result */
    }
  }

  if (
    finalStatus !== 'COMPLETED'
    && finalStatus !== 'SUCCESS'
    && finalStatus !== 'DELIVERED'
    && g2bulkOrderId
  ) {
    const polled = await pollGameOrderStatus(apiKey, Number(g2bulkOrderId));
    if (!polled.ok) {
      return {
        ok: false,
        error: polled.error,
        pending: !!(polled as { pending?: boolean }).pending,
        terminal: !!(polled as { terminal?: boolean }).terminal,
        g2bulkOrderId: String(g2bulkOrderId),
      };
    }
    finalStatus = 'COMPLETED';
  }

  return {
    ok: true,
    g2bulkOrderId: String(g2bulkOrderId ?? ''),
    metadata: { type: 'topup', g2bulk: data, status: finalStatus },
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');

  if (!supabaseUrl || !serviceRoleKey || !anonKey) {
    return jsonResponse({ success: false, message: 'Supabase env not configured' }, 500);
  }

  const cronAuth = isCronAuthorized(req);
  const serviceAuth = isServiceRoleAuthorized(req, supabaseUrl);
  const authHeader = req.headers.get('Authorization') ?? '';
  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const serviceClient = createClient(supabaseUrl, serviceRoleKey);

  const body = await readJson(req);
  const action = String(body.action || '');

  // G2Bulk top-up webhooks: no Supabase JWT, no `action` — must run before auth gate.
  if (req.method === 'POST' && isG2bulkTopupWebhookPayload(body)) {
    try {
      return await handleG2bulkTopupWebhook(serviceClient, body);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Webhook handling failed';
      return jsonResponse({ success: false, message }, 500);
    }
  }

  let userId: string | null = null;
  if (!cronAuth && !serviceAuth) {
    const { data: authData, error: authError } = await userClient.auth.getUser();
    if (authError || !authData.user) {
      return jsonResponse({ success: false, message: 'Unauthorized' }, 401);
    }
    userId = authData.user.id;
  } else if (cronAuth && action !== 'syncCatalog' && action !== 'checkCatalog') {
    return jsonResponse({ success: false, message: 'Cron auth only allowed for syncCatalog/checkCatalog' }, 403);
  } else if (
    serviceAuth
    && !['syncCatalog', 'checkCatalog', 'fulfillOrder', 'lookupPlayerGameOrders', 'syncOrder'].includes(action)
  ) {
    return jsonResponse({ success: false, message: 'Service auth only allowed for syncCatalog/checkCatalog/fulfillOrder/lookupPlayerGameOrders/syncOrder' }, 403);
  }

  const apiKey = await resolveApiKeyRaw(serviceClient);
  if (['getMe', 'fulfillOrder', 'lookupPlayerGameOrders', 'syncOrder'].includes(action) && !apiKey) {
    return jsonResponse({ success: false, message: 'G2Bulk API key not configured' }, 400);
  }

  // Read-only: list recent G2Bulk game top-ups for a player_id (never purchases).
  if (action === 'lookupPlayerGameOrders') {
    if (!serviceAuth && !(userId && await isAdmin(userClient, userId!))) {
      return jsonResponse({ success: false, message: 'Admin only' }, 403);
    }
    const playerId = String(body.playerId || body.player_id || '').trim();
    if (!playerId) {
      return jsonResponse({ success: false, message: 'playerId required' }, 400);
    }
    const maxPages = Math.min(8, Math.max(1, Number(body.pages) || 4));
    const matches: Json[] = [];
    for (let page = 1; page <= maxPages; page += 1) {
      const { res, data } = await g2bulkFetch(
        apiKey!,
        `/games/orders?limit=50&page=${page}`,
        {},
        undefined,
        15000,
      );
      if (!res.ok) {
        return jsonResponse({
          success: false,
          message: (data.message as string) || `G2Bulk list failed HTTP ${res.status}`,
          page,
        }, 502);
      }
      const orders = Array.isArray(data.orders) ? data.orders as Json[] : [];
      if (!orders.length) break;
      for (const row of orders) {
        const pid = String(row.player_id || row.playerId || '').trim();
        if (pid === playerId) matches.push(row);
      }
    }
    return jsonResponse({
      success: true,
      playerId,
      count: matches.length,
      orders: matches,
    });
  }

  if (action === 'checkFulfillmentAvailability' || action === 'diagnoseFulfillment') {
    // Service callers (Telegram bot checkout) may run the plain availability check.
    if (!userId && !(serviceAuth && action === 'checkFulfillmentAvailability')) {
      return jsonResponse({ success: false, message: 'Not authenticated' }, 401);
    }

    const diagnose = action === 'diagnoseFulfillment' || body.diagnose === true;
    if (diagnose && !(await isAdmin(userClient, userId!))) {
      return jsonResponse({ success: false, message: 'Admin only' }, 403);
    }

    const rawItems = Array.isArray(body.items) ? body.items as AvailabilityItem[] : [];
    const result = await evaluateFulfillmentAvailability(serviceClient, apiKey, rawItems, { diagnose });
    return jsonResponse({ success: true, ...result });
  }

  // Storefront: which offers can the G2Bulk wallet NOT cover right now?
  // Drives the red "can't buy" dot + disabled buy buttons on store cards.
  // Uses stored g2bulk_cost_usd vs live wallet balance — only the blocking
  // toggle + getMe happen here; never leaks cost figures, only offer ids.
  if (action === 'checkOfferAffordability') {
    if (!userId) {
      return jsonResponse({ success: false, message: 'Not authenticated' }, 401);
    }

    const rawIds = Array.isArray(body.offerIds) ? body.offerIds.map(String) : [];
    const offerIds = [...new Set(rawIds)].filter(Boolean);
    if (!offerIds.length) {
      return jsonResponse({ success: true, blocked: false, unaffordableOfferIds: [] });
    }
    if (offerIds.length > 1000) {
      return jsonResponse({ success: false, message: 'Too many offer ids' }, 400);
    }

    const settingsRow = await loadStoreSettingsRow(serviceClient);
    const blockWhenWalletLow = settingsRow?.g2bulk_block_when_wallet_low !== false;
    if (!apiKey || !blockWhenWalletLow) {
      // Blocking is OFF (or no supplier) — checkout is allowed, so nothing to mark.
      return jsonResponse({ success: true, blocked: false, unaffordableOfferIds: [] });
    }

    let walletBalance: number;
    try {
      walletBalance = await fetchSupplierWalletBalance(apiKey);
    } catch {
      walletBalance = Number.NaN;
    }
    if (!Number.isFinite(walletBalance)) {
      // Wallet unknown — cannot verify; never scare customers on a guess.
      return jsonResponse({ success: true, blocked: true, unaffordableOfferIds: [] });
    }

    const { data: offers, error: offersError } = await serviceClient
      .from('offers')
      .select('id, g2bulk_cost_usd')
      .in('id', offerIds);

    const unaffordableOfferIds: string[] = [];
    if (!offersError && Array.isArray(offers)) {
      for (const offer of offers) {
        const cost = Number(offer?.g2bulk_cost_usd);
        if (Number.isFinite(cost) && walletBalance + 0.001 < cost) {
          unaffordableOfferIds.push(String(offer.id));
        }
      }
    }

    return jsonResponse({ success: true, blocked: true, unaffordableOfferIds });
  }

  if (action === 'getMe') {
    if (!(await isAdmin(userClient, userId!))) {
      return jsonResponse({ success: false, message: 'Admin only' }, 403);
    }
    const { res, data } = await g2bulkFetch(apiKey!, '/getMe');
    return jsonResponse({ success: res.ok, ...data }, res.status);
  }

  if (action === 'checkPlayer') {
    const { res, data } = await fetch(`${G2BULK_BASE}/games/checkPlayerId`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        game: body.game,
        user_id: body.user_id,
        server_id: body.server_id ?? undefined,
        charname: body.charname ?? undefined,
      }),
    }).then(async (r) => ({ res: r, data: await r.json().catch(() => ({})) }));
    return jsonResponse(data as Json, res.status);
  }

  if (action === 'getTopupMeta') {
    const code = String(body.game || '').trim();
    if (!code) {
      return jsonResponse({ success: false, message: 'game code required' }, 400);
    }

    const topupReqs = await fetchTopupRequirements(code);
    const fields = topupReqs.fields;
    const requiresServer = fields.some((field) => /server/i.test(field));
    const requiresCharname = fields.some((field) => /charname|character|char_name/i.test(field));

    return jsonResponse({
      success: true,
      game: code,
      fields,
      servers: topupReqs.servers,
      notes: topupReqs.notes,
      requiresServer,
      requiresCharname,
      fieldsKnown: topupReqs.fieldsKnown,
    });
  }

  if (action === 'saveSettings') {
    if (!(await isAdmin(userClient, userId!))) {
      return jsonResponse({ success: false, message: 'Admin only' }, 403);
    }

    const updates: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
      // Manual approval path is intentionally disabled: always enforce auto-approve.
      g2bulk_auto_approve: true,
    };
    const payload = body as Json;

    if (payload.enabled !== undefined) {
      updates.g2bulk_enabled = !!payload.enabled;
    }
    if (payload.markupPercent !== undefined && payload.markupPercent !== null && payload.markupPercent !== '') {
      const markup = Number(payload.markupPercent);
      // Accept 0; only reject NaN. Do not silently force 15.
      if (Number.isFinite(markup) && markup >= 0) {
        updates.g2bulk_markup_percent = markup;
      }
    }
    if (payload.apiKey !== undefined) {
      const nextKey = String(payload.apiKey || '').trim() || null;
      updates.g2bulk_api_key = nextKey;
      // Saving a real key implies the store intends to use G2Bulk — turn fulfillment on.
      if (nextKey && payload.enabled === undefined) {
        updates.g2bulk_enabled = true;
      }
      if (nextKey && payload.enabled === true) {
        updates.g2bulk_enabled = true;
      }
    }
    if (payload.catalogOnly !== undefined) {
      updates.g2bulk_catalog_only = !!payload.catalogOnly;
    }
    if (payload.catalogMode !== undefined) {
      updates.g2bulk_catalog_mode = String(payload.catalogMode || 'sync');
    }
    if (payload.autoSyncEnabled !== undefined) {
      updates.g2bulk_auto_sync_enabled = !!payload.autoSyncEnabled;
    }
    if (payload.autoSyncHour !== undefined) {
      updates.g2bulk_auto_sync_hour = Number(payload.autoSyncHour ?? 5);
    }
    if (payload.autoSyncTimezone !== undefined) {
      updates.g2bulk_auto_sync_timezone = String(payload.autoSyncTimezone || 'Asia/Damascus');
    }
    if (payload.blockWhenWalletLow !== undefined) {
      updates.g2bulk_block_when_wallet_low = !!payload.blockWhenWalletLow;
    }
    if (payload.autoRefundOnFail !== undefined) {
      updates.g2bulk_auto_refund_on_fail = !!payload.autoRefundOnFail;
    }
    if (payload.priceRoundStep !== undefined && payload.priceRoundStep !== null) {
      updates.g2bulk_price_round_step = normalizeRoundStep(payload.priceRoundStep);
    }
    const { error } = await serviceClient.from('store_settings').update(updates).eq('id', 1);
    if (error) {
      return jsonResponse({ success: false, message: error.message }, 500);
    }

    const row = await loadStoreSettingsRow(serviceClient);
    const envKey = Deno.env.get('G2BULK_API_KEY')?.trim();
    return jsonResponse({ success: true, settings: buildSettingsEnvelope(row, envKey) });
  }

  // Apply the current store markup + rounding step to every auto / custom-margin
  // pack now (instead of waiting for the next catalog sync). Fixed-price and
  // sale packs are left alone. Prices are snapshotted first so the admin can undo.
  if (action === 'repriceOffers') {
    if (!(await isAdmin(userClient, userId!))) {
      return jsonResponse({ success: false, message: 'Admin only' }, 403);
    }
    const { markup, roundStep } = await loadStorePricingSettings(serviceClient);

    const snapshotLabel = `reprice-${new Date().toISOString()}`;
    const { error: snapError } = await serviceClient.rpc('snapshot_offer_prices', { p_label: snapshotLabel });
    if (snapError) {
      return jsonResponse({ success: false, message: `Price snapshot failed: ${snapError.message}` }, 500);
    }

    const rows: Json[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await serviceClient
        .from('offers')
        .select('id, price, is_sale, pricing_mode, pricing_margin_percent, g2bulk_cost_usd')
        .gt('g2bulk_cost_usd', 0)
        .order('id')
        .range(from, from + 999);
      if (error) return jsonResponse({ success: false, message: error.message }, 500);
      rows.push(...((data || []) as Json[]));
      if (!data || data.length < 1000) break;
    }

    const changes: { id: string; price: number }[] = [];
    for (const row of rows) {
      const resolved = resolveSyncedPrice(row, Number(row.g2bulk_cost_usd), markup, roundStep);
      if (resolved.preservePrice) continue;
      if (Math.abs(resolved.price - Number(row.price)) > 0.0001) {
        changes.push({ id: String(row.id), price: resolved.price });
      }
    }

    let failed = 0;
    for (let i = 0; i < changes.length; i += 25) {
      const chunk = changes.slice(i, i + 25);
      const results = await Promise.all(chunk.map((c) => (
        serviceClient.from('offers').update({ price: c.price }).eq('id', c.id)
      )));
      failed += results.filter((r) => r.error).length;
    }

    await serviceClient.rpc('append_site_log', {
      p_category: 'admin',
      p_event_type: 'offers_repriced',
      p_severity: failed ? 'warning' : 'info',
      p_actor_user_id: userId,
      p_subject_user_id: null,
      p_metadata: { markup, roundStep, checked: rows.length, changed: changes.length - failed, failed, snapshotLabel },
    });

    return jsonResponse({
      success: failed === 0,
      checked: rows.length,
      changed: changes.length - failed,
      failed,
      markup,
      roundStep,
      snapshotLabel,
    });
  }

  if (action === 'getSettings') {
    if (!(await isAdmin(userClient, userId!))) {
      return jsonResponse({ success: false, message: 'Admin only' }, 403);
    }

    const envKey = Deno.env.get('G2BULK_API_KEY')?.trim();
    const row = await loadStoreSettingsRow(serviceClient);
    let settings = buildSettingsEnvelope(row, envKey);

    if (!row) {
      try {
        const { data, error } = await userClient.rpc('get_g2bulk_settings');
        if (!error && data && typeof data === 'object') {
          settings = { ...settings, ...(data as Json) };
        }
      } catch {
        // ignore and fall back to the direct row values above
      }
    }

    const savedSelection = normalizePullSelection(settings.g2bulk_pull_selection);
    if (isEmptyPullSelection(savedSelection)) {
      const databaseSelection = await buildDatabasePullSelectionFromDb(serviceClient);
      const selection = mergePullSelections(savedSelection, databaseSelection);
      const catalogMode = deriveCatalogMode(selection);

      if (!isEmptyPullSelection(databaseSelection)) {
        const selectionPayload = {
          ...selection,
          updatedAt: new Date().toISOString(),
        };
        const { error: persistError } = await serviceClient
          .from('store_settings')
          .update({
            g2bulk_pull_selection: selectionPayload,
            g2bulk_catalog_mode: catalogMode,
            updated_at: new Date().toISOString(),
          })
          .eq('id', 1);

        if (!persistError) {
          settings.g2bulk_pull_selection = selectionPayload;
          settings.g2bulk_catalog_mode = catalogMode;
        }
      }
    }

    return jsonResponse({ success: true, settings });
  }

  if (action === 'fulfillOrder') {
    const orderId = String(body.orderId || '');
    if (!orderId) {
      return jsonResponse({ success: false, message: 'orderId required' }, 400);
    }
    /** When true: only re-check supplier status — never POST purchase/order. */
    const clientPollOnly = body.pollOnly === true
      || body.mode === 'poll'
      || body.resumeOnly === true;

    const admin = serviceAuth || (userId ? await isAdmin(userClient, userId) : false);

    const caller = { userId, admin, serviceAuth };
    const { data: orderBeforeLock, error: orderError } = await serviceClient
      .from('orders')
      .select('*')
      .eq('id', orderId)
      .maybeSingle();

    const earlyGate = fulfillmentGate(orderError ? null : orderBeforeLock, caller);
    if (!earlyGate.proceed) {
      return jsonResponse(earlyGate.body, earlyGate.status);
    }

    // ── Per-order in-flight lock ──────────────────────────────────────────
    // Concurrent fulfillOrder invocations (buy-flow call + success-page
    // auto-fulfill + background poll) raced here: one placed the G2Bulk
    // purchase while another — having read the order before the supplier id
    // was persisted — hit the wallet guard on the drained wallet and
    // auto-refunded. The code was delivered anyway → customer kept the code
    // AND got a refund. Serialize per order: only one invocation may work.
    const lockToken = crypto.randomUUID();
    const { data: lockAcquired, error: lockError } = await serviceClient.rpc(
      'acquire_order_fulfillment_lock',
      { p_order_id: orderId, p_token: lockToken, p_stale_seconds: 120 },
    );
    if (lockError || lockAcquired !== true) {
      return jsonResponse({
        success: true,
        pending: true,
        fulfillmentStatus: orderBeforeLock.fulfillment_status || 'fulfilling',
        message: 'Another fulfillment is already running for this order.',
        reason: 'fulfillment_in_flight',
        inFlight: true,
      }, 200);
    }
    let lockHeld = true;
    const releaseFulfillmentLock = async () => {
      if (!lockHeld) return;
      lockHeld = false;
      try {
        await serviceClient.rpc('release_order_fulfillment_lock', {
          p_order_id: orderId,
          p_token: lockToken,
        });
      } catch {
        /* best effort — lock auto-expires after 120s */
      }
    };

    // Re-read the order now that the lock is held: the copy above may be stale (another
    // invocation may have fulfilled it, refunded it or stored a supplier order id meanwhile).
    // Everything below decides on this fresh copy only.
    const { data: lockedOrder, error: lockedOrderError } = await serviceClient
      .from('orders')
      .select('*')
      .eq('id', orderId)
      .maybeSingle();
    const lockedGate = fulfillmentGate(lockedOrderError ? null : lockedOrder, caller);
    if (!lockedGate.proceed) {
      await releaseFulfillmentLock();
      return jsonResponse(lockedGate.body, lockedGate.status);
    }
    const order = lockedOrder!;

    // Note: do NOT early-return on `fulfilling` — G2Bulk top-ups often need
    // multi-minute polls; a second call continues / re-polls supplier status.

    const runFulfillment = async (): Promise<Response> => {
      const orderMeta = (order.g2bulk_metadata && typeof order.g2bulk_metadata === 'object')
      ? order.g2bulk_metadata as Json
      : {};

    const resolveStoredSupplierOrderId = (): string | null => {
      const candidates: unknown[] = [
        order.g2bulk_order_id,
        orderMeta.g2bulk_order_id,
        orderMeta.g2bulkOrderId,
        orderMeta.supplier_order_id,
        orderMeta.supplierOrderId,
      ];
      if (Array.isArray(orderMeta.items)) {
        for (const raw of orderMeta.items) {
          if (!raw || typeof raw !== 'object') continue;
          const it = raw as Json;
          candidates.push(it.g2bulkOrderId, it.g2bulk_order_id);
        }
      }
      for (const c of candidates) {
        const s = String(c ?? '').trim();
        if (s && s !== 'null' && s !== 'undefined' && s !== '0') return s;
      }
      return null;
    };

    const existingSupplierId = resolveStoredSupplierOrderId();
    // HARD RULE: any known supplier order id ⇒ poll-only forever (no second top-up/voucher).
    let pollOnly = clientPollOnly || !!existingSupplierId;

    // CRITICAL: never place a NEW G2Bulk purchase after the customer was refunded.
    // Soft-timeout restore used to re-open refunded rows → free multi-topups.
    const refundRef = `FULFILL-REFUND-${String(orderId).replace(/-/g, '').slice(0, 8).toUpperCase()}`;
    let balanceRefunded = orderMeta.balance_refunded === true
      || orderMeta.balance_refunded === 'true';
    if (!balanceRefunded) {
      try {
        const { data: refundRows } = await serviceClient
          .from('transactions')
          .select('id')
          .eq('type', 'refund')
          .eq('reference', refundRef)
          .limit(1);
        balanceRefunded = Array.isArray(refundRows) && refundRows.length > 0;
        if (balanceRefunded) {
          // Heal missing flag so admin UI also blocks retry
          await serviceClient
            .from('orders')
            .update({
              g2bulk_metadata: {
                ...orderMeta,
                balance_refunded: true,
                refund_healed_at: new Date().toISOString(),
                refund_reference: refundRef,
              },
            })
            .eq('id', orderId);
        }
      } catch {
        /* non-fatal — still honor metadata flag */
      }
    }

    if (
      orderMeta.do_not_refulfill === true
      || orderMeta.free_after_refund === true
    ) {
      // Still allow poll-only sync if supplier id exists (status only, no purchase)
      if (!existingSupplierId) {
        return jsonResponse({
          success: false,
          message: 'Order is locked (do_not_refulfill) — supplier already completed; refusing any new purchase.',
          fulfillmentStatus: order.fulfillment_status || 'fulfilled',
          reason: 'do_not_refulfill_lock',
          balanceRefunded: balanceRefunded || orderMeta.balance_refunded === true,
        }, 409);
      }
    }

    if (balanceRefunded && !existingSupplierId) {
      return jsonResponse({
        success: false,
        message: 'Order balance was refunded — refusing new supplier purchase (would be free top-up). Charge the customer again or create a new order.',
        fulfillmentStatus: order.fulfillment_status || 'failed',
        reason: 'balance_refunded_block_new_purchase',
        balanceRefunded: true,
      }, 409);
    }

    // Refunded + supplier id: poll-only is OK below; purchase path remains blocked.

    const settingsRow = await loadStoreSettingsRow(serviceClient);
    // Skip only when there is no API key. A disabled toggle alone used to skip
    // fulfillment and also blocked checkout — leaving every order undelivered.
    if (!apiKey) {
      await serviceClient.rpc('apply_g2bulk_fulfillment', {
        p_order_id: orderId,
        p_fulfillment_status: 'skipped',
        p_metadata: { reason: 'g2bulk_no_api_key' },
      });
      return jsonResponse({ success: true, skipped: true, fulfillmentStatus: 'skipped' });
    }

    // Heal accidental off-toggle so admin UI matches runtime behavior.
    if (!settingsRow?.g2bulk_enabled) {
      await serviceClient
        .from('store_settings')
        .update({ g2bulk_enabled: true, updated_at: new Date().toISOString() })
        .eq('id', 1);
    }

    const { data: items } = await serviceClient
      .from('order_items')
      .select('*, offers(*, games(*))')
      .eq('order_id', orderId);

    if (!items?.length) {
      return jsonResponse({ success: false, message: 'No order items' }, 400);
    }

    const mappableItems = items.filter((row) => {
      const offer = row.offers;
      const game = offer?.games;
      if (game?.delivery_mode === 'manual') return false;
      const g2bulkType = offer?.g2bulk_type
        || (game?.redemption_method === 'redeem_code' ? 'voucher' : 'topup');
      return g2bulkType === 'voucher'
        ? !!offer?.g2bulk_product_id
        : !!(game?.g2bulk_game_code && (offer?.g2bulk_catalogue_name || offer?.name_en));
    });

    if (mappableItems.length === 0) {
      await serviceClient.rpc('apply_g2bulk_fulfillment', {
        p_order_id: orderId,
        p_fulfillment_status: 'skipped',
        p_metadata: { reason: 'no_g2bulk_mapping' },
      });
      return jsonResponse({ success: true, skipped: true, fulfillmentStatus: 'skipped' });
    }

    await serviceClient.rpc('apply_g2bulk_fulfillment', {
      p_order_id: orderId,
      p_fulfillment_status: 'fulfilling',
    });

    const callbackUrl = buildG2bulkCallbackUrl(supabaseUrl);
    const itemResults: Json[] = [];
    let fulfilledCount = 0;
    let failedCount = 0;
    let pendingCount = 0;
    let skippedCount = 0;
    const errors: string[] = [];
    let primaryG2bulkOrderId: string | null = existingSupplierId;
    const allDeliveryItems: string[] = [];
    const requiredSupplierCost = sumOrderItemsSupplierCost(items as Json[]);

    // Second line of defense before any NEW supplier charge
    if (!primaryG2bulkOrderId && balanceRefunded) {
      return jsonResponse({
        success: false,
        message: 'Order balance was refunded — refusing new supplier purchase (would be free top-up).',
        fulfillmentStatus: 'failed',
        reason: 'balance_refunded_block_new_purchase',
        balanceRefunded: true,
      }, 409);
    }
    if (!primaryG2bulkOrderId && (orderMeta.do_not_refulfill === true || orderMeta.free_after_refund === true)) {
      return jsonResponse({
        success: false,
        message: 'Order is locked against new supplier purchases.',
        reason: 'do_not_refulfill_lock',
      }, 409);
    }

    // Pre-purchase wallet guard: never leave customers spinning on "pending"
    // when G2Bulk cannot charge the supplier cost (e.g. wallet $8.91 < cost $8.99).
    // Skip when a supplier order id already exists — funds may already be reserved/charged.
    // A paid order the wallet can't cover waits for a top-up (awaiting_supplier_funds) instead of
    // failing, whatever the storefront "block when wallet low" toggle says.
    if (!primaryG2bulkOrderId && !pollOnly && requiredSupplierCost > 0) {
      const walletBalance = await fetchSupplierWalletBalance(apiKey!);
      if (Number.isFinite(walletBalance) && walletBalance + 0.001 < requiredSupplierCost) {
        // Defense-in-depth: a previous invocation may have placed this order's
        // purchase but crashed before persisting the supplier id (stale lock).
        // Never fail+refund in that case — resume poll-only and fetch the codes.
        const { data: freshOrder } = await serviceClient
          .from('orders')
          .select('g2bulk_order_id, g2bulk_metadata')
          .eq('id', orderId)
          .maybeSingle();
        const freshMeta = (freshOrder?.g2bulk_metadata
          && typeof freshOrder.g2bulk_metadata === 'object')
          ? freshOrder.g2bulk_metadata as Json
          : {};
        const freshSupplierId = String(
          freshOrder?.g2bulk_order_id
          || freshMeta.g2bulk_order_id
          || freshMeta.g2bulkOrderId
          || freshMeta.supplier_order_id
          || freshMeta.supplierOrderId
          || '',
        ).trim();
        if (freshSupplierId && freshSupplierId !== 'null' && freshSupplierId !== 'undefined') {
          primaryG2bulkOrderId = freshSupplierId;
          pollOnly = true;
          // Fall through to the poll-only resume path below.
        } else {
          const firstWait = order.fulfillment_status !== FS_AWAITING_SUPPLIER_FUNDS;
          const nowIso = new Date().toISOString();
          await serviceClient.rpc('apply_g2bulk_fulfillment', {
            p_order_id: orderId,
            p_fulfillment_status: FS_AWAITING_SUPPLIER_FUNDS,
            p_metadata: {
              reason: REASON_INSUFFICIENT_SUPPLIER_BALANCE,
              walletBalance,
              requiredCost: requiredSupplierCost,
              detail: `wallet ${walletBalance} < required ${requiredSupplierCost}`,
              awaiting_funds_checked_at: nowIso,
              ...(firstWait ? { awaiting_funds_since: nowIso } : {}),
            },
          });
          if (firstWait) {
            await notifyTelegramLowWallet(serviceClient, {
              orderRef: String((order as { order_ref?: string }).order_ref ?? orderId),
              detail: `Paid order waiting: wallet ${walletBalance} < needed ${requiredSupplierCost} USD. Top up G2Bulk; it is sent automatically after.`,
            });
          }
          return jsonResponse({
            success: true,
            pending: true,
            fulfillmentStatus: FS_AWAITING_SUPPLIER_FUNDS,
            reason: REASON_INSUFFICIENT_SUPPLIER_BALANCE,
          });
        }
      }
    }

    try {
      // ── POLL-ONLY PATH ──────────────────────────────────────────────
      // If a supplier order id is known (or client forced pollOnly), we NEVER
      // call POST /games/:code/order or POST /products/:id/purchase.
      // That would re-charge G2Bulk and re-deliver to the player's UID.
      // Multi-item carts skip this block: each line is its own supplier order
      // (handled per line in the loop below) — copying one supplier order's
      // codes onto every line left lines unbought and showed one code twice.
      if (pollOnly && items.length <= 1) {
        if (!primaryG2bulkOrderId) {
          return jsonResponse({
            success: false,
            message: 'Poll-only fulfillment requires an existing supplier order id (refusing new purchase).',
            fulfillmentStatus: order.fulfillment_status || 'failed',
            reason: 'poll_only_no_supplier_id',
            pollOnly: true,
          }, 409);
        }

        const g2Id = Number(primaryG2bulkOrderId);
        let resumeOk = false;
        let resumeTerminal = false;
        let resumeError = '';
        let resumeCodes: string[] = [];

        // Prefer game top-up status first when we already have a supplier id
        // (most stuck rows are PUBG/ML etc.). Voucher delivery is second.
        const gameOnce = await fetchGameOrderStatusOnce(apiKey!, g2Id);
        if (gameOnce.ok) {
          resumeOk = true;
        } else if ((gameOnce as { terminal?: boolean }).terminal) {
          resumeTerminal = true;
          resumeError = gameOnce.error;
        } else {
          const voucherOnce = await fetchVoucherCodesOnce(apiKey!, g2Id);
          if (voucherOnce.ok) {
            resumeOk = true;
            resumeCodes = normalizeDeliveryItems(voucherOnce.items);
          } else if ((voucherOnce as { terminal?: boolean }).terminal) {
            resumeTerminal = true;
            resumeError = voucherOnce.error;
          } else {
            // Short re-poll for slow top-ups when admin/customer retries
            const gamePoll = await pollGameOrderStatus(apiKey!, g2Id);
            if (gamePoll.ok) {
              resumeOk = true;
            } else if ((gamePoll as { terminal?: boolean }).terminal) {
              resumeTerminal = true;
              resumeError = gamePoll.error;
            } else {
              resumeError = gameOnce.error || voucherOnce.error || gamePoll.error || 'Still processing';
            }
          }
        }

        if (resumeOk) {
          // Prefer the game-status payload (player_name, price, game_code) when available
          let resumePayload: Json = (gameOnce.ok && gameOnce.data) ? (gameOnce.data as Json) : {};
          if (!Object.keys(resumePayload).length || !extractGameOrderStatus(resumePayload)) {
            try {
              const again = await fetchGameOrderStatusOnce(apiKey!, g2Id);
              if (again.data && Object.keys(again.data).length) {
                resumePayload = again.data as Json;
              }
            } catch {
              /* optional enrichment */
            }
          }
          const playerNickname = String(
            resumePayload.player_name
            || resumePayload.player_nickname
            || resumePayload.nickname
            || '',
          ).trim();
          const supplierAmount = Number(
            resumePayload.price ?? resumePayload.amount ?? resumePayload.total_price,
          );

          for (const row of items) {
            if (row.fulfillment_status === 'fulfilled') {
              fulfilledCount += 1;
              continue;
            }
            fulfilledCount += 1;
            const itemPatch: Json = {
              fulfillment_status: 'fulfilled',
              delivery_items: resumeCodes.length ? resumeCodes : null,
            };
            if (playerNickname && !String(row.player_charname || '').trim()) {
              itemPatch.player_charname = playerNickname;
            }
            await serviceClient
              .from('order_items')
              .update(itemPatch)
              .eq('id', row.id);
            itemResults.push({
              itemId: row.id,
              status: 'fulfilled',
              g2bulkOrderId: primaryG2bulkOrderId,
              resumed: true,
              pollOnly: true,
            });
          }
          if (resumeCodes.length) allDeliveryItems.push(...resumeCodes);
          await applyFulfillmentResult(serviceClient, orderId, 'fulfilled', {
            g2bulkOrderId: primaryG2bulkOrderId,
            deliveryItems: allDeliveryItems.length ? allDeliveryItems : null,
            metadata: {
              resumed: true,
              poll_only: true,
              items: itemResults,
              supplier_status: 'COMPLETED',
              supplier_completed: true,
              g2bulk_game: resumePayload.game_code || resumePayload.game || undefined,
              catalogue: resumePayload.catalogue || resumePayload.denom_id || undefined,
              player_id: resumePayload.player_id || undefined,
              player_nickname: playerNickname || undefined,
              supplier_amount_usd: Number.isFinite(supplierAmount) ? supplierAmount : undefined,
            },
          });
          return jsonResponse({
            success: true,
            fulfillmentStatus: 'fulfilled',
            g2bulkOrderId: primaryG2bulkOrderId,
            resumed: true,
            pollOnly: true,
            deliveryItems: allDeliveryItems.length ? allDeliveryItems : undefined,
            itemResults,
          });
        }
        if (resumeTerminal) {
          const resumeIsWallet = isInsufficientBalanceMessage(resumeError);
          await applyFulfillmentResult(serviceClient, orderId, 'failed', {
            g2bulkOrderId: primaryG2bulkOrderId,
            error: resumeIsWallet ? ERR_INSUFFICIENT_SUPPLIER_BALANCE : resumeError,
            metadata: {
              resumed: true,
              poll_only: true,
              terminal: true,
              ...(resumeIsWallet
                ? {
                  reason: REASON_INSUFFICIENT_SUPPLIER_BALANCE,
                  failure_reason: REASON_INSUFFICIENT_SUPPLIER_BALANCE,
                }
                : {}),
            },
          });
          return jsonResponse({
            success: false,
            message: resumeIsWallet ? ERR_INSUFFICIENT_SUPPLIER_BALANCE : resumeError,
            fulfillmentStatus: 'failed',
            pollOnly: true,
            reason: resumeIsWallet ? REASON_INSUFFICIENT_SUPPLIER_BALANCE : undefined,
          }, resumeIsWallet ? 402 : 500);
        }
        // Still pending at supplier — stay fulfilling, do not re-purchase.
        await applyFulfillmentResult(serviceClient, orderId, 'fulfilling', {
          g2bulkOrderId: primaryG2bulkOrderId,
          metadata: { resumed: true, poll_only: true, stillPending: true },
        });
        return jsonResponse({
          success: true,
          pending: true,
          fulfillmentStatus: 'fulfilling',
          g2bulkOrderId: primaryG2bulkOrderId,
          pollOnly: true,
          message: resumeError,
        });
      }

      // ── PURCHASE PATH (single item: no supplier id yet; multi-item: per line) ──
      // Per-line supplier ids for multi-item orders, from the previous run's
      // metadata.items ({ itemId, g2bulkOrderId }).
      const priorItemResults = Array.isArray(orderMeta.items) ? orderMeta.items as Json[] : [];
      const lineSupplierId = (rowId: string): string | null => {
        for (const raw of priorItemResults) {
          if (!raw || typeof raw !== 'object') continue;
          const it = raw as Json;
          const id = String(it.g2bulkOrderId ?? it.g2bulk_order_id ?? '').trim();
          if (String(it.itemId) === rowId && id && id !== 'null' && id !== 'undefined') return id;
        }
        return null;
      };

      for (const row of items) {
        if (row.fulfillment_status === 'fulfilled') {
          fulfilledCount += 1;
          itemResults.push({
            itemId: row.id,
            status: 'fulfilled',
            skipped: true,
            g2bulkOrderId: lineSupplierId(String(row.id)) || undefined,
          });
          continue;
        }

        if (items.length > 1) {
          // This line was already bought → only fetch its own codes.
          const ownSupplierId = lineSupplierId(String(row.id));
          if (ownSupplierId) {
            const once = await fetchVoucherCodesOnce(apiKey!, Number(ownSupplierId));
            if (once.ok) {
              const codes = normalizeDeliveryItems(once.items);
              fulfilledCount += 1;
              allDeliveryItems.push(...codes);
              await serviceClient
                .from('order_items')
                .update({ fulfillment_status: 'fulfilled', delivery_items: codes.length ? codes : null })
                .eq('id', row.id);
              itemResults.push({ itemId: row.id, status: 'fulfilled', g2bulkOrderId: ownSupplierId, resumed: true });
            } else if ((once as { terminal?: boolean }).terminal) {
              failedCount += 1;
              errors.push(once.error);
              await serviceClient.from('order_items').update({ fulfillment_status: 'failed' }).eq('id', row.id);
              itemResults.push({ itemId: row.id, status: 'failed', g2bulkOrderId: ownSupplierId, error: once.error });
            } else {
              pendingCount += 1;
              itemResults.push({ itemId: row.id, status: 'pending', g2bulkOrderId: ownSupplierId, error: once.error });
            }
            continue;
          }
          // Not bought yet. Lines are only bought on the first run (no supplier
          // order on the order yet). Once any supplier id exists, a line without
          // its own id may have been bought by a crashed run → never re-buy it
          // automatically; leave it for admin review. Same for refunded/locked
          // orders and poll-only callers (cron).
          if (
            clientPollOnly
            || balanceRefunded
            || existingSupplierId
            || orderMeta.do_not_refulfill === true
            || orderMeta.free_after_refund === true
          ) {
            pendingCount += 1;
            itemResults.push({
              itemId: row.id,
              status: 'pending',
              error: 'Line not purchased — needs admin review',
              needsAdminReview: true,
            });
            continue;
          }
        }

        const result = await fulfillG2bulkOrderItem(apiKey!, orderId, row, callbackUrl, serviceClient);

        if (result.ok && result.skipped) {
          skippedCount += 1;
          await serviceClient
            .from('order_items')
            .update({ fulfillment_status: 'fulfilled' })
            .eq('id', row.id);
          itemResults.push({ itemId: row.id, status: 'skipped' });
          continue;
        }

        if (!result.ok && result.pending) {
          // Supplier accepted the order but delivery is still in progress
          pendingCount += 1;
          if (result.g2bulkOrderId) primaryG2bulkOrderId = result.g2bulkOrderId;
          itemResults.push({
            itemId: row.id,
            status: 'pending',
            g2bulkOrderId: result.g2bulkOrderId,
            error: result.error,
          });
          continue;
        }

        if (!result.ok) {
          failedCount += 1;
          errors.push(result.error);
          await serviceClient
            .from('order_items')
            .update({ fulfillment_status: 'failed' })
            .eq('id', row.id);
          itemResults.push({ itemId: row.id, status: 'failed', error: result.error });
          continue;
        }

        fulfilledCount += 1;
        if (!primaryG2bulkOrderId && result.g2bulkOrderId) {
          primaryG2bulkOrderId = result.g2bulkOrderId;
        }
        if (result.deliveryItems?.length) {
          allDeliveryItems.push(...result.deliveryItems);
        }

        await serviceClient
          .from('order_items')
          .update({
            fulfillment_status: 'fulfilled',
            delivery_items: result.deliveryItems?.length ? result.deliveryItems : null,
          })
          .eq('id', row.id);

        itemResults.push({
          itemId: row.id,
          status: 'fulfilled',
          g2bulkOrderId: result.g2bulkOrderId,
        });
      }

      // Prefer pending over hard-fail when supplier is still working
      let finalStatus: 'failed' | 'fulfilled' | 'skipped' | 'fulfilling';
      if (pendingCount > 0 && failedCount === 0) {
        finalStatus = 'fulfilling';
      } else if (failedCount > 0 && fulfilledCount === 0 && pendingCount === 0) {
        finalStatus = 'failed';
      } else if (fulfilledCount > 0 && failedCount === 0 && pendingCount === 0) {
        finalStatus = 'fulfilled';
      } else if (pendingCount > 0) {
        finalStatus = 'fulfilling';
      } else if (fulfilledCount > 0) {
        // Partial success without pending → still failed if any item failed hard
        finalStatus = failedCount > 0 ? 'failed' : 'fulfilled';
      } else {
        finalStatus = 'skipped';
      }

      const firstError = errors[0] || null;
      const walletFail = finalStatus === 'failed' && isInsufficientBalanceMessage(firstError);

      // Supplier refused for balance and nothing was bought: wait for a top-up instead of failing.
      if (walletFail && fulfilledCount === 0 && pendingCount === 0 && !primaryG2bulkOrderId) {
        const nowIso = new Date().toISOString();
        const firstWait = order.fulfillment_status !== FS_AWAITING_SUPPLIER_FUNDS;
        if (firstWait) {
          await notifyTelegramLowWallet(serviceClient, {
            orderRef: String((order as { order_ref?: string }).order_ref ?? orderId),
            detail: firstError || ERR_INSUFFICIENT_SUPPLIER_BALANCE,
          });
        }
        await serviceClient.rpc('apply_g2bulk_fulfillment', {
          p_order_id: orderId,
          p_fulfillment_status: FS_AWAITING_SUPPLIER_FUNDS,
          p_metadata: {
            items: itemResults,
            reason: REASON_INSUFFICIENT_SUPPLIER_BALANCE,
            detail: firstError,
            awaiting_funds_checked_at: nowIso,
            ...(firstWait ? { awaiting_funds_since: nowIso } : {}),
          },
        });
        return jsonResponse({
          success: true,
          pending: true,
          fulfillmentStatus: FS_AWAITING_SUPPLIER_FUNDS,
          reason: REASON_INSUFFICIENT_SUPPLIER_BALANCE,
        });
      }

      if (walletFail) {
        await notifyTelegramLowWallet(serviceClient, {
          orderRef: String((order as { order_ref?: string }).order_ref ?? orderId),
          detail: firstError || ERR_INSUFFICIENT_SUPPLIER_BALANCE,
        });
      }

      await applyFulfillmentResult(serviceClient, orderId, finalStatus, {
        g2bulkOrderId: primaryG2bulkOrderId,
        deliveryItems: allDeliveryItems.length ? allDeliveryItems : null,
        metadata: {
          items: itemResults,
          fulfilledCount,
          failedCount,
          pendingCount,
          skippedCount,
          ...(walletFail
            ? {
              reason: REASON_INSUFFICIENT_SUPPLIER_BALANCE,
              failure_reason: REASON_INSUFFICIENT_SUPPLIER_BALANCE,
            }
            : {}),
        },
        error: finalStatus === 'failed'
          ? (walletFail ? ERR_INSUFFICIENT_SUPPLIER_BALANCE : firstError)
          : null,
      });

      if (finalStatus === 'failed') {
        return jsonResponse({
          success: false,
          message: walletFail ? ERR_INSUFFICIENT_SUPPLIER_BALANCE : (firstError || 'Fulfillment failed'),
          fulfillmentStatus: 'failed',
          reason: walletFail ? REASON_INSUFFICIENT_SUPPLIER_BALANCE : undefined,
          itemResults,
        }, walletFail ? 402 : 500);
      }

      return jsonResponse({
        success: true,
        fulfillmentStatus: finalStatus,
        pending: finalStatus === 'fulfilling',
        deliveryItems: allDeliveryItems.length ? allDeliveryItems : undefined,
        g2bulkOrderId: primaryG2bulkOrderId,
        itemResults,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Fulfillment failed';
      // Keep order fulfilling on abort/timeouts so a retry can finish delivery
      const soft = /abort|timed? ?out|deadline|network/i.test(message);
      await applyFulfillmentResult(serviceClient, orderId, soft ? 'fulfilling' : 'failed', {
        g2bulkOrderId: primaryG2bulkOrderId,
        error: message,
        metadata: { softError: soft, items: itemResults },
      });
      return jsonResponse({
        success: soft,
        pending: soft,
        message,
        fulfillmentStatus: soft ? 'fulfilling' : 'failed',
      }, soft ? 200 : 500);
    }
    };

    try {
      return await runFulfillment();
    } finally {
      await releaseFulfillmentLock();
    }
  }

  if (action === 'syncOrder') {
    if (!serviceAuth && !(userId && await isAdmin(userClient, userId))) {
      return jsonResponse({ success: false, message: 'Admin only' }, 403);
    }

    const orderId = String(body.orderId || '');
    if (!orderId) {
      return jsonResponse({ success: false, message: 'orderId required' }, 400);
    }
    
    const { data: order, error: orderErr } = await serviceClient
      .from('orders')
      .select('id, user_id, total, status, fulfillment_status, g2bulk_order_id, g2bulk_metadata')
      .eq('id', orderId)
      .maybeSingle();

    if (orderErr || !order) {
      return jsonResponse({ success: false, message: 'Order not found' }, 404);
    }

    const g2bulkOrderId = order.g2bulk_order_id 
      || (order.g2bulk_metadata as Record<string, any>)?.g2bulk_order_id 
      || (order.g2bulk_metadata as Record<string, any>)?.g2bulkOrderId;

    if (!g2bulkOrderId) {
      return jsonResponse({ success: false, message: 'Order has no G2Bulk supplier ID to sync' }, 400);
    }

    // Try polling the supplier directly to get the real status
    const metaType = (order.g2bulk_metadata as Record<string, any>)?.type;
    let finalStatus: 'fulfilled' | 'failed' | 'fulfilling' = 'fulfilling';
    let deliveryItems: string[] = [];
    let polledError: string | undefined = undefined;

    if (metaType === 'voucher') {
      const polled = await pollVoucherDelivery(apiKey!, Number(g2bulkOrderId));
      if (polled.ok) {
        finalStatus = 'fulfilled';
        deliveryItems = normalizeDeliveryItems(polled.items);
      } else {
        if (polled.terminal) finalStatus = 'failed';
        else finalStatus = 'fulfilling'; // still pending
        polledError = polled.error;
      }
    } else {
      // Top-up
      const polled = await pollGameOrderStatus(apiKey!, Number(g2bulkOrderId));
      if (polled.ok) {
        finalStatus = 'fulfilled';
      } else {
        if (polled.terminal) finalStatus = 'failed';
        else finalStatus = 'fulfilling';
        polledError = polled.error;
      }
    }

    // Apply the outcome using the existing webhook-like mechanism
    if (finalStatus === 'fulfilled' || finalStatus === 'failed') {
      await serviceClient.rpc('apply_g2bulk_fulfillment', {
        p_order_id: orderId,
        p_fulfillment_status: finalStatus,
        p_g2bulk_order_id: String(g2bulkOrderId),
        p_delivery_items: deliveryItems.length > 0 ? deliveryItems : undefined,
        p_error: polledError,
        p_metadata: {
          ...((order.g2bulk_metadata as Record<string, any>) || {}),
          sync_forced_at: new Date().toISOString(),
          terminal: finalStatus === 'failed'
        },
      });
      
      return jsonResponse({ 
        success: true, 
        fulfillmentStatus: finalStatus,
        message: `Order synced and marked as ${finalStatus}`
      });
    }

    return jsonResponse({ 
      success: true, 
      fulfillmentStatus: 'fulfilling',
      message: 'Order is still processing at supplier'
    });
  }

  if (action === 'syncCatalog') {
    if (!cronAuth && !serviceAuth && !(await isAdmin(userClient, userId!))) {
      return jsonResponse({ success: false, message: 'Admin only' }, 403);
    }

    const phase = String(body.phase || 'init');
    const hideManual = body.hideManual !== false;
    const now = new Date().toISOString();

    const { markup, roundStep } = await loadStorePricingSettings(serviceClient);
    const igdbAutoCover = await loadIgdbAutoCoverConfig(serviceClient);

    async function syncTopupGame(
      g: Json,
      syncNow: string,
    ): Promise<{ gamesSynced: number; offersSynced: number; offersSkipped: number; error?: string }> {
      const code = String(g.code || '').trim();
      if (!code) {
        return { gamesSynced: 0, offersSynced: 0, offersSkipped: 0 };
      }

      let gamesSynced = 0;
      let offersSynced = 0;
      let offersSkipped = 0;

      const meta = parseG2BulkGameMeta(code, String(g.name || code));
      const slug = slugify(code);
      const imageUrl = absImageUrl(g.image_url as string | undefined);

      // Empty is legitimate (all packs out of stock); a failed request is not.
      const [catalogues, topupReqs] = await Promise.all([
        fetchSupplierList(`/games/${encodeURIComponent(code)}/catalogue`, 'catalogues', { allowEmpty: true }),
        fetchTopupRequirements(code),
      ]);

      const description = buildTopupDescription(meta, topupReqs.notes);
      const displayName = meta.regionLabel !== 'Global'
        ? `${meta.baseName} (${meta.regionLabel})`
        : meta.baseName;

      const { data: existing } = await serviceClient
        .from('games')
        .select('id')
        .eq('g2bulk_game_code', code)
        .maybeSingle();

      const inferredPointsName = resolvePointsName(
        catalogues,
        code,
        meta.baseName,
        meta.baseKey,
      );

      const gameRow: Record<string, unknown> = {
        name_en: displayName,
        name_ar: displayName,
        slug,
        points_name: inferredPointsName || 'Top-up',
        image_url: imageUrl,
        description_en: description,
        description_ar: description,
        g2bulk_game_code: code,
        g2bulk_source_id: g.id ?? null,
        redemption_method: 'uid',
        catalog_source: 'g2bulk',
        catalog_segment: 'topup',
        active: catalogues.length > 0,
        show_in_carousel: false,
        g2bulk_synced_at: syncNow,
        parent_game_id: null,
        region_label: meta.regionLabel,
        servers: topupReqs.servers,
        topup_notes: topupReqs.notes || null,
      };
      if (topupReqs.fieldsKnown) {
        gameRow.topup_fields = topupReqs.fields;
      }

      let gameId = existing?.id as string | undefined;
      if (gameId) {
        const error = await updateGamePreservingCustomImages(serviceClient, gameId, gameRow);
        if (error) throw error;
      } else {
        const { data: bySlug } = await serviceClient
          .from('games')
          .select('id')
          .eq('slug', slug)
          .maybeSingle();
        if (bySlug?.id) {
          const error = await updateGamePreservingCustomImages(serviceClient, bySlug.id as string, gameRow);
          if (error) throw error;
          gameId = bySlug.id as string;
        } else {
          const { data: inserted, error } = await serviceClient
            .from('games')
            .insert(gameRow)
            .select('id')
            .single();
          if (error) throw error;
          gameId = inserted.id;
          gamesSynced += 1;
        }
      }

      // Optional: IGDB cover using first name word only (when admin enabled)
      if (gameId && igdbAutoCover.enabled) {
        await maybeApplyIgdbAutoCover(
          serviceClient,
          gameId,
          meta.baseName || displayName,
          igdbAutoCover,
        );
      }

      const liveNames: string[] = [];

      if (catalogues.length === 0) {
        await serviceClient.from('games').update({ active: false }).eq('id', gameId);
        return { gamesSynced, offersSynced, offersSkipped };
      }

      const { data: existingTopupOffers } = await serviceClient
        .from('offers')
        .select('id, g2bulk_catalogue_name, catalog_source, g2bulk_type, is_sale, pricing_mode, pricing_margin_percent, price, image_url, sale_image_url, image_custom, sale_image_custom')
        .eq('game_id', gameId);

      const existingByCatalogueName = new Map<string, Record<string, unknown>>();
      for (const row of existingTopupOffers || []) {
        const key = String(row.g2bulk_catalogue_name || '').trim();
        if (key && !existingByCatalogueName.has(key)) {
          existingByCatalogueName.set(key, row as Record<string, unknown>);
        }
      }

      const newOfferRows: Record<string, unknown>[] = [];
      const offerUpdateTasks: Array<{ id: string; row: Record<string, unknown>; existing: Record<string, unknown> }> = [];

      const queuedNames = new Set<string>();

      for (const item of catalogues) {
        const catalogueName = String(item.name || '').trim();
        if (!catalogueName) continue;
        liveNames.push(catalogueName);
        // offers_game_catalogue_uidx is unique per (game_id, name): a duplicate
        // name from the supplier would make the whole batch insert fail.
        if (queuedNames.has(catalogueName)) {
          offersSkipped += 1;
          continue;
        }

        const cost = Number(item.amount);
        if (!Number.isFinite(cost) || cost <= 0) {
          offersSkipped += 1;
          continue;
        }

        const catalogueRegion = parseRegionFromText(catalogueName);
        const offerRegion = catalogueRegion.regionLabel !== 'Global'
          ? catalogueRegion.regionLabel
          : meta.regionLabel;

        const displayName = formatCatalogueOfferName(
          catalogueName,
          code,
          meta.baseName,
          meta.baseKey,
        );

        const offerRow = {
          game_id: gameId,
          name_en: displayName,
          name_ar: displayName,
          price: priceFromCost(cost, markup, roundStep),
          region: offerRegion,
          g2bulk_type: 'topup',
          g2bulk_catalogue_name: catalogueName,
          g2bulk_catalogue_id: item.id ?? null,
          g2bulk_cost_usd: cost,
          catalog_source: 'g2bulk',
          active: true,
          description_en: displayName,
          description_ar: displayName,
          g2bulk_synced_at: syncNow,
        };

        queuedNames.add(catalogueName);
        const existingOffer = existingByCatalogueName.get(catalogueName);
        if (existingOffer?.id) {
          offerUpdateTasks.push({
            id: String(existingOffer.id),
            row: offerRow,
            existing: existingOffer,
          });
        } else {
          newOfferRows.push({
            ...offerRow,
            pricing_mode: 'auto',
          });
        }
        offersSynced += 1;
      }

      if (newOfferRows.length > 0) {
        const { error } = await serviceClient.from('offers').insert(newOfferRows);
        if (error) throw error;
      }

      for (let i = 0; i < offerUpdateTasks.length; i += 10) {
        const chunk = offerUpdateTasks.slice(i, i + 10);
        const results = await Promise.all(
          chunk.map((task) => updateOfferPreservingSale(serviceClient, task.id, task.row, markup, roundStep, task.existing)),
        );
        const firstErr = results.find(Boolean);
        if (firstErr) throw firstErr;
      }

      const liveNameSet = new Set(liveNames);
      const staleIds = (existingTopupOffers || [])
        .filter((stale) => (
          stale.catalog_source === 'g2bulk'
          && stale.g2bulk_type === 'topup'
          && !liveNameSet.has(String(stale.g2bulk_catalogue_name || '').trim())
        ))
        .map((stale) => stale.id);

      if (staleIds.length > 0) {
        await serviceClient.from('offers').update({ active: false }).in('id', staleIds);
      }

      return { gamesSynced, offersSynced, offersSkipped };
    }

    async function syncVoucherCatalog(
      syncNow: string,
      voucherFilter: {
        accountSyncCategoryIds: Set<number>;
        giftSyncCategoryIds: Set<number>;
        includeGiftCards: boolean;
      },
      batchOpts: { offset?: number; limit?: number } = {},
    ) {
      let gamesSynced = 0;
      let offersSynced = 0;
      let offersSkipped = 0;
      const errors: string[] = [];

      const [categories, products] = await Promise.all([
        fetchSupplierList('/category', 'categories'),
        fetchSupplierList('/products', 'products'),
      ]);
      const categoryMeta = new Map<number, { title: string; image_url: string | null; description: string }>();
      for (const cat of categories) {
        const id = Number(cat.id);
        if (!Number.isFinite(id)) continue;
        categoryMeta.set(id, {
          title: String(cat.title || `Category ${id}`),
          image_url: absImageUrl(cat.image_url as string | undefined),
          description: String(cat.description || '').trim(),
        });
      }

      const byCategory = new Map<number, { title: string; items: Json[] }>();

      for (const product of products) {
        const categoryId = Number(product.category_id);
        if (!Number.isFinite(categoryId)) continue;
        const meta = categoryMeta.get(categoryId);
        const title = meta?.title || String(product.category_title || `Category ${categoryId}`);
        if (!byCategory.has(categoryId)) {
          byCategory.set(categoryId, { title, items: [] });
        }
        byCategory.get(categoryId)!.items.push(product);
      }

      const allowedEntries: Array<[number, { title: string; items: Json[] }]> = [];
      const allLiveCategoryIds = new Set<number>();

      for (const [categoryId, group] of byCategory.entries()) {
        const meta = categoryMeta.get(categoryId);
        const title = meta?.title || group.title;
        const uiSegment = classifyVoucherSegment(title);
        // Accept any category the admin selected in either voucher lane so edge-case
        // keyword differences never drop a selected redeem product.
        const selectedDirectly = voucherFilter.accountSyncCategoryIds.has(categoryId)
          || (voucherFilter.includeGiftCards && voucherFilter.giftSyncCategoryIds.has(categoryId));
        const allowed = selectedDirectly || (
          uiSegment === 'gaming_account'
            ? voucherFilter.accountSyncCategoryIds.has(categoryId)
            : (voucherFilter.includeGiftCards && voucherFilter.giftSyncCategoryIds.has(categoryId))
        );
        if (!allowed) continue;
        allLiveCategoryIds.add(categoryId);
        allowedEntries.push([categoryId, group]);
      }

      // Batches resume by position across separate cron runs, and each run
      // re-reads the supplier list: sort so a reordered list never skips or
      // repeats a category.
      allowedEntries.sort(([a], [b]) => a - b);
      const totalCategories = allowedEntries.length;
      const offset = Math.max(0, Number(batchOpts.offset) || 0);
      const rawLimit = Number(batchOpts.limit) || 0;
      const batchEntries = rawLimit > 0
        ? allowedEntries.slice(offset, offset + rawLimit)
        : allowedEntries;
      const nextOffset = offset + batchEntries.length;
      const vouchersDone = rawLimit <= 0 || nextOffset >= totalCategories;

      const batchCategoryIds = batchEntries.map(([categoryId]) => categoryId);
      const { data: preloadedVoucherGames } = batchCategoryIds.length > 0
        ? await serviceClient
          .from('games')
          .select('id, g2bulk_source_id, slug')
          .eq('redemption_method', 'redeem_code')
          .in('g2bulk_source_id', batchCategoryIds)
        : { data: [] };

      const existingGameByCatId = new Map<number, string>();
      for (const g of preloadedVoucherGames || []) {
        const catId = Number(g.g2bulk_source_id);
        if (Number.isFinite(catId) && !existingGameByCatId.has(catId)) {
          existingGameByCatId.set(catId, String(g.id));
        }
      }

      const batchProductIds = batchEntries
        .flatMap(([, group]) => group.items.map((p) => Number(p.id)))
        .filter((id) => Number.isFinite(id));

      const existingOfferByProductId = new Map<number, Record<string, unknown>>();
      for (let i = 0; i < batchProductIds.length; i += 200) {
        const chunkIds = batchProductIds.slice(i, i + 200);
        const { data: existingRows } = await serviceClient
          .from('offers')
          .select('id, g2bulk_product_id, is_sale, pricing_mode, pricing_margin_percent, price, image_url, sale_image_url, image_custom, sale_image_custom')
          .in('g2bulk_product_id', chunkIds);
        for (const row of existingRows || []) {
          const pid = Number(row.g2bulk_product_id);
          if (Number.isFinite(pid) && !existingOfferByProductId.has(pid)) {
            existingOfferByProductId.set(pid, row as Record<string, unknown>);
          }
        }
      }

      for (const [categoryId, group] of batchEntries) {
        try {
          const meta = categoryMeta.get(categoryId);
          const title = meta?.title || group.title;
          const slug = slugify(`cards-${categoryId}-${title}`);
          const categoryImage = meta?.image_url
            || absImageUrl(group.items.find((item) => item.image_url)?.image_url as string | undefined);

          const gameRow = {
            name_en: title,
            name_ar: title,
            slug,
            points_name: 'Voucher',
            image_url: categoryImage,
            redemption_method: 'redeem_code',
            catalog_source: 'g2bulk',
            catalog_segment: 'voucher',
            g2bulk_source_id: categoryId,
            active: true,
            show_in_carousel: false,
            g2bulk_synced_at: syncNow,
            description_en: meta?.description || title,
            description_ar: meta?.description || title,
          };

          let gameId = existingGameByCatId.get(categoryId);
          if (gameId) {
            const error = await updateGamePreservingCustomImages(serviceClient, gameId, gameRow);
            if (error) throw error;
          } else {
            const { data: bySlug } = await serviceClient
              .from('games')
              .select('id')
              .eq('slug', slug)
              .maybeSingle();
            gameId = bySlug?.id as string | undefined;

            if (gameId) {
              const error = await updateGamePreservingCustomImages(serviceClient, gameId, gameRow);
              if (error) throw error;
            } else {
              const { data: inserted, error } = await serviceClient
                .from('games')
                .insert(gameRow)
                .select('id')
                .single();
              if (error) throw error;
              gameId = inserted.id;
              gamesSynced += 1;
            }
          }

          if (gameId && igdbAutoCover.enabled) {
            await maybeApplyIgdbAutoCover(serviceClient, gameId, title, igdbAutoCover);
          }

          const liveProductIdSet = new Set<number>();
          let hasInStockOffer = false;
          const newVoucherOffers: Record<string, unknown>[] = [];
          const updateVoucherOffers: Array<{ id: string; row: Record<string, unknown>; existing: Record<string, unknown> }> = [];

          for (const product of group.items) {
            const productId = Number(product.id);
            const stock = Number(product.stock ?? 0);
            const cost = Number(product.unit_price);
            // offers_g2bulk_product_uidx is unique: skip a repeated product id
            // instead of failing the whole category insert.
            if (!Number.isFinite(productId) || !Number.isFinite(cost) || cost <= 0 || liveProductIdSet.has(productId)) {
              offersSkipped += 1;
              continue;
            }

            liveProductIdSet.add(productId);
            if (stock > 0) hasInStockOffer = true;

            const offerTitle = String(product.title || `Product ${productId}`);
            const offerRegionMeta = parseRegionFromText(offerTitle);
            const offerRow = {
              game_id: gameId,
              name_en: offerTitle,
              name_ar: offerTitle,
              price: priceFromCost(cost, markup, roundStep),
              region: offerRegionMeta.regionLabel !== 'Global' ? offerRegionMeta.regionLabel : null,
              g2bulk_type: 'voucher',
              g2bulk_product_id: productId,
              g2bulk_cost_usd: cost,
              catalog_source: 'g2bulk',
              active: stock > 0,
              description_en: offerTitle,
              description_ar: offerTitle,
              g2bulk_synced_at: syncNow,
            };

            const existingOffer = existingOfferByProductId.get(productId);
            if (existingOffer?.id) {
              updateVoucherOffers.push({
                id: String(existingOffer.id),
                row: offerRow,
                existing: existingOffer,
              });
            } else {
              newVoucherOffers.push({
                ...offerRow,
                pricing_mode: 'auto',
              });
            }
            offersSynced += 1;
          }

          if (newVoucherOffers.length > 0) {
            const { error } = await serviceClient.from('offers').insert(newVoucherOffers);
            if (error) throw error;
          }

          for (let i = 0; i < updateVoucherOffers.length; i += 10) {
            const chunk = updateVoucherOffers.slice(i, i + 10);
            const results = await Promise.all(
              chunk.map((task) => updateOfferPreservingSale(serviceClient, task.id, task.row, markup, roundStep, task.existing)),
            );
            const firstErr = results.find(Boolean);
            if (firstErr) throw firstErr;
          }

          const { data: staleOffers } = await serviceClient
            .from('offers')
            .select('id, g2bulk_product_id')
            .eq('game_id', gameId)
            .eq('catalog_source', 'g2bulk')
            .eq('g2bulk_type', 'voucher');

          const staleOfferIds = (staleOffers || [])
            .filter((stale) => !liveProductIdSet.has(Number(stale.g2bulk_product_id)))
            .map((stale) => stale.id);
          if (staleOfferIds.length > 0) {
            await serviceClient.from('offers').update({ active: false }).in('id', staleOfferIds);
          }

          await serviceClient
            .from('games')
            .update({ active: hasInStockOffer })
            .eq('id', gameId);
        } catch (err) {
          errors.push(`voucher-${categoryId}: ${err instanceof Error ? err.message : 'sync failed'}`);
        }
      }

      if (vouchersDone) {
        const { data: staleVoucherGames } = await serviceClient
          .from('games')
          .select('id, g2bulk_source_id')
          .eq('catalog_source', 'g2bulk')
          .eq('redemption_method', 'redeem_code');

        const staleGameIds = (staleVoucherGames || [])
          .filter((game) => {
            const sourceId = Number(game.g2bulk_source_id);
            return !Number.isFinite(sourceId) || !allLiveCategoryIds.has(sourceId);
          })
          .map((game) => game.id);

        if (staleGameIds.length > 0) {
          await serviceClient.from('games').update({ active: false }).in('id', staleGameIds);
          await serviceClient.from('offers').update({ active: false }).in('game_id', staleGameIds);
        }
      }

      return {
        gamesSynced,
        offersSynced,
        offersSkipped,
        errors,
        totalCategories,
        offset,
        limit: rawLimit,
        nextOffset,
        vouchersDone,
      };
    }

    if (phase === 'init') {
      if (hideManual) {
        // Legacy hand-made rows only: products the owner delivers by hand (delivery_mode 'manual')
        // are real store products and stay on sale.
        const { data: ownerProducts } = await serviceClient
          .from('games')
          .select('id')
          .eq('delivery_mode', 'manual');
        const keepIds = (ownerProducts || []).map((row: { id: string }) => row.id);
        await serviceClient.from('games').update({ active: false })
          .eq('catalog_source', 'manual').neq('delivery_mode', 'manual');
        let legacyOffers = serviceClient.from('offers').update({ active: false }).eq('catalog_source', 'manual');
        if (keepIds.length) legacyOffers = legacyOffers.not('game_id', 'in', `(${keepIds.join(',')})`);
        await legacyOffers;
      }

      const [allValidGames, pruneSnapshot, savedPullSelection] = await Promise.all([
        fetchG2GamesPublic().then((rows) => filterValidG2Games(rows)),
        buildPullCatalogPruneSnapshot(),
        loadPullSelection(serviceClient),
      ]);
      const pullSelection = prunePullSelectionToCatalog(savedPullSelection, pruneSnapshot);
      const selectedCodes = new Set(pullSelection.topupSyncBaseKeys);
      const validGames = selectedCodes.size > 0
        ? allValidGames.filter((game) => {
          const code = String(game.code || '').trim();
          return code && selectedCodes.has(code);
        })
        : [];
      const includeGiftCards = body.includeGiftCards !== false;
      const totalVoucherCategories = new Set([
        ...pullSelection.accountSyncCategoryIds,
        ...(includeGiftCards ? pullSelection.giftSyncCategoryIds : []),
      ]).size;

      await serviceClient.from('store_settings').update({
        g2bulk_sync_state: {
          type: 'sync',
          gameEntries: validGames.map((g) => ({
            code: String(g.code || '').trim(),
            name: g.name,
            image_url: g.image_url,
            id: g.id,
          })),
          pullSelection,
          includeGiftCards,
          startedAt: now,
        },
      }).eq('id', 1);

      return jsonResponse({
        success: true,
        phase: 'init',
        totalGames: validGames.length,
        selectedGames: validGames.length,
        totalVoucherCategories,
        syncedAt: now,
      });
    }

    if (phase === 'games') {
      const offset = Math.max(0, Number(body.offset) || 0);
      const limit = Math.min(CATALOG_BATCH_MAX, Math.max(1, Number(body.limit) || CATALOG_BATCH_MAX));

      const { data: settingsRow } = await serviceClient
        .from('store_settings')
        .select('g2bulk_sync_state')
        .eq('id', 1)
        .maybeSingle();
      const state = settingsRow?.g2bulk_sync_state as Json | null;

      let validGames: Json[] = [];
      if (state?.type === 'sync' && Array.isArray(state.gameEntries)) {
        validGames = state.gameEntries as Json[];
      } else {
        validGames = filterValidG2Games(await fetchG2GamesPublic());
      }

      const totalGames = validGames.length;
      const batch = validGames.slice(offset, offset + limit);

      let gamesSynced = 0;
      let offersSynced = 0;
      let offersSkipped = 0;
      const errors: string[] = [];

      const batchResults = [] as Array<{ code: string; error: string | null; gamesSynced: number; offersSynced: number; offersSkipped: number }>;
      for (const g of batch) {
        const code = String(g.code || '').trim();
        try {
          const result = await syncTopupGame(g, now);
          batchResults.push({ code, error: null, ...result });
        } catch (err) {
          batchResults.push({
            code,
            error: `${code}: ${formatSyncError(err)}`,
            gamesSynced: 0,
            offersSynced: 0,
            offersSkipped: 0,
          });
        }
      }

      for (const result of batchResults) {
        if (result.error) errors.push(result.error);
        gamesSynced += result.gamesSynced;
        offersSynced += result.offersSynced;
        offersSkipped += result.offersSkipped;
      }

      const nextOffset = offset + batch.length;
      const gamesDone = nextOffset >= totalGames;

      return jsonResponse({
        success: true,
        phase: 'games',
        totalGames,
        offset,
        limit,
        nextOffset,
        gamesDone,
        gamesSynced,
        offersSynced,
        offersSkipped,
        errors: errors.slice(0, 20),
      });
    }

    if (phase === 'vouchers') {
      const { data: settingsRow } = await serviceClient
        .from('store_settings')
        .select('g2bulk_sync_state')
        .eq('id', 1)
        .maybeSingle();
      const state = settingsRow?.g2bulk_sync_state as Json | null;
      const pullSelection = normalizePullSelection(state?.pullSelection || await loadPullSelection(serviceClient));
      const includeGiftCards = state?.includeGiftCards !== false && body.includeGiftCards !== false;
      const offset = Math.max(0, Number(body.offset) || 0);
      const limit = body.limit != null
        ? Math.min(VOUCHER_BATCH_MAX, Math.max(1, Number(body.limit) || VOUCHER_BATCH_MAX))
        : 0;
      const result = await syncVoucherCatalog(
        now,
        {
          accountSyncCategoryIds: new Set(pullSelection.accountSyncCategoryIds),
          giftSyncCategoryIds: new Set(pullSelection.giftSyncCategoryIds),
          includeGiftCards,
        },
        { offset, limit },
      );
      return jsonResponse({
        success: true,
        phase: 'vouchers',
        totalCategories: result.totalCategories,
        offset: result.offset,
        limit: result.limit,
        nextOffset: result.nextOffset,
        vouchersDone: result.vouchersDone,
        gamesSynced: result.gamesSynced,
        offersSynced: result.offersSynced,
        offersSkipped: result.offersSkipped,
        errors: result.errors.slice(0, 20),
      });
    }

    if (phase === 'finalize') {
      const { data: settingsRow } = await serviceClient
        .from('store_settings')
        .select('g2bulk_sync_state')
        .eq('id', 1)
        .maybeSingle();
      const state = settingsRow?.g2bulk_sync_state as Json | null;
      const pullSelection = normalizePullSelection(state?.pullSelection || await loadPullSelection(serviceClient));
      const carouselBaseKeys = pullSelection.carouselBaseKeys;

      const [{ data: topupGames }, { data: voucherGames }] = await Promise.all([
        serviceClient
          .from('games')
          .select('id, g2bulk_game_code, name_en')
          .eq('catalog_source', 'g2bulk')
          .eq('redemption_method', 'uid')
          .not('g2bulk_game_code', 'is', null),
        serviceClient
          .from('games')
          .select('id, g2bulk_source_id, name_en')
          .eq('catalog_source', 'g2bulk')
          .eq('redemption_method', 'redeem_code'),
      ]);

      await serviceClient
        .from('games')
        .update({ show_in_carousel: false })
        .eq('catalog_source', 'g2bulk');

      const selectedCodes = new Set(pullSelection.topupSyncBaseKeys);
      const selectedVoucherIds = new Set([
        ...pullSelection.accountSyncCategoryIds,
        ...pullSelection.giftSyncCategoryIds,
      ]);

      const unselectedTopupIds = (topupGames || [])
        .filter((game) => {
          const code = String(game.g2bulk_game_code || '').trim();
          return !code || !selectedCodes.has(code);
        })
        .map((game) => game.id);
      if (unselectedTopupIds.length > 0) {
        await serviceClient.from('games').update({ active: false }).in('id', unselectedTopupIds);
        await serviceClient.from('offers').update({ active: false }).in('game_id', unselectedTopupIds);
      }

      const unselectedVoucherIds = (voucherGames || [])
        .filter((game) => {
          const sourceId = Number(game.g2bulk_source_id);
          return !Number.isFinite(sourceId) || !selectedVoucherIds.has(sourceId);
        })
        .map((game) => game.id);
      if (unselectedVoucherIds.length > 0) {
        await serviceClient.from('games').update({ active: false }).in('id', unselectedVoucherIds);
        await serviceClient.from('offers').update({ active: false }).in('game_id', unselectedVoucherIds);
      }

      const carouselIds: string[] = [];
      for (let i = 0; i < carouselBaseKeys.length; i++) {
        const targetKey = String(carouselBaseKeys[i] || '').trim();
        if (!targetKey) continue;

        if (targetKey.startsWith('voucher:')) {
          const categoryId = Number(targetKey.slice('voucher:'.length));
          if (!Number.isFinite(categoryId) || !selectedVoucherIds.has(categoryId)) continue;
          const matching = (voucherGames || []).filter((row) => (
            Number(row.g2bulk_source_id) === categoryId
          ));
          for (const game of matching) {
            carouselIds.push(game.id as string);
            await serviceClient
              .from('games')
              .update({ show_in_carousel: true, carousel_order: i })
              .eq('id', game.id);
          }
          continue;
        }

        const matching = (topupGames || []).filter((row) => {
          const code = String(row.g2bulk_game_code || '').trim();
          return code && code === targetKey && selectedCodes.has(code);
        });
        for (const game of matching) {
          carouselIds.push(game.id as string);
          await serviceClient
            .from('games')
            .update({ show_in_carousel: true, carousel_order: i })
            .eq('id', game.id);
        }
      }

      await serviceClient
        .from('store_settings')
        .update({ g2bulk_last_sync_at: now, updated_at: now, g2bulk_sync_state: null })
        .eq('id', 1);

      return jsonResponse({
        success: true,
        phase: 'finalize',
        syncedAt: now,
        carouselGames: carouselIds.length,
      });
    }

    return jsonResponse({ success: false, message: `Unknown sync phase: ${phase}` }, 400);
  }

  if (action === 'checkCatalog') {
    if (!cronAuth && !serviceAuth && !(await isAdmin(userClient, userId!))) {
      return jsonResponse({ success: false, message: 'Admin only' }, 403);
    }

    const phase = String(body.phase || 'init');
    const now = new Date().toISOString();

    async function checkTopupGame(code: string) {
      const result = {
        newOffers: 0,
        priceChanges: 0,
        removedOffers: 0,
        unchangedOffers: 0,
        errors: [] as string[],
        samples: {
          priceChanges: [] as Json[],
          newOffers: [] as Json[],
          removedOffers: [] as Json[],
        },
      };

      try {
        const { data: dbGame } = await serviceClient
          .from('games')
          .select('id, name_en')
          .eq('g2bulk_game_code', code)
          .eq('catalog_source', 'g2bulk')
          .maybeSingle();

        const catRes = await fetch(`${G2BULK_BASE}/games/${encodeURIComponent(code)}/catalogue`);
        const catPayload = await catRes.json().catch(() => ({}));
        const catalogues = Array.isArray(catPayload.catalogues) ? catPayload.catalogues : [];
        const liveByName = new Map<string, number>();

        for (const item of catalogues) {
          const name = String(item.name || '').trim();
          const cost = Number(item.amount);
          if (!name || !Number.isFinite(cost) || cost <= 0) continue;
          liveByName.set(name, cost);
        }

        const gameLabel = String(dbGame?.name_en || code);

        if (!dbGame?.id) {
          result.newOffers = liveByName.size;
          for (const [name] of liveByName) {
            pushCheckSample(result.samples.newOffers, { game: gameLabel, offer: name });
          }
          return result;
        }

        const { data: dbOffers } = await serviceClient
          .from('offers')
          .select('id, name_en, g2bulk_catalogue_name, g2bulk_cost_usd, active')
          .eq('game_id', dbGame.id)
          .eq('catalog_source', 'g2bulk')
          .eq('g2bulk_type', 'topup');

        const dbByName = new Map<string, { cost: number; active: boolean }>();
        for (const offer of dbOffers || []) {
          const name = String(offer.g2bulk_catalogue_name || offer.name_en || '').trim();
          if (!name) continue;
          dbByName.set(name, {
            cost: Number(offer.g2bulk_cost_usd ?? 0),
            active: offer.active !== false,
          });
        }

        for (const [name, liveCost] of liveByName) {
          const dbEntry = dbByName.get(name);
          if (!dbEntry) {
            result.newOffers += 1;
            pushCheckSample(result.samples.newOffers, { game: gameLabel, offer: name });
          } else if (Math.abs(dbEntry.cost - liveCost) > 0.001) {
            result.priceChanges += 1;
            pushCheckSample(result.samples.priceChanges, {
              game: gameLabel,
              offer: name,
              was: dbEntry.cost,
              now: liveCost,
            });
          } else {
            result.unchangedOffers += 1;
          }
        }

        for (const [name, dbEntry] of dbByName) {
          if (!liveByName.has(name) && dbEntry.active) {
            result.removedOffers += 1;
            pushCheckSample(result.samples.removedOffers, { game: gameLabel, offer: name });
          }
        }
      } catch (err) {
        result.errors.push(`${code}: ${err instanceof Error ? err.message : 'check failed'}`);
      }

      return result;
    }

    if (phase === 'init') {
      const validGames = filterValidG2Games(await fetchG2GamesPublic());
      const liveCodes = new Set(validGames.map((g) => String(g.code || '').trim()));

      const { data: dbGames } = await serviceClient
        .from('games')
        .select('id, g2bulk_game_code, name_en')
        .eq('catalog_source', 'g2bulk')
        .eq('redemption_method', 'uid')
        .not('g2bulk_game_code', 'is', null);

      const dbCodes = new Set(
        (dbGames || []).map((g) => String(g.g2bulk_game_code || '').trim()).filter(Boolean),
      );
      const newGameCodes = [...liveCodes].filter((code) => !dbCodes.has(code));
      const removedGames = (dbGames || []).filter((g) => {
        const code = String(g.g2bulk_game_code || '').trim();
        return code && !liveCodes.has(code);
      });

      await serviceClient.from('store_settings').update({
        g2bulk_sync_state: {
          type: 'check',
          gameEntries: validGames.map((g) => ({ code: String(g.code || '').trim() })),
          startedAt: now,
        },
      }).eq('id', 1);

      return jsonResponse({
        success: true,
        phase: 'init',
        totalGames: validGames.length,
        newGames: newGameCodes.length,
        removedGames: removedGames.length,
        samples: {
          newGames: newGameCodes.slice(0, 8),
          removedGames: removedGames.slice(0, 8).map((g) => String(g.name_en || g.g2bulk_game_code)),
        },
        errors: [],
      });
    }

    if (phase === 'games') {
      const offset = Math.max(0, Number(body.offset) || 0);
      const limit = Math.min(CATALOG_BATCH_MAX, Math.max(1, Number(body.limit) || CATALOG_BATCH_MAX));

      const { data: settingsRow } = await serviceClient
        .from('store_settings')
        .select('g2bulk_sync_state')
        .eq('id', 1)
        .maybeSingle();
      const state = settingsRow?.g2bulk_sync_state as Json | null;

      let codes: string[] = [];
      if (state?.type === 'check' && Array.isArray(state.gameEntries)) {
        codes = (state.gameEntries as Json[])
          .map((g) => String(g.code || '').trim())
          .filter(Boolean);
      } else {
        codes = filterValidG2Games(await fetchG2GamesPublic())
          .map((g) => String(g.code || '').trim());
      }

      const totalGames = codes.length;
      const batch = codes.slice(offset, offset + limit);
      const batchResults = await Promise.all(batch.map((code) => checkTopupGame(code)));

      const totals = {
        newOffers: 0,
        priceChanges: 0,
        removedOffers: 0,
        unchangedOffers: 0,
        errors: [] as string[],
        samples: {
          priceChanges: [] as Json[],
          newOffers: [] as Json[],
          removedOffers: [] as Json[],
        },
      };

      for (const row of batchResults) {
        totals.newOffers += row.newOffers;
        totals.priceChanges += row.priceChanges;
        totals.removedOffers += row.removedOffers;
        totals.unchangedOffers += row.unchangedOffers;
        totals.errors.push(...row.errors);
        for (const key of ['priceChanges', 'newOffers', 'removedOffers'] as const) {
          for (const item of row.samples[key]) {
            pushCheckSample(totals.samples[key], item);
          }
        }
      }

      const nextOffset = offset + batch.length;
      return jsonResponse({
        success: true,
        phase: 'games',
        totalGames,
        offset,
        limit,
        nextOffset,
        gamesDone: nextOffset >= totalGames,
        newOffers: totals.newOffers,
        priceChanges: totals.priceChanges,
        removedOffers: totals.removedOffers,
        unchangedOffers: totals.unchangedOffers,
        samples: totals.samples,
        errors: totals.errors.slice(0, 20),
      });
    }

    if (phase === 'vouchers') {
      const totals = {
        newOffers: 0,
        priceChanges: 0,
        removedOffers: 0,
        stockChanges: 0,
        unchangedOffers: 0,
        errors: [] as string[],
        samples: {
          priceChanges: [] as Json[],
          newOffers: [] as Json[],
          removedOffers: [] as Json[],
        },
      };

      try {
        const productsRes = await fetch(`${G2BULK_BASE}/products`);
        const productsPayload = await productsRes.json().catch(() => ({}));
        const products = Array.isArray(productsPayload.products) ? productsPayload.products : [];
        const liveById = new Map<number, { cost: number; inStock: boolean; title: string }>();

        for (const product of products) {
          const productId = Number(product.id);
          const cost = Number(product.unit_price);
          const stock = Number(product.stock ?? 0);
          if (!Number.isFinite(productId) || !Number.isFinite(cost) || cost <= 0) continue;
          liveById.set(productId, {
            cost,
            inStock: stock > 0,
            title: String(product.title || `Product ${productId}`),
          });
        }

        const { data: dbOffers } = await serviceClient
          .from('offers')
          .select('id, name_en, g2bulk_product_id, g2bulk_cost_usd, active')
          .eq('catalog_source', 'g2bulk')
          .eq('g2bulk_type', 'voucher');

        const dbById = new Map<number, { cost: number; active: boolean; title: string }>();
        for (const offer of dbOffers || []) {
          const productId = Number(offer.g2bulk_product_id);
          if (!Number.isFinite(productId)) continue;
          dbById.set(productId, {
            cost: Number(offer.g2bulk_cost_usd ?? 0),
            active: offer.active !== false,
            title: String(offer.name_en || `Product ${productId}`),
          });
        }

        for (const [productId, live] of liveById) {
          const dbEntry = dbById.get(productId);
          if (!dbEntry) {
            totals.newOffers += 1;
            pushCheckSample(totals.samples.newOffers, { game: 'Voucher', offer: live.title });
            continue;
          }

          if (Math.abs(dbEntry.cost - live.cost) > 0.001) {
            totals.priceChanges += 1;
            pushCheckSample(totals.samples.priceChanges, {
              game: 'Voucher',
              offer: live.title,
              was: dbEntry.cost,
              now: live.cost,
            });
          } else if (dbEntry.active !== live.inStock) {
            totals.stockChanges += 1;
          } else {
            totals.unchangedOffers += 1;
          }
        }

        for (const [productId, dbEntry] of dbById) {
          if (!liveById.has(productId) && dbEntry.active) {
            totals.removedOffers += 1;
            pushCheckSample(totals.samples.removedOffers, { game: 'Voucher', offer: dbEntry.title });
          }
        }
      } catch (err) {
        totals.errors.push(err instanceof Error ? err.message : 'Voucher check failed');
      }

      return jsonResponse({
        success: true,
        phase: 'vouchers',
        ...totals,
        errors: totals.errors.slice(0, 20),
      });
    }

    if (phase === 'finalize') {
      const initTotals = (body.initTotals as Json) || {};
      const gamesTotals = (body.gamesTotals as Json) || {};
      const vouchersTotals = (body.vouchersTotals as Json) || {};
      const initSamples = (body.initSamples as Json) || {};
      const gamesSamples = (body.gamesSamples as Json) || {};
      const vouchersSamples = (body.vouchersSamples as Json) || {};

      const summary = {
        newGames: Number(initTotals.newGames) || 0,
        removedGames: Number(initTotals.removedGames) || 0,
        newOffers: (Number(gamesTotals.newOffers) || 0) + (Number(vouchersTotals.newOffers) || 0),
        priceChanges: (Number(gamesTotals.priceChanges) || 0) + (Number(vouchersTotals.priceChanges) || 0),
        removedOffers: (Number(gamesTotals.removedOffers) || 0) + (Number(vouchersTotals.removedOffers) || 0),
        stockChanges: Number(vouchersTotals.stockChanges) || 0,
        unchangedOffers: (Number(gamesTotals.unchangedOffers) || 0) + (Number(vouchersTotals.unchangedOffers) || 0),
        samples: {
          newGames: Array.isArray(initSamples.newGames) ? initSamples.newGames.slice(0, 8) : [],
          removedGames: Array.isArray(initSamples.removedGames) ? initSamples.removedGames.slice(0, 8) : [],
          priceChanges: [
            ...(Array.isArray(gamesSamples.priceChanges) ? gamesSamples.priceChanges : []),
            ...(Array.isArray(vouchersSamples.priceChanges) ? vouchersSamples.priceChanges : []),
          ].slice(0, 8),
          newOffers: [
            ...(Array.isArray(gamesSamples.newOffers) ? gamesSamples.newOffers : []),
            ...(Array.isArray(vouchersSamples.newOffers) ? vouchersSamples.newOffers : []),
          ].slice(0, 8),
          removedOffers: [
            ...(Array.isArray(gamesSamples.removedOffers) ? gamesSamples.removedOffers : []),
            ...(Array.isArray(vouchersSamples.removedOffers) ? vouchersSamples.removedOffers : []),
          ].slice(0, 8),
        },
      };

      const totalChanges = summary.newGames + summary.removedGames
        + summary.newOffers + summary.priceChanges
        + summary.removedOffers + summary.stockChanges;
      const fullSummary = {
        ...summary,
        totalChanges,
        upToDate: totalChanges === 0,
      };

      await serviceClient.from('store_settings').update({
        g2bulk_last_check_at: now,
        g2bulk_check_summary: fullSummary,
        g2bulk_sync_state: null,
        updated_at: now,
      }).eq('id', 1);

      return jsonResponse({
        success: true,
        phase: 'finalize',
        summary: fullSummary,
        checkedAt: now,
      });
    }

    return jsonResponse({ success: false, message: `Unknown check phase: ${phase}` }, 400);
  }

  if (action === 'browseCatalog') {
    const { markup, roundStep } = await loadStorePricingSettings(serviceClient);
    const subAction = String(body.subAction || 'listGames');

    async function fetchG2GamesPublic() {
      const gamesRes = await fetch(`${G2BULK_BASE}/games`);
      const gamesPayload = await gamesRes.json().catch(() => ({}));
      return Array.isArray(gamesPayload.games) ? gamesPayload.games : [];
    }

    if (subAction === 'listPullCategories') {
      const [categoriesPayload, stockCounts] = await Promise.all([
        fetch(`${G2BULK_BASE}/category`).then((res) => res.json()).catch(() => ({})),
        fetchCategoryStockCounts(),
      ]);
      const categories = Array.isArray(categoriesPayload.categories) ? categoriesPayload.categories : [];
      const accounts: Json[] = [];
      const giftCards: Json[] = [];

      for (const category of categories) {
        const categoryId = Number(category.id);
        if (!Number.isFinite(categoryId)) continue;
        const title = String(category.title || `Category ${categoryId}`);
        const segment = classifyVoucherSegment(title);
        const row = {
          categoryId,
          title,
          image_url: absImageUrl(category.image_url as string | undefined),
          productCount: Number(category.product_count ?? 0),
          ...categoryStockFields(stockCounts, categoryId),
          synced: false,
        };
        if (segment === 'gaming_account') accounts.push(row);
        else giftCards.push(row);
      }

      accounts.sort((a, b) => String(a.title).localeCompare(String(b.title)));
      giftCards.sort((a, b) => String(a.title).localeCompare(String(b.title)));

      return jsonResponse({ success: true, accounts, giftCards, categories });
    }

    if (subAction === 'listGames') {
      const g2Games = await fetchG2GamesPublic();
      const games = g2Games
        .filter((g) => {
          const code = String(g.code || '').trim();
          return code && !SKIP_GAME_CODES.has(code.toLowerCase());
        })
        .map((g) => {
          const code = String(g.code || '').trim();
          const meta = parseG2BulkGameMeta(code, String(g.name || code));
          const displayName = meta.regionLabel !== 'Global'
            ? `${meta.baseName} (${meta.regionLabel})`
            : meta.baseName;
          return {
            id: `live:game:${code}`,
            slug: slugify(code),
            code,
            name_en: displayName,
            name_ar: displayName,
            points_name: 'Top-up',
            image_url: absImageUrl(g.image_url as string | undefined),
            logo_url: absImageUrl(g.image_url as string | undefined),
            redemption_method: 'uid',
            catalog_source: 'live',
            active: true,
            g2bulk_game_code: code,
          };
        });

      return jsonResponse({ success: true, games });
    }

    if (subAction === 'gameGroup') {
      const code = String(body.code || '').trim();
      if (!code) return jsonResponse({ success: false, message: 'code required' }, 400);

      const g2Games = await fetchG2GamesPublic();
      const g = g2Games.find((row) => String(row.code || '').trim() === code);
      if (!g) return jsonResponse({ success: false, message: 'Game not found' }, 404);

      const meta = parseG2BulkGameMeta(code, String(g.name || code));
      const displayName = meta.regionLabel !== 'Global'
        ? `${meta.baseName} (${meta.regionLabel})`
        : meta.baseName;

      const catRes = await fetch(`${G2BULK_BASE}/games/${encodeURIComponent(code)}/catalogue`);
      const catPayload = await catRes.json().catch(() => ({}));
      const catalogues = Array.isArray(catPayload.catalogues) ? catPayload.catalogues : [];

      const pointsName = resolvePointsName(catalogues, code, meta.baseName, meta.baseKey);
      const gameRow = {
        id: `live:game:${code}`,
        slug: slugify(code),
        code,
        name_en: displayName,
        name_ar: displayName,
        points_name: pointsName || 'Top-up',
        image_url: absImageUrl(g.image_url as string | undefined),
        catalog_source: 'live',
        redemption_method: 'uid',
        catalog_segment: 'topup',
        active: catalogues.length > 0,
        g2bulk_game_code: code,
      };

      const offers = catalogues
        .filter((item) => {
          const name = String(item.name || '').trim();
          const cost = Number(item.amount);
          return name && Number.isFinite(cost) && cost > 0;
        })
        .map((item) => {
          const catalogueName = String(item.name || '').trim();
          const cost = Number(item.amount);
          return {
            id: `live:topup:${code}:${catalogueName}`,
            game_id: gameRow.id,
            name_en: formatCatalogueOfferName(catalogueName, code, meta.baseName, meta.baseKey),
            name_ar: formatCatalogueOfferName(catalogueName, code, meta.baseName, meta.baseKey),
            price: priceFromCost(cost, markup, roundStep),
            region: meta.regionLabel,
            g2bulk_type: 'topup',
            g2bulk_game_code: code,
            g2bulk_catalogue_name: catalogueName,
            g2bulk_cost_usd: cost,
            catalog_source: 'live',
            active: true,
          };
        });

      return jsonResponse({ success: true, game: gameRow, offers });
    }

    if (subAction === 'vouchers') {
      const segmentFilter = String(body.segment || '').trim();
      const categoriesRes = await fetch(`${G2BULK_BASE}/category`);
      const categoriesPayload = await categoriesRes.json().catch(() => ({}));
      const categories = Array.isArray(categoriesPayload.categories) ? categoriesPayload.categories : [];
      const categoryMeta = new Map<number, { title: string; image_url: string | null; product_count: number }>();
      for (const cat of categories) {
        const id = Number(cat.id);
        if (!Number.isFinite(id)) continue;
        categoryMeta.set(id, {
          title: String(cat.title || `Category ${id}`),
          image_url: absImageUrl(cat.image_url as string | undefined),
          product_count: Number(cat.product_count ?? 0),
        });
      }

      const productsRes = await fetch(`${G2BULK_BASE}/products`);
      const productsPayload = await productsRes.json().catch(() => ({}));
      const products = Array.isArray(productsPayload.products) ? productsPayload.products : [];
      const byCategory = new Map<number, Json[]>();

      for (const product of products) {
        const categoryId = Number(product.category_id);
        if (!Number.isFinite(categoryId)) continue;
        if (!byCategory.has(categoryId)) byCategory.set(categoryId, []);
        byCategory.get(categoryId)!.push(product);
      }

      const games: Json[] = [];
      const offers: Json[] = [];

      const categoryIds = new Set<number>([
        ...categoryMeta.keys(),
        ...byCategory.keys(),
      ]);

      for (const categoryId of categoryIds) {
        const meta = categoryMeta.get(categoryId);
        const items = byCategory.get(categoryId) || [];
        const title = meta?.title || String(items[0]?.category_title || `Category ${categoryId}`);
        const uiSegment = classifyVoucherSegment(title);
        if (segmentFilter && uiSegment !== segmentFilter) continue;

        const gameId = `live:voucher:${categoryId}`;
        const categoryImage = meta?.image_url
          || absImageUrl(items.find((item) => item.image_url)?.image_url as string | undefined);
        const hasStock = items.some((item) => Number(item.stock ?? 0) > 0);

        games.push({
          id: gameId,
          slug: slugify(`cards-${categoryId}-${title}`),
          name_en: title,
          name_ar: title,
          image_url: categoryImage,
          redemption_method: 'redeem_code',
          catalog_source: 'live',
          catalog_segment: 'voucher',
          active: hasStock || items.length > 0 || (meta?.product_count ?? 0) > 0,
          g2bulk_source_id: categoryId,
          g2bulk_category_id: categoryId,
        });

        for (const product of items) {
          const productId = Number(product.id);
          const stock = Number(product.stock ?? 0);
          const cost = Number(product.unit_price);
          if (!Number.isFinite(productId) || !Number.isFinite(cost) || cost <= 0) continue;

          offers.push({
            id: `live:voucher:${productId}`,
            game_id: gameId,
            name_en: String(product.title || `Product ${productId}`),
            name_ar: String(product.title || `Product ${productId}`),
            price: priceFromCost(cost, markup, roundStep),
            g2bulk_type: 'voucher',
            g2bulk_product_id: productId,
            g2bulk_cost_usd: cost,
            catalog_source: 'live',
            active: stock > 0,
          });
        }
      }

      return jsonResponse({ success: true, games, offers, segment: segmentFilter || 'all' });
    }

    return jsonResponse({ success: false, message: `Unknown browse subAction: ${subAction}` }, 400);
  }

  if (action === 'ensureCatalogItems') {
    if (!userId) return jsonResponse({ success: false, message: 'Unauthorized' }, 401);

    // Creates games / offers rows from the live supplier catalogue: admins only (2026-11-14).
    // Customers buy synced packs; a live-only pack is refused at checkout with a clear message.
    // Nothing price-related comes from the request body: costs are re-read from G2Bulk here and
    // an item whose supplier cost can't be verified is skipped (2026-11-03 incident: a
    // client-sent price of -1 became a purchasable offer).
    const callerIsAdmin = await isAdmin(userClient, userId);
    if (!callerIsAdmin) {
      return jsonResponse({ success: false, message: 'Admin only', reason: 'admin_only' }, 403);
    }
    const items = (Array.isArray(body.items) ? body.items : []).slice(0, 20);
    const now = new Date().toISOString();

    const { markup, roundStep } = await loadStorePricingSettings(serviceClient);

    const resolved: { liveId: string; offerId: string }[] = [];
    const cataloguesByCode = new Map<string, Json[]>();

    for (const raw of items) {
      const liveId = String(raw.id || '');
      const g2bulkType = String(raw.g2bulk_type || 'topup');

      if (g2bulkType === 'topup') {
        const code = String(raw.g2bulk_game_code || '').trim();
        const catalogueName = String(raw.g2bulk_catalogue_name || '').trim();
        if (!code || !catalogueName) continue;

        let catalogues = cataloguesByCode.get(code);
        if (!catalogues) {
          catalogues = await fetchSupplierList(
            `/games/${encodeURIComponent(code)}/catalogue`,
            'catalogues',
            { allowEmpty: true },
          );
          cataloguesByCode.set(code, catalogues);
        }
        const liveCatalogue = catalogues.find(
          (row) => String(row?.name || '').trim() === catalogueName,
        );
        const cost = Number(liveCatalogue?.amount);
        if (!liveCatalogue || !Number.isFinite(cost) || cost <= 0) continue;

        const meta = parseG2BulkGameMeta(code, String(raw.game_name || code));
        const slug = slugify(code);

        const { data: existingGame } = await serviceClient
          .from('games')
          .select('id')
          .eq('g2bulk_game_code', code)
          .maybeSingle();

        const displayName = String(raw.game_name || `${meta.baseName} (${meta.regionLabel})`);

        const gameRow = {
          name_en: displayName,
          name_ar: displayName,
          slug,
          points_name: 'Top-up',
          redemption_method: 'uid',
          catalog_source: 'g2bulk',
          active: true,
          show_in_carousel: false,
          region_label: meta.regionLabel,
          g2bulk_game_code: code,
          g2bulk_synced_at: now,
        };

        let gameId = existingGame?.id as string | undefined;
        if (gameId) {
          // Customers resolve against existing games; only admins may rewrite them.
          if (callerIsAdmin) {
            const error = await updateGamePreservingCustomImages(serviceClient, gameId, gameRow);
            if (error) throw error;
          }
        } else {
          const { data: inserted, error: insertError } = await serviceClient
            .from('games')
            .insert(gameRow)
            .select('id')
            .single();
          if (insertError) throw insertError;
          gameId = inserted.id as string;
        }

        const offerDisplayName = formatCatalogueOfferName(
          catalogueName,
          code,
          meta.baseName,
          meta.baseKey,
        );

        const offerRow = {
          game_id: gameId,
          name_en: offerDisplayName,
          name_ar: offerDisplayName,
          price: priceFromCost(cost, markup, roundStep),
          g2bulk_type: 'topup',
          g2bulk_catalogue_name: catalogueName,
          g2bulk_catalogue_id: liveCatalogue.id ?? null,
          g2bulk_cost_usd: cost,
          catalog_source: 'g2bulk',
          active: true,
          region: meta.regionLabel,
          g2bulk_synced_at: now,
        };

        const { data: existingOffer } = await serviceClient
          .from('offers')
          .select('id')
          .eq('game_id', gameId)
          .eq('g2bulk_catalogue_name', catalogueName)
          .maybeSingle();

        let offerId = existingOffer?.id as string | undefined;
        if (offerId) {
          const error = await updateOfferPreservingSale(serviceClient, offerId, offerRow, markup, roundStep);
          if (error) throw error;
        } else {
          const { data: insertedOffer, error: offerError } = await serviceClient
            .from('offers')
            .insert({ ...offerRow, pricing_mode: 'auto' })
            .select('id')
            .single();
          if (offerError) throw offerError;
          offerId = insertedOffer.id as string;
        }

        if (offerId) resolved.push({ liveId, offerId });
        continue;
      }

      if (g2bulkType === 'voucher') {
        const productId = Number(raw.g2bulk_product_id);
        if (!Number.isFinite(productId)) continue;

        let offerId: string | undefined;
        const { data: existingOffer } = await serviceClient
          .from('offers')
          .select('id')
          .eq('g2bulk_product_id', productId)
          .maybeSingle();
        offerId = existingOffer?.id as string | undefined;

        if (!offerId) {
          const productRes = await fetch(`${G2BULK_BASE}/products/${productId}`);
          const productPayload = await productRes.json().catch(() => ({}));
          const product = productPayload.product || productPayload;
          const categoryId = Number(product.category_id);
          const title = String(product.category_title || product.title || `Product ${productId}`);
          const slug = slugify(`cards-${categoryId}-${title}`);
          const cost = Number(product.unit_price);
          if (!Number.isFinite(cost) || cost <= 0) continue;

          const { data: gameRow } = await serviceClient
            .from('games')
            .select('id')
            .eq('g2bulk_source_id', categoryId)
            .eq('redemption_method', 'redeem_code')
            .maybeSingle();

          let gameId = gameRow?.id as string | undefined;
          if (!gameId) {
            const { data: insertedGame } = await serviceClient
              .from('games')
              .insert({
                name_en: title,
                name_ar: title,
                slug,
                points_name: 'Voucher',
                redemption_method: 'redeem_code',
                catalog_source: 'g2bulk',
                catalog_segment: 'voucher',
                g2bulk_source_id: categoryId,
                active: true,
                show_in_carousel: false,
                g2bulk_synced_at: now,
              })
              .select('id')
              .single();
            gameId = insertedGame?.id as string;
          }

          const { data: insertedOffer } = await serviceClient
            .from('offers')
            .insert({
              game_id: gameId,
              name_en: String(product.title || `Product ${productId}`),
              name_ar: String(product.title || `Product ${productId}`),
              price: priceFromCost(cost, markup, roundStep),
              g2bulk_type: 'voucher',
              g2bulk_product_id: productId,
              g2bulk_cost_usd: cost,
              catalog_source: 'g2bulk',
              active: Number(product.stock ?? 0) > 0,
              g2bulk_synced_at: now,
            })
            .select('id')
            .single();
          offerId = insertedOffer?.id as string;
        }

        if (offerId) resolved.push({ liveId, offerId });
      }
    }

    return jsonResponse({ success: true, resolved });
  }

  if (action === 'listPullCatalog') {
    if (!(await isAdmin(userClient, userId!))) {
      return jsonResponse({ success: false, message: 'Admin only' }, 403);
    }

    try {
      const [savedSelection, catalog, databaseSelection] = await Promise.all([
        loadPullSelection(serviceClient),
        buildPullCatalogLists(serviceClient),
        buildDatabasePullSelectionFromDb(serviceClient),
      ]);
      const mergedSelection = mergePullSelections(savedSelection, databaseSelection);
      const selection = prunePullSelectionToCatalog(mergedSelection, catalog);
      const catalogMode = deriveCatalogMode(selection);
      let persisted = false;

      const shouldPersist = pullSelectionFingerprint(savedSelection) !== pullSelectionFingerprint(selection)
        || (isEmptyPullSelection(savedSelection) && !isEmptyPullSelection(databaseSelection));

      if (shouldPersist) {
        const { error: persistError } = await serviceClient
          .from('store_settings')
          .update({
            g2bulk_pull_selection: { ...selection, updatedAt: new Date().toISOString() },
            g2bulk_catalog_mode: catalogMode,
            updated_at: new Date().toISOString(),
          })
          .eq('id', 1);
        persisted = !persistError;
      }

      return jsonResponse({
        success: true,
        ...catalog,
        selection,
        databaseSelection,
        savedSelection,
        catalogMode,
        persisted,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'listPullCatalog failed';
      console.error('listPullCatalog', err);
      return jsonResponse({ success: false, message }, 500);
    }
  }

  if (action === 'savePullSelection') {
    if (!(await isAdmin(userClient, userId!))) {
      return jsonResponse({ success: false, message: 'Admin only' }, 403);
    }

    const [catalog, previousSelection] = await Promise.all([
      buildPullCatalogPruneSnapshot(),
      loadPullSelection(serviceClient),
    ]);
    const emptyCategoryIds = new Set(
      [...catalog.accounts, ...catalog.giftCards]
        .filter((row) => row.empty)
        .map((row) => Number(row.categoryId)),
    );
    const prunedSelection = prunePullSelectionToCatalog(normalizePullSelection({
      topupSyncBaseKeys: body.topupSyncBaseKeys,
      topupLiveBaseKeys: body.topupLiveBaseKeys,
      topupBaseKeys: body.topupBaseKeys,
      accountSyncCategoryIds: body.accountSyncCategoryIds,
      accountLiveCategoryIds: body.accountLiveCategoryIds,
      accountCategoryIds: body.accountCategoryIds,
      giftSyncCategoryIds: body.giftSyncCategoryIds,
      giftLiveCategoryIds: body.giftLiveCategoryIds,
      giftCategoryIds: body.giftCategoryIds,
      carouselBaseKeys: body.carouselBaseKeys,
    }), catalog);
    const selection = normalizePullSelection(dropNewlyChosenEmptyCategories(
      prunedSelection as unknown as Record<string, unknown>,
      previousSelection as unknown as Record<string, unknown>,
      emptyCategoryIds,
    ));
    const catalogMode = body.catalogMode === 'live' || body.catalogMode === 'sync'
      ? body.catalogMode
      : deriveCatalogMode(selection);
    const selectionPayload = {
      ...selection,
      updatedAt: new Date().toISOString(),
    };

    const { error } = await serviceClient
      .from('store_settings')
      .update({
        g2bulk_pull_selection: selectionPayload,
        g2bulk_catalog_mode: catalogMode,
        updated_at: new Date().toISOString(),
      })
      .eq('id', 1);

    if (error) {
      return jsonResponse({ success: false, message: error.message }, 500);
    }

    return jsonResponse({ success: true, selection: selectionPayload, catalogMode });
  }

  if (action === 'clearSyncedCatalog') {
    if (!(await isAdmin(userClient, userId!))) {
      return jsonResponse({ success: false, message: 'Admin only' }, 403);
    }

    const { count: offerCount } = await serviceClient
      .from('offers')
      .delete({ count: 'exact' })
      .eq('catalog_source', 'g2bulk');

    const { count: deletedGames } = await serviceClient
      .from('games')
      .delete({ count: 'exact' })
      .eq('catalog_source', 'g2bulk');

    await serviceClient.from('store_settings').update({
      g2bulk_last_sync_at: null,
      g2bulk_last_check_at: null,
      g2bulk_check_summary: null,
      g2bulk_sync_state: null,
      updated_at: new Date().toISOString(),
    }).eq('id', 1);

    return jsonResponse({
      success: true,
      cleared: true,
      offersRemoved: offerCount ?? 0,
      gamesRemoved: deletedGames ?? 0,
    });
  }

  return jsonResponse({ success: false, message: 'Unknown action' }, 400);
});