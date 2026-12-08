/**
 * Supplier (G2Bulk) product art → the file name of our mirrored WebP copy.
 * Shared by scripts/mirror-images.mjs (writes public/img/m/<key>-s|l.webp) and
 * src/lib/imageUtils.js (swaps the URL), so both always agree. No imports:
 * the build script loads this file directly in Node.
 */
const SUPPLIER_ART = /^https:\/\/(?:cdn|api)\.g2bulk\.com\/images\/([^/?#]+)\.(?:png|jpe?g|webp)(?:[?#].*)?$/i;

/** "Google%20Play.webp" → "google-play"; null when the URL is not supplier art. */
export function supplierArtKey(url) {
  if (!url || typeof url !== 'string') return null;
  const match = url.trim().match(SUPPLIER_ART);
  if (!match) return null;
  let name = match[1];
  try {
    name = decodeURIComponent(name);
  } catch {
    // keep the raw name
  }
  const key = name.toLowerCase().replace(/[^a-z0-9_.]+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  return key || null;
}
