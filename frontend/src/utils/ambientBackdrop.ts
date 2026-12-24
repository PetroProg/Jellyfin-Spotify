import { useEffect, useState } from 'react';

export interface AmbientBackdropResult {
  url: string | null;
  needsCssBlur: boolean;
}

const MAX_CACHE_ENTRIES = 40;
const ambientCache = new Map<string, AmbientBackdropResult>();
const inFlight = new Map<string, Promise<AmbientBackdropResult>>();

function rememberResult(key: string, value: AmbientBackdropResult) {
  if (ambientCache.has(key)) {
    ambientCache.delete(key);
  }
  ambientCache.set(key, value);
  if (ambientCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = ambientCache.keys().next().value;
    if (oldestKey !== undefined) {
      ambientCache.delete(oldestKey);
    }
  }
}

/**
 * Downscales and pre-blurs album artwork once onto a tiny offscreen canvas (48×48).
 * Stretching this tiny texture across the viewport lets the GPU use cheap bilinear
 * filtering instead of running an expensive 76px CSS Gaussian blur on every repaint.
 */
function buildAmbientTexture(src: string): Promise<AmbientBackdropResult> {
  const cached = ambientCache.get(src);
  if (cached) return Promise.resolve(cached);

  const pending = inFlight.get(src);
  if (pending) return pending;

  const task = new Promise<AmbientBackdropResult>((resolve) => {
    if (typeof document === 'undefined' || typeof Image === 'undefined') {
      resolve({ url: src, needsCssBlur: true });
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';

    let settled = false;
    const finish = (result: AmbientBackdropResult) => {
      if (settled) return;
      settled = true;
      rememberResult(src, result);
      inFlight.delete(src);
      resolve(result);
    };

    const timer = window.setTimeout(() => {
      finish({ url: src, needsCssBlur: true });
    }, 4500);

    img.onload = () => {
      window.clearTimeout(timer);
      try {
        // Two-stage downscale (12×12 -> 48×48) + slight canvas blur produces a smooth ambient wash
        // across all browsers/WebViews even if CanvasRenderingContext2D.filter is unsupported
        const tiny = document.createElement('canvas');
        tiny.width = 12;
        tiny.height = 12;
        const tinyCtx = tiny.getContext('2d');
        if (!tinyCtx) {
          finish({ url: src, needsCssBlur: true });
          return;
        }
        tinyCtx.imageSmoothingEnabled = true;
        tinyCtx.imageSmoothingQuality = 'high';
        tinyCtx.drawImage(img, 0, 0, 12, 12);

        const out = document.createElement('canvas');
        out.width = 48;
        out.height = 48;
        const outCtx = out.getContext('2d');
        if (!outCtx) {
          finish({ url: src, needsCssBlur: true });
          return;
        }
        outCtx.imageSmoothingEnabled = true;
        outCtx.imageSmoothingQuality = 'high';
        if ('filter' in outCtx) {
          outCtx.filter = 'blur(4px) saturate(1.45) brightness(0.75)';
        }
        outCtx.drawImage(tiny, -6, -6, 60, 60);

        const dataUrl = out.toDataURL('image/jpeg', 0.72);
        finish({ url: dataUrl, needsCssBlur: false });
      } catch (_) {
        // Cross-origin image without CORS headers: fall back to moderate CSS blur
        finish({ url: src, needsCssBlur: true });
      }
    };

    img.onerror = () => {
      window.clearTimeout(timer);
      finish({ url: src, needsCssBlur: true });
    };

    img.src = src;
  });

  inFlight.set(src, task);
  return task;
}

export function useAmbientCover(coverUrl: string | null | undefined, enabled: boolean): AmbientBackdropResult {
  const [result, setResult] = useState<AmbientBackdropResult>(() => {
    if (!enabled || !coverUrl) return { url: null, needsCssBlur: false };
    return ambientCache.get(coverUrl) || { url: null, needsCssBlur: false };
  });

  useEffect(() => {
    if (!enabled || !coverUrl) {
      setResult({ url: null, needsCssBlur: false });
      return;
    }

    const cached = ambientCache.get(coverUrl);
    if (cached) {
      setResult(cached);
      return;
    }

    let cancelled = false;
    buildAmbientTexture(coverUrl).then((res) => {
      if (!cancelled) {
        setResult(res);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [coverUrl, enabled]);

  return result;
}
