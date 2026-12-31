import type React from 'react';

/**
 * Rewrites high-resolution album art CDN URLs (Deezer 1000x1000, Spotify 640x640,
 * Apple/iTunes 600x600+) into appropriately sized thumbnails for track rows and cards.
 *
 * Why this matters:
 * A single 1000x1000 JPEG decodes to a 4 MB uncompressed RGBA GPU texture (~120-180 KB on wire).
 * Rendering 30-60 rows with 1000x1000 covers consumes 120-240 MB of GPU memory and triggers
 * heavy decode/downsample stalls during fast scrolling.
 * A 120x120 thumbnail is ~3-7 KB on wire (~56 KB GPU RGBA) — 30-70x lighter while remaining
 * crisp at 3x DPR for 40x40px track rows.
 *
 * Full-resolution `cover_url` is preserved untouched for FullPlayer, PlaylistHeader,
 * LiquidBackdrop, and MediaSession artwork.
 */

export type CoverThumbSize = 'sm' | 'md';

const thumbUrlCache = new Map<string, string>();
const MAX_THUMB_CACHE = 4000;

export function getCoverThumbUrl(
  url: string | null | undefined,
  size: CoverThumbSize = 'sm'
): string {
  if (!url) return '';
  const cacheKey = `${size}:${url}`;
  const cached = thumbUrlCache.get(cacheKey);
  if (cached !== undefined) return cached;

  let result = url;

  if (url.includes('dzcdn.net/images/')) {
    // Deezer CDN: /1000x1000-000000-80-0-0.jpg -> /120x120-000000-80-0-0.jpg or /250x250-...
    const targetDim = size === 'sm' ? '120x120' : '250x250';
    result = url.replace(/\/\d{3,4}x\d{3,4}(-[^/?#]+)?/, `/${targetDim}$1`);
  } else if (url.includes('scdn.co/image/') || url.includes('spotifycdn.com/image/')) {
    // Spotify CDN size prefixes:
    //   ab67616d0000b273 = 640x640
    //   ab67616d00001e02 = 300x300
    //   ab67616d00004851 = 64x64
    const targetPrefix = size === 'sm' ? 'ab67616d00004851' : 'ab67616d00001e02';
    result = url.replace(/ab67616d0000b273/i, targetPrefix);
  } else if (url.includes('mzstatic.com/image/thumb/')) {
    // Apple / iTunes CDN: /600x600bb.jpg or /1000x1000bb.jpg -> /120x120bb.jpg or /300x300bb.jpg
    const targetDim = size === 'sm' ? '120x120' : '300x300';
    result = url.replace(/\/\d{3,4}x\d{3,4}(bb[^/?#]*)/i, `/${targetDim}$1`);
  }

  if (thumbUrlCache.size >= MAX_THUMB_CACHE) {
    thumbUrlCache.clear();
  }
  thumbUrlCache.set(cacheKey, result);
  return result;
}

/**
 * Fallback handler for `<img>` onError: if a CDN thumbnail variant ever fails to load,
 * transparently fall back once to the original full-resolution URL.
 */
export function handleCoverThumbError(
  e: React.SyntheticEvent<HTMLImageElement>,
  originalUrl: string | null | undefined
): void {
  const img = e.currentTarget;
  if (originalUrl && img.dataset.thumbFallback !== '1' && img.src !== originalUrl) {
    img.dataset.thumbFallback = '1';
    img.src = originalUrl;
  }
}
