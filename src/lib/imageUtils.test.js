import { describe, expect, it } from 'vitest';
import { mirroredImageUrl } from './imageUtils';

const MIRROR = new Set(['mongil_star_dive', 'brand_itunes_giftcards', 'google-play']);

describe('mirroredImageUrl', () => {
  it('uses the small copy for card-sized slots and the large one for wide slots', () => {
    const src = 'https://cdn.g2bulk.com/images/mongil_star_dive.png';
    expect(mirroredImageUrl(src, 320, MIRROR)).toBe('/img/m/mongil_star_dive-s.webp');
    expect(mirroredImageUrl(src, 640, MIRROR)).toBe('/img/m/mongil_star_dive-s.webp');
    expect(mirroredImageUrl(src, 1280, MIRROR)).toBe('/img/m/mongil_star_dive-l.webp');
    expect(mirroredImageUrl(src, undefined, MIRROR)).toBe('/img/m/mongil_star_dive-l.webp');
  });

  it('matches both supplier hosts, any case and a query string', () => {
    expect(mirroredImageUrl('https://api.g2bulk.com/images/Brand_iTunes_GiftCards.JPG?v=2', 320, MIRROR))
      .toBe('/img/m/brand_itunes_giftcards-s.webp');
  });

  it('handles supplier file names with spaces', () => {
    expect(mirroredImageUrl('https://cdn.g2bulk.com/images/Google%20Play.webp', 320, MIRROR))
      .toBe('/img/m/google-play-s.webp');
  });

  it('keeps the original when the image was not mirrored or is not supplier art', () => {
    expect(mirroredImageUrl('https://cdn.g2bulk.com/images/unknown.png', 320, MIRROR)).toBeNull();
    expect(mirroredImageUrl('https://example.com/images/mongil_star_dive.png', 320, MIRROR)).toBeNull();
    expect(mirroredImageUrl('https://cdn.g2bulk.com/images/mongil_star_dive.png', 320, new Set())).toBeNull();
    expect(mirroredImageUrl('', 320, MIRROR)).toBeNull();
  });
});
