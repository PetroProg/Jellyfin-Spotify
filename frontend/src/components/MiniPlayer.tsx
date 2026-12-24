import React from 'react';
import { Play, Pause, SkipForward, Music2, Radio, ListMusic, Loader2 } from 'lucide-react';
import { usePlayerStore } from '../store/playerStore';
import { useSyncStore } from '../store/syncStore';
import { useI18nStore } from '../store/i18nStore';
import { useThemeStore } from '../store/themeStore';

export const MiniPlayer: React.FC = () => {
  const { t } = useI18nStore();
  const isGlass = useThemeStore((s) => s.theme === 'liquid-glass');
  const {
    currentTrack,
    isPlaying,
    isBuffering,
    togglePlay,
    nextTrack,
    currentTime,
    duration,
    setFullPlayerOpen,
    isQueueOpen,
    setQueueOpen
  } = usePlayerStore();
  const { isLocalActive, activeDeviceName } = useSyncStore();

  if (!currentTrack) return null;

  const trackDurSec = (currentTrack.duration_ms && currentTrack.duration_ms > 0) ? currentTrack.duration_ms / 1000 : 0;
  const effectiveDuration = Math.max(
    duration > 0 && isFinite(duration) ? duration : 0,
    trackDurSec,
    currentTime
  );
  const progressPercent = effectiveDuration > 0 ? Math.min(100, (currentTime / effectiveDuration) * 100) : 0;

  return (
    <div
      className={`md:hidden fixed z-30 select-none ${
        isGlass
          ? 'bottom-[calc(68px+max(10px,env(safe-area-inset-bottom)))] left-3 right-3'
          : 'bottom-[calc(56px+env(safe-area-inset-bottom))] left-2 right-2'
      }`}
    >
      <div
        onClick={() => setFullPlayerOpen(true)}
        className={`p-2 flex items-center justify-between cursor-pointer active:scale-[0.99] transition-transform relative overflow-hidden ${
          isGlass
            ? 'lg-dock rounded-[22px]'
            : 'bg-cat-surface0/95 backdrop-blur-md rounded-2xl shadow-2xl border border-cat-surface1/50'
        }`}
      >
        {/* Progress Bar line at bottom */}
        <div
          className={`absolute bottom-0 left-0 right-0 h-[2px] ${
            isGlass ? 'bg-white/15' : 'bg-cat-surface1'
          }`}
        >
          <div
            className={`h-full transition-all duration-300 ${
              isGlass ? 'bg-white/90' : 'bg-cat-mauve'
            }`}
            style={{ width: `${progressPercent}%` }}
          />
        </div>

        {/* Track Thumbnail & Info */}
        <div className="flex items-center gap-3 flex-1 min-w-0 pr-2">
          <div
            className={`w-11 h-11 overflow-hidden flex-shrink-0 flex items-center justify-center ${
              isGlass
                ? 'rounded-2xl bg-white/10 border border-white/20 shadow-md'
                : 'rounded-xl bg-cat-mantle border border-cat-surface1/40'
            }`}
          >
            {currentTrack.cover_url ? (
              <img src={currentTrack.cover_url} alt="" className="w-full h-full object-cover" />
            ) : (
              <Music2 className="w-5 h-5 text-cat-mauve" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h4 className="text-sm font-semibold text-cat-text truncate leading-tight">
              {currentTrack.title}
            </h4>
            {!isLocalActive && activeDeviceName ? (
              <p className="text-xs text-cat-green flex items-center gap-1 truncate leading-tight mt-0.5">
                <Radio className="w-3 h-3 animate-pulse" />
                <span>{t('Playing on:', 'Играет на:')} {activeDeviceName}</span>
              </p>
            ) : (
              <p className="text-xs text-cat-subtext0 truncate leading-tight mt-0.5">
                {currentTrack.artist}
              </p>
            )}
          </div>
        </div>

        {/* Playback Controls */}
        <div className="flex items-center gap-1 flex-shrink-0" onClick={(e) => e.stopPropagation()}>
          <button
            onClick={() => setQueueOpen(true)}
            title={t('Play Queue', 'Очередь воспроизведения')}
            className={`w-8 h-8 flex items-center justify-center active:scale-95 transition-all rounded-full ${
              isQueueOpen ? 'text-cat-peach bg-cat-peach/15' : 'text-cat-subtext0 hover:text-cat-text'
            }`}
          >
            <ListMusic className="w-4 h-4" />
          </button>
          <button
            onClick={togglePlay}
            className={`w-9 h-9 rounded-full flex items-center justify-center active:scale-95 transition-all ${
              isGlass
                ? 'lg-play-btn'
                : 'bg-cat-mauve text-cat-base hover:opacity-90 shadow-md'
            }`}
          >
            {isPlaying && isBuffering ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : isPlaying ? (
              <Pause className="w-4 h-4 fill-current" />
            ) : (
              <Play className="w-4 h-4 fill-current ml-0.5" />
            )}
          </button>
          <button
            onClick={nextTrack}
            className="w-9 h-9 text-cat-subtext0 hover:text-cat-text flex items-center justify-center active:scale-95 transition-all"
          >
            <SkipForward className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
