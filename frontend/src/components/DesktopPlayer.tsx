import React, { useState, useEffect } from 'react';
import { 
  Play, Pause, SkipBack, SkipForward, Shuffle, Repeat, Repeat1, 
  Volume2, VolumeX, Heart, Music2, Sparkles, ListMusic,
  Ban, Radio, Loader2
} from 'lucide-react';
import { usePlayerStore } from '../store/playerStore';
import { useSyncStore } from '../store/syncStore';
import { AddToPlaylistModal } from './AddToPlaylistModal';
import { ArtistLinks } from './ArtistLinks';
import { toast } from '../store/toastStore';
import { useI18nStore } from '../store/i18nStore';
import { useThemeStore } from '../store/themeStore';
import { formatQualityLabel, getPreferredStreamFormat } from '../utils/networkQuality';

interface DesktopPlayerProps {
  onToggleQueue?: () => void;
}

export const DesktopPlayer: React.FC<DesktopPlayerProps> = ({ onToggleQueue }) => {
  const { lang, t } = useI18nStore();
  const isGlass = useThemeStore((s) => s.theme === 'liquid-glass');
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
    volume,
    setVolume,
    shuffle,
    toggleShuffle,
    smartShuffle,
    toggleSmartShuffle,
    repeat,
    toggleRepeat,
    likedTrackIds,
    loadLikes,
    blacklistTrack,
    isQueueOpen,
    setQueueOpen,
  } = usePlayerStore();

  const { isLocalActive, activeDeviceName, setDevicePickerOpen } = useSyncStore();

  const [prevVolume, setPrevVolume] = useState(1);
  const [isAddToPlaylistOpen, setIsAddToPlaylistOpen] = useState(false);
  const [blacklisting, setBlacklisting] = useState(false);

  const isLiked = currentTrack ? likedTrackIds.includes(currentTrack.id) : false;

  useEffect(() => {
    loadLikes();
  }, []);

  const toggleMute = () => {
    if (volume > 0) {
      setPrevVolume(volume);
      setVolume(0);
    } else {
      setVolume(prevVolume || 0.8);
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

  if (!currentTrack) return null;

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
  const playedPercent = effectiveDuration > 0
    ? Math.min(100, Math.max(0, (Math.min(currentTime, effectiveDuration) / effectiveDuration) * 100))
    : 0;
  const qualityLabel = formatQualityLabel(activeStreamQuality, getPreferredStreamFormat(), lang);

  return (
    <div
      className={`hidden md:flex items-center justify-between h-20 px-5 select-none relative z-30 transition-all duration-300 ${
        isGlass
          ? 'lg-dock mx-3 mb-3 rounded-[26px]'
          : 'bg-cat-mantle border-t border-cat-surface0/40'
      }`}
    >
      {/* Left: Track Info */}
      <div className="flex items-center gap-3 w-1/4 min-w-[240px]">
        <div
          className={`w-12 h-12 rounded-xl overflow-hidden flex-shrink-0 flex items-center justify-center ${
            isGlass
              ? 'bg-white/10 border border-white/20 shadow-lg'
              : 'bg-cat-surface0 border border-cat-surface1/30'
          }`}
        >
          {currentTrack.cover_url ? (
            <img src={currentTrack.cover_url} alt="" className="w-full h-full object-cover" />
          ) : (
            <Music2 className="w-6 h-6 text-cat-mauve" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <h4 className="text-sm font-semibold text-cat-text truncate">{currentTrack.title}</h4>
          <p className="text-xs text-cat-subtext0 truncate mt-0.5"><ArtistLinks artist={currentTrack.artist} /></p>
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            onClick={() => setIsAddToPlaylistOpen(true)}
            title={t('Liked Songs & Playlists', 'Любимые и плейлисты')}
            className={`p-1.5 rounded-full transition-transform active:scale-125 cursor-pointer ${
              isLiked ? 'text-cat-red' : 'text-cat-subtext0 hover:text-cat-text'
            }`}
          >
            <Heart className={`w-5 h-5 ${isLiked ? 'fill-current' : ''}`} />
          </button>
          <button
            onClick={handleBlacklistCurrent}
            disabled={blacklisting}
            title={t('Never Play This', 'Никогда не включать')}
            className="p-1.5 rounded-full text-cat-subtext0 hover:text-cat-red transition-transform active:scale-125 cursor-pointer disabled:opacity-40"
          >
            <Ban className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Center: Controls & Timeline */}
      <div className="flex flex-col items-center max-w-[600px] w-2/4 px-4">
        <div className="flex items-center gap-4 mb-1.5">
          <button
            onClick={toggleShuffle}
            title={t('Shuffle', 'Перемешать')}
            className={`p-1.5 rounded-lg transition-colors ${
              shuffle ? 'text-cat-mauve' : 'text-cat-subtext0 hover:text-cat-text'
            }`}
          >
            <Shuffle className="w-4 h-4" />
          </button>
          <button
            onClick={prevTrack}
            className="p-1.5 text-cat-subtext0 hover:text-cat-text transition-colors"
          >
            <SkipBack className="w-5 h-5 fill-current" />
          </button>
          <button
            onClick={togglePlay}
            className={`w-10 h-10 rounded-full flex items-center justify-center active:scale-95 transition-all ${
              isGlass
                ? 'lg-play-btn'
                : 'w-9 h-9 bg-cat-mauve text-cat-base hover:opacity-95 shadow-md'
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
            className="p-1.5 text-cat-subtext0 hover:text-cat-text transition-colors"
          >
            <SkipForward className="w-5 h-5 fill-current" />
          </button>
          <button
            onClick={toggleRepeat}
            title={t('Repeat', 'Повтор')}
            className={`p-1.5 rounded-lg transition-colors ${
              repeat !== 'off' ? 'text-cat-mauve' : 'text-cat-subtext0 hover:text-cat-text'
            }`}
          >
            {repeat === 'one' ? <Repeat1 className="w-4 h-4" /> : <Repeat className="w-4 h-4" />}
          </button>
        </div>

        {/* Timeline Bar */}
        <div className="flex items-center gap-2 w-full text-xs font-mono text-cat-subtext0">
          <span>{formatTime(currentTime)}</span>
          <div className="relative flex-1 flex items-center">
            <div
              className={`absolute inset-x-0 h-1 rounded-full overflow-hidden pointer-events-none ${
                isGlass ? 'bg-white/20' : 'bg-cat-surface1'
              }`}
            >
              <div
                className={`h-full transition-all duration-300 ${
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
              className="relative z-10 w-full h-1 bg-transparent rounded-lg appearance-none cursor-pointer accent-cat-mauve"
            />
          </div>
          <span>{formatTime(effectiveDuration)}</span>
          {qualityLabel && (
            <span
              className={`hidden lg:inline-block px-2 py-0.5 text-[10px] font-sans font-semibold shrink-0 ${
                isGlass
                  ? 'rounded-full bg-white/10 text-white/80 border border-white/15'
                  : 'rounded-md bg-cat-surface0 text-cat-subtext0 border border-cat-surface1/40'
              }`}
            >
              {qualityLabel}
            </span>
          )}
        </div>

        {/* Remote Playback Device Indicator */}
        {!isLocalActive && activeDeviceName && (
          <button
            onClick={() => setDevicePickerOpen(true)}
            className="mt-1 flex items-center gap-1.5 text-[11px] font-semibold text-cat-green hover:underline cursor-pointer"
            title={t('Click to switch device', 'Нажмите для смены устройства')}
          >
            <Radio className="w-3.5 h-3.5 animate-pulse" />
            <span>{t('Playing on:', 'Играет на:')} {activeDeviceName}</span>
          </button>
        )}
      </div>

      {/* Right: Extra Controls */}
      <div className="flex items-center justify-end gap-3 w-1/4 min-w-[200px] text-cat-subtext0">
        <button
          onClick={toggleSmartShuffle}
          title={smartShuffle ? t('Smart Shuffle active', 'Smart Shuffle активен') : t('Enable Smart Shuffle', 'Включить Smart Shuffle')}
          className={`p-1.5 rounded-lg transition-colors ${
            smartShuffle ? 'text-cat-mauve' : 'hover:text-cat-text'
          }`}
        >
          <Sparkles className="w-4 h-4" />
        </button>

        {/* Device Picker Button */}
        <button
          onClick={() => setDevicePickerOpen(true)}
          title={!isLocalActive ? `${t('Playing on:', 'Играет на:')} ${activeDeviceName}` : t('Connected Devices', 'Подключенные устройства')}
          className={`p-1.5 rounded-lg transition-colors cursor-pointer active:scale-95 ${
            !isLocalActive ? 'text-cat-green bg-cat-green/15' : 'hover:text-cat-mauve text-cat-subtext0'
          }`}
        >
          <Radio className="w-4 h-4" />
        </button>

        <button
          onClick={() => {
            if (onToggleQueue) onToggleQueue();
            else setQueueOpen(!isQueueOpen);
          }}
          title={t('Play Queue', 'Очередь воспроизведения')}
          className={`p-1.5 rounded-lg transition-colors cursor-pointer active:scale-95 ${
            isQueueOpen ? 'text-cat-peach bg-cat-peach/15' : 'text-cat-subtext0 hover:text-cat-text'
          }`}
        >
          <ListMusic className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-2">
          <button
            onClick={toggleMute}
            title={volume === 0 ? t('Unmute', 'Включить звук') : t('Mute', 'Без звука')}
            className="hover:text-cat-text transition-colors p-0.5 rounded"
          >
            {volume === 0 ? <VolumeX className="w-4 h-4 text-cat-red" /> : <Volume2 className="w-4 h-4" />}
          </button>
          <div className="relative flex items-center w-24">
            {isGlass && (
              <div className="absolute inset-x-0 h-1 rounded-full bg-white/20 overflow-hidden pointer-events-none">
                <div
                  className="h-full bg-white/95 rounded-full"
                  style={{ width: `${Math.round(volume * 100)}%` }}
                />
              </div>
            )}
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              className={`relative z-10 w-full h-1 rounded-lg appearance-none cursor-pointer ${
                isGlass ? 'bg-transparent' : 'bg-cat-surface1 accent-cat-peach'
              }`}
            />
          </div>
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
