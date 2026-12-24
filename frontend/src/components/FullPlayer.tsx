import React, { useState } from 'react';
import { 
  ChevronDown, Heart, Shuffle, SkipBack, Play, Pause, 
  SkipForward, Repeat, Repeat1, Music2, Sparkles,
  Ban, Radio, ListMusic, Loader2
} from 'lucide-react';
import { usePlayerStore, hasLikedTrackId } from '../store/playerStore';
import { useSyncStore } from '../store/syncStore';
import { AddToPlaylistModal } from './AddToPlaylistModal';
import { ArtistLinks } from './ArtistLinks';
import { toast } from '../store/toastStore';
import { useI18nStore } from '../store/i18nStore';
import { useThemeStore } from '../store/themeStore';
import { formatQualityLabel, getPreferredStreamFormat } from '../utils/networkQuality';
import { useAmbientCover } from '../utils/ambientBackdrop';

const formatFullPlayerTime = (seconds: number) => {
  if (!seconds || isNaN(seconds) || !isFinite(seconds)) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
};

const FullPlayerTimeline: React.FC<{ isGlass: boolean; trackDurationMs?: number }> = React.memo(
  ({ isGlass, trackDurationMs }) => {
    const currentTime = usePlayerStore((s) => s.currentTime);
    const duration = usePlayerStore((s) => s.duration);
    const bufferedEnd = usePlayerStore((s) => s.bufferedEnd);
    const seek = usePlayerStore((s) => s.seek);

    const trackDurSec = trackDurationMs && trackDurationMs > 0 ? trackDurationMs / 1000 : 0;
    const effectiveDuration = Math.max(
      duration > 0 && isFinite(duration) ? duration : 0,
      trackDurSec,
      currentTime
    );
    const bufferedPercent = effectiveDuration > 0
      ? Math.min(100, Math.max(0, (bufferedEnd / effectiveDuration) * 100))
      : 0;
    const playedPercent = effectiveDuration > 0
      ? Math.min(100, Math.max(0, (Math.min(currentTime, effectiveDuration) / effectiveDuration) * 100))
      : 0;

    return (
      <div className="relative z-10 space-y-1.5 mb-4">
        <div className="relative flex items-center">
          <div
            className={`absolute inset-x-0 h-1.5 rounded-full overflow-hidden pointer-events-none ${
              isGlass ? 'bg-white/20' : 'bg-cat-surface1'
            }`}
          >
            <div
              className={`h-full transition-[width] duration-300 ${
                isGlass ? 'bg-white/30' : 'bg-cat-overlay0/50'
              }`}
              style={{ width: `${bufferedPercent}%` }}
            />
            {isGlass && (
              <div
                className="absolute inset-y-0 left-0 bg-white/95 rounded-full"
                style={{ width: `${playedPercent}%` }}
              />
            )}
          </div>
          <input
            type="range"
            min={0}
            max={effectiveDuration || 100}
            value={Math.min(currentTime, effectiveDuration || currentTime)}
            onChange={(e) => seek(Number(e.target.value))}
            className="relative z-10 w-full h-1.5 bg-transparent rounded-lg appearance-none cursor-pointer accent-cat-mauve"
          />
        </div>
        <div className="flex justify-between text-xs text-cat-subtext0 font-mono">
          <span>{formatFullPlayerTime(currentTime)}</span>
          <span>{formatFullPlayerTime(effectiveDuration)}</span>
        </div>
      </div>
    );
  }
);

export const FullPlayer: React.FC = React.memo(() => {
  const lang = useI18nStore((s) => s.lang);
  const t = useI18nStore((s) => s.t);
  const isGlass = useThemeStore((s) => s.theme === 'liquid-glass');

  const isFullPlayerOpen = usePlayerStore((s) => s.isFullPlayerOpen);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isBuffering = usePlayerStore((s) => s.isBuffering);
  const activeStreamQuality = usePlayerStore((s) => s.activeStreamQuality);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const shuffle = usePlayerStore((s) => s.shuffle);
  const toggleShuffle = usePlayerStore((s) => s.toggleShuffle);
  const smartShuffle = usePlayerStore((s) => s.smartShuffle);
  const toggleSmartShuffle = usePlayerStore((s) => s.toggleSmartShuffle);
  const repeat = usePlayerStore((s) => s.repeat);
  const toggleRepeat = usePlayerStore((s) => s.toggleRepeat);
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen);
  const isLiked = usePlayerStore((s) =>
    s.currentTrack ? hasLikedTrackId(s.likedTrackIds, s.currentTrack.id) : false
  );
  const blacklistTrack = usePlayerStore((s) => s.blacklistTrack);
  const setQueueOpen = usePlayerStore((s) => s.setQueueOpen);

  const isLocalActive = useSyncStore((s) => s.isLocalActive);
  const activeDeviceName = useSyncStore((s) => s.activeDeviceName);
  const setDevicePickerOpen = useSyncStore((s) => s.setDevicePickerOpen);

  const [isAddToPlaylistOpen, setIsAddToPlaylistOpen] = useState(false);
  const [blacklisting, setBlacklisting] = useState(false);
  const ambientBackdrop = useAmbientCover(currentTrack?.cover_url, isGlass && isFullPlayerOpen);

  const handleBlacklistCurrent = async () => {
    if (!currentTrack || blacklisting) return;
    setBlacklisting(true);
    try {
      const trackToBlacklist = currentTrack;
      await blacklistTrack(trackToBlacklist);
      toast.info(
        t(
          `"${trackToBlacklist.title}" added to "Never Play This" and removed from playlists`,
          `«${trackToBlacklist.title}» добавлена в «Никогда не включать» и удалена из плейлистов`
        )
      );
    } catch (e: any) {
      toast.error(e.message || t('Error adding to blacklist', 'Ошибка добавления в черный список'));
    } finally {
      setBlacklisting(false);
    }
  };

  if (!isFullPlayerOpen || !currentTrack) return null;

  const qualityLabel = formatQualityLabel(activeStreamQuality, getPreferredStreamFormat(), lang);

  const handleClose = () => {
    if (window.history.state?.isFullPlayer) {
      window.history.back();
    } else {
      setFullPlayerOpen(false);
    }
  };

  return (
    <div
      className={`fixed inset-0 z-50 flex flex-col justify-between px-6 py-6 pb-[env(safe-area-inset-bottom)] select-none animate-in fade-in slide-in-from-bottom duration-300 overflow-hidden ${
        isGlass ? 'bg-[#1b1a24]' : 'bg-cat-base'
      }`}
    >
      {/* Full-bleed pre-blurred album artwork backdrop for Liquid Glass */}
      {isGlass && (
        <div aria-hidden="true" className="absolute inset-0 pointer-events-none overflow-hidden">
          {ambientBackdrop.url ? (
            <img
              src={ambientBackdrop.url}
              alt=""
              decoding="async"
              className={
                ambientBackdrop.needsCssBlur
                  ? 'w-full h-full object-cover scale-110 blur-[28px] saturate-[1.35] brightness-[0.65]'
                  : 'w-full h-full object-cover scale-110 brightness-[0.88]'
              }
            />
          ) : (
            <div
              className="w-full h-full"
              style={{
                background:
                  'radial-gradient(circle at 20% 20%, rgba(140, 118, 198, 0.48), transparent 55%), linear-gradient(160deg, #323042 0%, #171620 100%)',
              }}
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-b from-black/25 via-black/35 to-black/65" />
        </div>
      )}

      {/* Top Bar with Chevron Down */}
      <div className="relative z-10 flex items-center justify-between pt-2">
        <button
          onClick={handleClose}
          className={`p-2 -ml-2 active:scale-95 transition-all cursor-pointer ${
            isGlass
              ? 'lg-pill rounded-full text-white/90 hover:text-white ml-0'
              : 'text-cat-subtext0 hover:text-cat-text'
          }`}
        >
          <ChevronDown className={isGlass ? 'w-5 h-5' : 'w-7 h-7'} />
        </button>
        <div className="text-center">
          <div className="flex items-center justify-center gap-1.5">
            <span className="text-[11px] uppercase tracking-wider text-cat-subtext0 font-semibold">
              {t('Now Playing', 'Сейчас играет')}
            </span>
            {qualityLabel && (
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold text-cat-mauve ${
                  isGlass
                    ? 'bg-white/12 border border-white/20 backdrop-blur-md'
                    : 'bg-cat-surface0/80 border border-cat-surface1/50'
                }`}
              >
                {qualityLabel}
              </span>
            )}
          </div>
          <span className="text-xs text-cat-text font-medium truncate max-w-[200px] block mx-auto">
            {currentTrack.album || t('From Library', 'Из медиатеки')}
          </span>
        </div>
        <div className="flex items-center gap-1.5 -mr-1">
          <button
            onClick={() => setQueueOpen(true)}
            title={t('Play Queue', 'Очередь воспроизведения')}
            className={`p-2 active:scale-95 transition-all cursor-pointer ${
              isGlass
                ? 'lg-pill rounded-full text-white/85 hover:text-white'
                : 'text-cat-subtext0 hover:text-cat-peach'
            }`}
          >
            <ListMusic className="w-5 h-5" />
          </button>
          <button
            onClick={toggleSmartShuffle}
            title={t('Smart Shuffle (Smart Recommendations)', 'Smart Shuffle (Умные рекомендации)')}
            className={`p-2 transition-all ${
              isGlass
                ? `rounded-full ${smartShuffle ? 'lg-pill-active text-cat-mauve' : 'lg-pill text-white/60'}`
                : `rounded-xl ${smartShuffle ? 'text-cat-mauve' : 'text-cat-subtext0/50'}`
            }`}
          >
            <Sparkles className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Large Center Artwork */}
      <div className="relative z-10 flex-1 flex items-center justify-center my-4">
        <div
          className={`w-full max-w-[340px] aspect-square rounded-3xl overflow-hidden flex items-center justify-center ${
            isGlass
              ? 'bg-white/10 border border-white/25 shadow-[0_24px_64px_rgba(0,0,0,0.55)]'
              : 'shadow-2xl shadow-cat-crust/80 border border-cat-surface0/60 bg-cat-mantle'
          }`}
        >
          {currentTrack.cover_url ? (
            <img src={currentTrack.cover_url} alt="" className="w-full h-full object-cover" />
          ) : (
            <Music2 className="w-24 h-24 text-cat-mauve/40" />
          )}
        </div>
      </div>

      {/* Track Title, Artist & Like Button */}
      <div className="relative z-10 flex items-center justify-between mb-4">
        <div className="min-w-0 flex-1 pr-4">
          <h2 className="text-2xl font-bold text-cat-text truncate leading-tight">
            {currentTrack.title}
          </h2>
          <p className="text-base text-cat-subtext0 truncate mt-1">
            <ArtistLinks artist={currentTrack.artist} />
          </p>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={() => setIsAddToPlaylistOpen(true)}
            title={t('Liked Songs & Playlists', 'Любимые и плейлисты')}
            className={`p-2 rounded-full transition-transform active:scale-125 ${
              isLiked ? 'text-cat-red' : 'text-cat-subtext0 hover:text-cat-text'
            }`}
          >
            <Heart className={`w-7 h-7 ${isLiked ? 'fill-current' : ''}`} />
          </button>
          <button
            onClick={handleBlacklistCurrent}
            disabled={blacklisting}
            title={t('Never Play This', 'Никогда не включать')}
            className="p-2 rounded-full text-cat-subtext0 hover:text-cat-red transition-transform active:scale-125 disabled:opacity-40"
          >
            <Ban className="w-7 h-7" />
          </button>
        </div>
      </div>

      {/* Timeline Scrubber (isolated subscription) */}
      <FullPlayerTimeline isGlass={isGlass} trackDurationMs={currentTrack.duration_ms} />

      {/* Playback Controls (Shuffle, Prev, Big Play, Next, Repeat) */}
      <div className="relative z-10 flex items-center justify-between px-2 mb-6">
        <button
          onClick={toggleShuffle}
          className={`p-2 transition-all active:scale-95 ${
            shuffle ? 'text-cat-mauve' : 'text-cat-subtext0 hover:text-cat-text'
          }`}
        >
          <Shuffle className="w-6 h-6" />
        </button>

        <button
          onClick={prevTrack}
          className="p-2 text-cat-subtext0 hover:text-cat-text active:scale-95 transition-all"
        >
          <SkipBack className="w-8 h-8 fill-current" />
        </button>

        <button
          onClick={togglePlay}
          className={`w-[72px] h-[72px] rounded-full flex items-center justify-center active:scale-95 transition-all ${
            isGlass
              ? 'lg-play-btn'
              : 'bg-cat-mauve text-cat-base hover:opacity-95 shadow-xl shadow-cat-mauve/25'
          }`}
        >
          {isPlaying && isBuffering ? (
            <Loader2 className="w-8 h-8 animate-spin" />
          ) : isPlaying ? (
            <Pause className="w-8 h-8 fill-current" />
          ) : (
            <Play className="w-8 h-8 fill-current ml-1" />
          )}
        </button>

        <button
          onClick={nextTrack}
          className="p-2 text-cat-subtext0 hover:text-cat-text active:scale-95 transition-all"
        >
          <SkipForward className="w-8 h-8 fill-current" />
        </button>

        <button
          onClick={toggleRepeat}
          className={`p-2 transition-all active:scale-95 ${
            repeat !== 'off' ? 'text-cat-mauve' : 'text-cat-subtext0 hover:text-cat-text'
          }`}
        >
          {repeat === 'one' ? <Repeat1 className="w-6 h-6" /> : <Repeat className="w-6 h-6" />}
        </button>
      </div>

      {/* Device Picker Bar / Spotify Connect Indicator */}
      <div
        className={`relative z-10 flex items-center justify-between px-4 py-2.5 mb-6 select-none ${
          isGlass
            ? 'lg-pill rounded-full'
            : 'rounded-2xl bg-cat-surface0/50 border border-cat-surface1/30'
        }`}
      >
        <button
          onClick={() => setDevicePickerOpen(true)}
          className={`flex items-center gap-2 text-xs font-semibold transition-colors cursor-pointer ${
            !isLocalActive ? 'text-cat-green' : 'text-cat-subtext0 hover:text-cat-text'
          }`}
        >
          <Radio className={`w-4 h-4 ${!isLocalActive ? 'animate-pulse text-cat-green' : 'text-cat-subtext0'}`} />
          <span className="truncate max-w-[200px]">
            {isLocalActive ? t('Listening on this device', 'Слушать на этом устройстве') : `${t('Playing on:', 'Играет на:')} ${activeDeviceName}`}
          </span>
        </button>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setQueueOpen(true)}
            title={t('Play Queue', 'Очередь воспроизведения')}
            className="p-1 rounded-lg text-cat-subtext0 hover:text-cat-peach transition-colors"
          >
            <ListMusic className="w-4 h-4" />
          </button>
          <button
            onClick={() => setDevicePickerOpen(true)}
            className="text-xs text-cat-mauve font-bold hover:underline shrink-0"
          >
            {t('Devices', 'Устройства')}
          </button>
        </div>
      </div>

      <AddToPlaylistModal
        track={currentTrack}
        isOpen={isAddToPlaylistOpen}
        onClose={() => setIsAddToPlaylistOpen(false)}
      />
    </div>
  );
});
