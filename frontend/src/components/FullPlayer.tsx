import React, { useState, useEffect } from 'react';
import { 
  ChevronDown, Heart, Shuffle, SkipBack, Play, Pause, 
  SkipForward, Repeat, Repeat1, Music2, Sparkles, FolderPlus,
  Ban, Radio, ListMusic, Loader2
} from 'lucide-react';
import { usePlayerStore } from '../store/playerStore';
import { useSyncStore } from '../store/syncStore';
import { AddToPlaylistModal } from './AddToPlaylistModal';
import { ArtistLinks } from './ArtistLinks';
import { toast } from '../store/toastStore';
import { useI18nStore } from '../store/i18nStore';
import { formatQualityLabel, getPreferredStreamFormat } from '../utils/networkQuality';

export const FullPlayer: React.FC = () => {
  const { lang, t } = useI18nStore();
  const {
    currentTrack,
    isPlaying,
    isBuffering,
    bufferedEnd,
    activeStreamQuality,
    currentTime,
    duration,
    togglePlay,
    nextTrack,
    prevTrack,
    seek,
    shuffle,
    toggleShuffle,
    smartShuffle,
    toggleSmartShuffle,
    repeat,
    toggleRepeat,
    isFullPlayerOpen,
    setFullPlayerOpen,
    likedTrackIds,
    toggleLikeTrack,
    loadLikes,
    blacklistTrack,
    setQueueOpen,
  } = usePlayerStore();

  const { isLocalActive, activeDeviceName, setDevicePickerOpen } = useSyncStore();

  const [isAddToPlaylistOpen, setIsAddToPlaylistOpen] = useState(false);
  const [blacklisting, setBlacklisting] = useState(false);

  const isLiked = currentTrack ? likedTrackIds.includes(currentTrack.id) : false;

  useEffect(() => {
    loadLikes();
  }, []);

  const handleToggleLike = async () => {
    if (!currentTrack) return;
    try {
      await toggleLikeTrack(currentTrack.id, currentTrack, !isLiked);
    } catch (e) {
      console.warn(e);
    }
  };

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

  const formatTime = (seconds: number) => {
    if (!seconds || isNaN(seconds) || !isFinite(seconds)) return '0:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  };

  const trackDurSec = (currentTrack.duration_ms && currentTrack.duration_ms > 0) ? currentTrack.duration_ms / 1000 : 0;
  const effectiveDuration = Math.max(
    duration > 0 && isFinite(duration) ? duration : 0,
    trackDurSec,
    currentTime
  );
  const bufferedPercent = effectiveDuration > 0
    ? Math.min(100, Math.max(0, (bufferedEnd / effectiveDuration) * 100))
    : 0;
  const qualityLabel = formatQualityLabel(activeStreamQuality, getPreferredStreamFormat(), lang);

  const handleClose = () => {
    if (window.history.state?.isFullPlayer) {
      window.history.back();
    } else {
      setFullPlayerOpen(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-cat-base flex flex-col justify-between px-6 py-6 pb-[env(safe-area-inset-bottom)] select-none animate-in fade-in slide-in-from-bottom duration-300">
      {/* Top Bar with Chevron Down */}
      <div className="flex items-center justify-between pt-2">
        <button
          onClick={handleClose}
          className="p-2 -ml-2 text-cat-subtext0 hover:text-cat-text active:scale-95 transition-all cursor-pointer"
        >
          <ChevronDown className="w-7 h-7" />
        </button>
        <div className="text-center">
          <div className="flex items-center justify-center gap-1.5">
            <span className="text-[11px] uppercase tracking-wider text-cat-subtext0 font-semibold">
              {t('Now Playing', 'Сейчас играет')}
            </span>
            {qualityLabel && (
              <span className="px-1.5 py-0.5 rounded-full bg-cat-surface0/80 border border-cat-surface1/50 text-[10px] font-semibold text-cat-mauve">
                {qualityLabel}
              </span>
            )}
          </div>
          <span className="text-xs text-cat-text font-medium truncate max-w-[200px] block mx-auto">
            {currentTrack.album || t('From Library', 'Из медиатеки')}
          </span>
        </div>
        <div className="flex items-center gap-1 -mr-2">
          <button
            onClick={() => setQueueOpen(true)}
            title={t('Play Queue', 'Очередь воспроизведения')}
            className="p-2 text-cat-subtext0 hover:text-cat-peach active:scale-95 transition-all cursor-pointer"
          >
            <ListMusic className="w-5 h-5" />
          </button>
          <button
            onClick={toggleSmartShuffle}
            title={t('Smart Shuffle (Smart Recommendations)', 'Smart Shuffle (Умные рекомендации)')}
            className={`p-2 rounded-xl transition-all ${
              smartShuffle ? 'text-cat-mauve' : 'text-cat-subtext0/50'
            }`}
          >
            <Sparkles className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Large Center Artwork */}
      <div className="flex-1 flex items-center justify-center my-4">
        <div className="w-full max-w-[340px] aspect-square rounded-3xl overflow-hidden shadow-2xl shadow-cat-crust/80 border border-cat-surface0/60 flex items-center justify-center bg-cat-mantle">
          {currentTrack.cover_url ? (
            <img src={currentTrack.cover_url} alt="" className="w-full h-full object-cover" />
          ) : (
            <Music2 className="w-24 h-24 text-cat-mauve/40" />
          )}
        </div>
      </div>

      {/* Track Title, Artist & Like Button */}
      <div className="flex items-center justify-between mb-4">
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
            title={t('Add to Playlist', 'Добавить в плейлист')}
            className="p-2 rounded-full text-cat-subtext0 hover:text-cat-text transition-transform active:scale-125"
          >
            <FolderPlus className="w-7 h-7" />
          </button>
          <button
            onClick={handleToggleLike}
            title={isLiked ? t('Remove from Liked', 'Удалить из любимых') : t('Save to Liked Songs', 'В любимые треки')}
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

      {/* Timeline Scrubber */}
      <div className="space-y-1.5 mb-4">
        <div className="relative flex items-center">
          <div className="absolute inset-x-0 h-1.5 rounded-lg bg-cat-surface1 overflow-hidden pointer-events-none">
            <div
              className="h-full bg-cat-overlay0/50 transition-all duration-300"
              style={{ width: `${bufferedPercent}%` }}
            />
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
          <span>{formatTime(currentTime)}</span>
          <span>{formatTime(effectiveDuration)}</span>
        </div>
      </div>

      {/* Playback Controls (Shuffle, Prev, Big Play, Next, Repeat) */}
      <div className="flex items-center justify-between px-2 mb-6">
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
          className="w-18 h-18 w-[72px] h-[72px] rounded-full bg-cat-mauve text-cat-base flex items-center justify-center hover:opacity-95 active:scale-95 transition-all shadow-xl shadow-cat-mauve/25"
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
      <div className="flex items-center justify-between px-3.5 py-2.5 rounded-2xl bg-cat-surface0/50 border border-cat-surface1/30 mb-6 select-none">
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
};
