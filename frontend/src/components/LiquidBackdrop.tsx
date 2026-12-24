import React, { useEffect, useState } from 'react';
import { useThemeStore } from '../store/themeStore';
import { usePlayerStore } from '../store/playerStore';

/**
 * Full-viewport ambient blurred cover-art backdrop for the Liquid Glass theme.
 * Renders nothing when Catppuccin Mocha is active.
 */
export const LiquidBackdrop: React.FC<{ coverOverride?: string | null }> = ({ coverOverride }) => {
  const theme = useThemeStore((s) => s.theme);
  const trackCover = usePlayerStore((s) => s.currentTrack?.cover_url || null);
  const activeCover = coverOverride !== undefined ? coverOverride : trackCover;

  const [displayedCover, setDisplayedCover] = useState<string | null>(activeCover);
  const [previousCover, setPreviousCover] = useState<string | null>(null);
  const [fadingIn, setFadingIn] = useState(false);

  useEffect(() => {
    if (theme !== 'liquid-glass') return;
    if (activeCover === displayedCover) return;

    setPreviousCover(displayedCover);
    setDisplayedCover(activeCover);
    setFadingIn(true);

    const timer = window.setTimeout(() => {
      setPreviousCover(null);
      setFadingIn(false);
    }, 900);

    return () => window.clearTimeout(timer);
  }, [activeCover, displayedCover, theme]);

  if (theme !== 'liquid-glass') return null;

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
      {previousCover && (
        <img
          src={previousCover}
          alt=""
          decoding="async"
          className="absolute inset-0 w-full h-full object-cover scale-125 blur-[76px] saturate-[1.45] brightness-[0.72] opacity-75 transition-opacity duration-700"
        />
      )}

      {/* Current blurred album artwork */}
      {displayedCover && (
        <img
          key={displayedCover}
          src={displayedCover}
          alt=""
          decoding="async"
          className={`absolute inset-0 w-full h-full object-cover scale-125 blur-[76px] saturate-[1.45] brightness-[0.74] transition-opacity duration-700 ${
            fadingIn ? 'opacity-90' : 'opacity-85'
          }`}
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
};
