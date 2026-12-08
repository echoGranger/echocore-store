import { localizeImageUrl } from './localImages';
import { supplierArtKey } from './supplierArt';

const SUPABASE_OBJECT_PATH =
  /^(https?:\/\/[^/]+)\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/;

const BASE = (import.meta.env?.BASE_URL || '/').replace(/\/?$/, '/');
/** Supplier art mirrored at build time by scripts/mirror-images.mjs (names from its manifest). */
const MIRRORED = new Set(String(import.meta.env?.VITE_IMAGE_MIRROR || '').split(',').filter(Boolean));
/** Slots up to this width get the 480 px copy; wider slots get the 1280 px copy. */
const MIRROR_SMALL_MAX = 640;

/**
 * Our own small WebP copy of a supplier image (public/img/m), or null when
 * the image was not mirrored (then the original URL is used as before).
 */
export function mirroredImageUrl(url, width, mirrored = MIRRORED) {
  if (mirrored.size === 0) return null;
  const name = supplierArtKey(url);
  if (!name || !mirrored.has(name)) return null;
  const size = !width || width > MIRROR_SMALL_MAX ? 'l' : 's';
  return `${BASE}img/m/${name}-${size}.webp`;
}

/**
 * Resize/compress Supabase Storage images via the render endpoint.
 * Non-Supabase URLs (placeholders, external CDNs) pass through unchanged.
 */
export function optimizeImageUrl(rawUrl, options = {}) {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
  const url = localizeImageUrl(rawUrl);
  if (url !== rawUrl) return url;
  const mirrored = mirroredImageUrl(url, options.width);
  if (mirrored) return mirrored;
  if (url.startsWith('data:') || url.startsWith('blob:') || url.includes('/render/image/')) {
    return url;
  }

  const match = url.match(SUPABASE_OBJECT_PATH);
  if (!match) return url;

  const [, origin, bucket, objectPath] = match;
  const params = new URLSearchParams();
  const { width, height, quality = 80, resize = 'cover' } = options;

  if (width) params.set('width', String(Math.round(width)));
  if (height) params.set('height', String(Math.round(height)));
  if (quality) params.set('quality', String(Math.round(quality)));
  if (resize) params.set('resize', resize);

  const query = params.toString();
  return `${origin}/storage/v1/render/image/public/${bucket}/${objectPath}${query ? `?${query}` : ''}`;
}

/** Preset sizes tuned for layout slots (not full original uploads). */
export const IMAGE_PRESETS = {
  carouselCover: { width: 1280, quality: 72 },
  carouselLogo: { width: 140, height: 48, quality: 80, resize: 'contain' },
  cardCover: { width: 640, quality: 78 },
  heroCover: { width: 960, quality: 80 },
  colorSample: { width: 48, quality: 60 },
  thumb: { width: 112, height: 112, quality: 75, resize: 'cover' },
};

export function presetImageUrl(url, preset) {
  const options = IMAGE_PRESETS[preset];
  return options ? optimizeImageUrl(url, options) : url;
}