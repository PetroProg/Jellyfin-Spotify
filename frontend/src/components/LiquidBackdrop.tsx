import React, { useEffect, useState } from 'react';
import { useThemeStore } from '../store/themeStore';
import { usePlayerStore } from '../store/playerStore';
import { AmbientBackdropResult, useAmbientCover } from '../utils/ambientBackdrop';

/**
 * Full-viewport ambient blurred cover-art backdrop for the Liquid Glass theme.
 * Uses a tiny pre-blurred offscreen canvas texture so the GPU never runs a 76px
 * full-screen Gaussian blur filter on repaints. Renders nothing when Catppuccin Mocha is active.
 */
export const LiquidBackdrop: React.FC<{ coverOverride?: string | null }> = React.memo(({ coverOverride }) => {
  const theme = useThemeStore((s) => s.theme);
  const isGlass = theme === 'liquid-glass';
  const trackCover = usePlayerStore((s) => s.currentTrack?.cover_url || null);
  const isFullPlayerOpen = usePlayerStore((s) => s.isFullPlayerOpen);
  const activeCover = coverOverride !== undefined ? coverOverride : trackCover;

  const ambient = useAmbientCover(activeCover, isGlass);
  const [displayed, setDisplayed] = useState<AmbientBackdropResult>(ambient);
  const [previous, setPrevious] = useState<AmbientBackdropResult | null>(null);
  const [fadingIn, setFadingIn] = useState(false);

  useEffect(() => {
    if (!isGlass) return;
    if (ambient.url === displayed.url) return;

    setPrevious(displayed.url ? displayed : null);
    setDisplayed(ambient);
    setFadingIn(true);

    const timer = window.setTimeout(() => {
      setPrevious(null);
      setFadingIn(false);
    }, 750);

    return () => window.clearTimeout(timer);
  }, [ambient.url, ambient.needsCssBlur, displayed.url, isGlass]);

  if (!isGlass || (isFullPlayerOpen && coverOverride === undefined)) return null;

  const imgClass = (needsCssBlur: boolean) =>
    needsCssBlur
      ? 'absolute inset-0 w-full h-full object-cover scale-110 blur-[28px] saturate-[1.35] brightness-[0.72] transition-opacity duration-700'
      : 'absolute inset-0 w-full h-full object-cover scale-110 transition-opacity duration-700';

  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 z-0 pointer-events-none overflow-hidden select-none bg-[#23222c]"
    >
      {/* Ambient default atmospheric mist (always present beneath cover art) */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 18% 15%, rgba(126, 108, 178, 0.42) 0%, transparent 52%), ' +
            'radial-gradient(circle at 82% 24%, rgba(152, 146, 174, 0.34) 0%, transparent 50%), ' +
            'radial-gradient(circle at 52% 88%, rgba(84, 78, 118, 0.45) 0%, transparent 58%), ' +
            'linear-gradient(145deg, #3c3a48 0%, #2a2934 52%, #1d1c25 100%)',
        }}
      />

      {/* Previous cover during crossfade */}
      {previous?.url && (
        <img
          src={previous.url}
          alt=""
          decoding="async"
          className={`${imgClass(previous.needsCssBlur)} opacity-75`}
        />
      )}

      {/* Current pre-blurred ambient album artwork */}
      {displayed.url && (
        <img
          key={displayed.url}
          src={displayed.url}
          alt=""
          decoding="async"
          className={`${imgClass(displayed.needsCssBlur)} ${fadingIn ? 'opacity-90' : 'opacity-85'}`}
        />
      )}

      {/* Smoked glass mist scrim & soft vignette for guaranteed contrast */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse at 50% 18%, rgba(255, 255, 255, 0.08) 0%, rgba(22, 21, 30, 0.28) 60%, rgba(14, 14, 20, 0.56) 100%)',
        }}
      />
      <div className="absolute inset-0 bg-[#1a1924]/30" />
    </div>
  );
});
